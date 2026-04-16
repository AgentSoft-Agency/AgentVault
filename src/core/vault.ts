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
  /** Folder path within the env, no trailing slash (e.g. "/backend" or "/"). */
  folderPath: string
}

/**
 * Parse a {project}/{env}/{rest...} namespace into routing primitives.
 *
 * Supports:
 *   - "ecommerce/dev/backend"        → project=ecommerce, env=dev, folderPath=/backend
 *   - "ecommerce/dev/backend/stripe" → project=ecommerce, env=dev, folderPath=/backend/stripe
 *   - "ecommerce/dev"                → project=ecommerce, env=dev, folderPath=/
 *
 * Throws for shorter paths since we cannot route a secret without both project + env.
 */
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

  async get(agentId: string, namespace: string, key: string): Promise<Secret | null> {
    this.assertPermission(agentId, namespace, 'read')
    const { workspaceId, env, folderPath } = this.resolve(namespace)
    return this.adapter.get(this.getToken(agentId), workspaceId, env, folderPath, key)
  }

  async set(
    agentId: string,
    namespace: string,
    key: string,
    value: string,
    metadata?: SecretMetadata,
  ): Promise<void> {
    this.assertPermission(agentId, namespace, 'write')
    const { workspaceId, env, folderPath } = this.resolve(namespace)
    await this.adapter.set(this.getToken(agentId), workspaceId, env, folderPath, key, value, metadata)
  }

  async delete(agentId: string, namespace: string, key: string): Promise<void> {
    this.assertPermission(agentId, namespace, 'delete')
    const { workspaceId, env, folderPath } = this.resolve(namespace)
    await this.adapter.delete(this.getToken(agentId), workspaceId, env, folderPath, key)
  }

  async list(agentId: string, namespace: string): Promise<string[]> {
    this.assertPermission(agentId, namespace, 'list')
    const { workspaceId, env, folderPath } = this.resolve(namespace)
    return this.adapter.list(this.getToken(agentId), workspaceId, env, folderPath)
  }

  async exists(agentId: string, namespace: string, key: string): Promise<boolean> {
    // exists() is semantically a discovery op — returns a boolean, never the value.
    // Gated by `list` (not `read`) so roles like auditor that can discover keys but
    // not read values work as designed.
    this.assertPermission(agentId, namespace, 'list')
    const { workspaceId, env, folderPath } = this.resolve(namespace)
    return this.adapter.exists(this.getToken(agentId), workspaceId, env, folderPath, key)
  }

  /**
   * Bootstrap a new agent-vault project. Creates a backend workspace, provisions envs,
   * grants agent identities membership, and records the project → workspaceId mapping.
   */
  async createProject(agentId: string, projectName: string): Promise<void> {
    if (this.environments.length === 0) {
      throw new Error(
        'No environments configured. Set `adapter.environments` in vault-config.yaml to enable project creation.',
      )
    }
    if (this.state.getWorkspaceId(projectName)) {
      throw new Error(`Project "${projectName}" already exists.`)
    }

    this.assertPermission(agentId, `${projectName}/*`, 'create')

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

  /** Whether an MCP tool should be registered for this agent (tool-level ACL check). */
  isToolAllowed(agentId: string, toolName: string): boolean {
    return this.acl.isToolAllowed(agentId, toolName)
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private assertPermission(agentId: string, namespace: string, permission: Permission): void {
    if (!this.acl.check(agentId, namespace, permission, this.defaultEnvironment)) {
      throw new Error(`Access denied: agent "${agentId}" cannot ${permission} namespace "${namespace}"`)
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
