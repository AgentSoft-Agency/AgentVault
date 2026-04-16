import { AclEngine } from '../acl/acl-engine.js'
import type { VaultAdapter, AuthToken } from '../ports/vault-adapter.port.js'
import type { AclConfig, Secret, SecretMetadata, Permission } from '../types.js'
import type { StateStore } from '../state/state-store.js'

export interface VaultOptions {
  /** Default environment used to resolve {env} in ACL rules when one isn't present in the namespace. */
  defaultEnvironment?: string
  /** Environments to create when vault_create_project is invoked. */
  environments?: string[]
}

interface ParsedNamespace {
  project: string
  env: string
  folderPath: string
}

function parseNamespace(namespace: string): ParsedNamespace {
  const parts = namespace.split('/').filter(Boolean)
  if (parts.length < 2) {
    throw new Error(
      `Namespace "${namespace}" is too short. Expected {project}/{env}[/{domain}/...] — at minimum {project}/{env}.`,
    )
  }
  const project = parts[0]!
  const env = parts[1]!
  const rest = parts.slice(2)
  const folderPath = rest.length > 0 ? '/' + rest.join('/') : '/'
  return { project, env, folderPath }
}

/**
 * Core orchestrator.
 *
 * v0.7.0 model — pure per-call identity:
 *   - Every operation takes one `agent` (the identity for this call)
 *   - ACL checks use that agent directly
 *   - Authentication is lazy and cached: first call per agent triggers a
 *     Universal Auth login, subsequent calls reuse the token
 *
 * The MCP layer decides how to source `agent` — typically from the tool's
 * `agent` parameter, optionally falling back to VAULT_DEFAULT_AGENT. Vault
 * itself just takes the identity as-is.
 */
export class Vault {
  private acl: AclEngine
  private adapter: VaultAdapter
  private state: StateStore
  private defaultEnvironment: string | undefined
  private environments: string[]
  /** Per-agent auth tokens, populated lazily on first use. */
  private tokens: Map<string, AuthToken> = new Map()

  constructor(adapter: VaultAdapter, aclConfig: AclConfig, state: StateStore, options: VaultOptions = {}) {
    this.adapter = adapter
    this.acl = new AclEngine(aclConfig)
    this.state = state
    this.defaultEnvironment = options.defaultEnvironment
    this.environments = options.environments ?? []
  }

  /**
   * Optional pre-warm for an agent. Callers can skip this and rely on lazy auth
   * during the first tool call; useful for tests and for dedicated-agent sessions
   * where you want failure surfaces at startup rather than on the first operation.
   */
  async authenticate(agentId: string): Promise<void> {
    await this.getOrAuthToken(agentId)
  }

  async get(agent: string, namespace: string, key: string): Promise<Secret | null> {
    this.assertPermission(agent, namespace, 'read')
    const { workspaceId, env, folderPath } = this.resolve(namespace)
    return this.adapter.get(await this.getOrAuthToken(agent), workspaceId, env, folderPath, key)
  }

  async set(
    agent: string,
    namespace: string,
    key: string,
    value: string,
    metadata?: SecretMetadata,
  ): Promise<void> {
    this.assertPermission(agent, namespace, 'write')
    const { workspaceId, env, folderPath } = this.resolve(namespace)
    await this.adapter.set(await this.getOrAuthToken(agent), workspaceId, env, folderPath, key, value, metadata)
  }

  async delete(agent: string, namespace: string, key: string): Promise<void> {
    this.assertPermission(agent, namespace, 'delete')
    const { workspaceId, env, folderPath } = this.resolve(namespace)
    await this.adapter.delete(await this.getOrAuthToken(agent), workspaceId, env, folderPath, key)
  }

  async list(agent: string, namespace: string): Promise<string[]> {
    this.assertPermission(agent, namespace, 'list')
    const { workspaceId, env, folderPath } = this.resolve(namespace)
    return this.adapter.list(await this.getOrAuthToken(agent), workspaceId, env, folderPath)
  }

  async exists(agent: string, namespace: string, key: string): Promise<boolean> {
    // exists() is semantically a discovery op — returns a boolean, never the value.
    // Gated by `list` (not `read`) so roles like auditor that can discover keys but
    // not read values work as designed.
    this.assertPermission(agent, namespace, 'list')
    const { workspaceId, env, folderPath } = this.resolve(namespace)
    return this.adapter.exists(await this.getOrAuthToken(agent), workspaceId, env, folderPath, key)
  }

  /**
   * Bootstrap a new agent-vault project. Creates a backend workspace, provisions envs,
   * grants agent identities membership, and records the project → workspaceId mapping.
   * ACL checks the agent's `create` permission on the project-wide wildcard. Uses the
   * stored admin identity (not the agent's credentials) for the underlying workspace ops.
   */
  async createProject(agent: string, projectName: string): Promise<void> {
    if (this.environments.length === 0) {
      throw new Error(
        'No environments configured. Set `adapter.environments` in vault-config.yaml to enable project creation.',
      )
    }
    if (this.state.getWorkspaceId(projectName)) {
      throw new Error(`Project "${projectName}" already exists.`)
    }

    this.assertPermission(agent, `${projectName}/*`, 'create')

    const adminToken = await this.adapter.authenticateAdmin()
    const workspaceId = await this.adapter.createProject(adminToken, projectName, this.environments)
    await this.state.setWorkspace(projectName, workspaceId)
  }

  listProjects(): string[] {
    return this.state.listProjects()
  }

  async healthCheck(): Promise<boolean> {
    return this.adapter.healthCheck()
  }

  /**
   * Tool-level ACL check. Used by the MCP server at registration time (when a
   * default agent is configured) and at runtime (every call) regardless.
   */
  isToolAllowed(agent: string, toolName: string): boolean {
    return this.acl.isToolAllowed(agent, toolName)
  }

  /** Test/introspection helper. */
  getAcl(): AclEngine {
    return this.acl
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private assertPermission(agent: string, namespace: string, permission: Permission): void {
    if (!this.acl.check(agent, namespace, permission, this.defaultEnvironment)) {
      throw new Error(
        `Access denied: agent "${agent}" cannot ${permission} namespace "${namespace}"`,
      )
    }
  }

  private async getOrAuthToken(agent: string): Promise<AuthToken> {
    let token = this.tokens.get(agent)
    if (!token) {
      token = await this.adapter.authenticate(agent)
      this.tokens.set(agent, token)
    }
    return token
  }

  private resolve(namespace: string): { workspaceId: string; env: string; folderPath: string } {
    const { project, env, folderPath } = parseNamespace(namespace)
    const workspaceId = this.state.getWorkspaceId(project)
    if (!workspaceId) {
      throw new Error(
        `Project "${project}" does not exist. Create it first with vault_create_project({ name: "${project}" }).`,
      )
    }
    return { workspaceId, env, folderPath }
  }
}

// Export parseNamespace for tests that want to verify routing without instantiating Vault.
export { parseNamespace }
