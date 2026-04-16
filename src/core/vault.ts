import { AclEngine } from '../acl/acl-engine.js'
import type { VaultAdapter, AuthToken } from '../ports/vault-adapter.port.js'
import type { AclConfig, Secret, SecretMetadata, Permission } from '../types.js'
import type { StateStore } from '../state/state-store.js'

export interface VaultOptions {
  /** Agent's pinned environment — used by ACL to resolve {env} template. */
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
 * Core orchestrator. Each method takes the session `agentId` (bound at MCP startup
 * via VAULT_AGENT_ID) and an optional `asAgentId` declaring a different identity
 * for the duration of this one call — intended for in-session multi-agent workflows
 * where a parent dispatches subagents that share the same MCP connection.
 *
 * Ceiling enforcement: when `asAgentId` is passed, BOTH identities must pass the
 * ACL check. So a subagent claiming `as_agent` can only operate within the
 * intersection of its own role and the session's role. This is advisory — nothing
 * cryptographically binds `asAgentId` to the actual caller — but combined with
 * audit logging at the MCP layer it catches mistakes and surfaces drift.
 */
export class Vault {
  private acl: AclEngine
  private adapter: VaultAdapter
  private state: StateStore
  private defaultEnvironment: string | undefined
  private environments: string[]
  private tokens: Map<string, AuthToken> = new Map()

  constructor(adapter: VaultAdapter, aclConfig: AclConfig, state: StateStore, options: VaultOptions = {}) {
    this.adapter = adapter
    this.acl = new AclEngine(aclConfig)
    this.state = state
    this.defaultEnvironment = options.defaultEnvironment
    this.environments = options.environments ?? []
  }

  async authenticate(agentId: string): Promise<void> {
    const token = await this.adapter.authenticate(agentId)
    this.tokens.set(agentId, token)
  }

  async get(agentId: string, namespace: string, key: string, asAgentId?: string): Promise<Secret | null> {
    this.assertPermission(agentId, namespace, 'read', asAgentId)
    const { workspaceId, env, folderPath } = this.resolve(namespace)
    return this.adapter.get(this.getToken(agentId), workspaceId, env, folderPath, key)
  }

  async set(
    agentId: string,
    namespace: string,
    key: string,
    value: string,
    metadata?: SecretMetadata,
    asAgentId?: string,
  ): Promise<void> {
    this.assertPermission(agentId, namespace, 'write', asAgentId)
    const { workspaceId, env, folderPath } = this.resolve(namespace)
    await this.adapter.set(this.getToken(agentId), workspaceId, env, folderPath, key, value, metadata)
  }

  async delete(agentId: string, namespace: string, key: string, asAgentId?: string): Promise<void> {
    this.assertPermission(agentId, namespace, 'delete', asAgentId)
    const { workspaceId, env, folderPath } = this.resolve(namespace)
    await this.adapter.delete(this.getToken(agentId), workspaceId, env, folderPath, key)
  }

  async list(agentId: string, namespace: string, asAgentId?: string): Promise<string[]> {
    this.assertPermission(agentId, namespace, 'list', asAgentId)
    const { workspaceId, env, folderPath } = this.resolve(namespace)
    return this.adapter.list(this.getToken(agentId), workspaceId, env, folderPath)
  }

  async exists(agentId: string, namespace: string, key: string, asAgentId?: string): Promise<boolean> {
    // exists() is semantically a discovery op — returns a boolean, never the value.
    // Gated by `list` (not `read`) so roles like auditor that can discover keys but
    // not read values work as designed.
    this.assertPermission(agentId, namespace, 'list', asAgentId)
    const { workspaceId, env, folderPath } = this.resolve(namespace)
    return this.adapter.exists(this.getToken(agentId), workspaceId, env, folderPath, key)
  }

  /**
   * Bootstrap a new agent-vault project. Creates a backend workspace, provisions envs,
   * grants agent identities membership, and records the project → workspaceId mapping.
   */
  async createProject(agentId: string, projectName: string, asAgentId?: string): Promise<void> {
    if (this.environments.length === 0) {
      throw new Error(
        'No environments configured. Set `adapter.environments` in vault-config.yaml to enable project creation.',
      )
    }
    if (this.state.getWorkspaceId(projectName)) {
      throw new Error(`Project "${projectName}" already exists.`)
    }

    this.assertPermission(agentId, `${projectName}/*`, 'create', asAgentId)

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
   * Tool-level ACL check. When a claimed identity is passed, the tool must be
   * permitted for BOTH session and claimed agents (narrowest wins).
   */
  isToolAllowed(agentId: string, toolName: string, asAgentId?: string): boolean {
    if (!this.acl.isToolAllowed(agentId, toolName)) return false
    if (asAgentId && asAgentId !== agentId) {
      if (!this.acl.isToolAllowed(asAgentId, toolName)) return false
    }
    return true
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private assertPermission(
    agentId: string,
    namespace: string,
    permission: Permission,
    asAgentId?: string,
  ): void {
    // Ceiling: the session agent must always be authorized. Guarantees the claimed
    // identity can never widen access beyond what the session could do.
    if (!this.acl.check(agentId, namespace, permission, this.defaultEnvironment)) {
      throw new Error(
        `Access denied: session agent "${agentId}" cannot ${permission} namespace "${namespace}"`,
      )
    }
    // Narrowing: if a different identity is claimed, that identity's own ACL must
    // also permit the operation. Enforces that as_agent can only scope DOWN from
    // the session identity, never up.
    if (asAgentId && asAgentId !== agentId) {
      if (!this.acl.check(asAgentId, namespace, permission, this.defaultEnvironment)) {
        throw new Error(
          `Access denied: claimed identity "${asAgentId}" cannot ${permission} namespace "${namespace}"`,
        )
      }
    }
  }

  private getToken(agentId: string): AuthToken {
    const token = this.tokens.get(agentId)
    if (!token) {
      throw new Error(`Agent "${agentId}" is not authenticated. Call authenticate() first.`)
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
