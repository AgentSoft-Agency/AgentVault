import { AclEngine } from '../acl/acl-engine.js'
import type { VaultAdapter, AuthToken } from '../ports/vault-adapter.port.js'
import type { AclConfig, Secret, SecretMetadata, Permission } from '../types.js'

export interface VaultOptions {
  /** Default agent-vault project (used only if namespaces are passed without a project prefix — not required). */
  defaultProject?: string
  /** Agent's pinned environment — used by ACL to resolve {env} template. */
  defaultEnvironment?: string
  /** Environments to bootstrap when createProject is invoked. */
  environments?: string[]
}

export class Vault {
  private acl: AclEngine
  private adapter: VaultAdapter
  private defaultProject: string | undefined
  private defaultEnvironment: string | undefined
  private environments: string[]
  private tokens: Map<string, AuthToken> = new Map()

  constructor(adapter: VaultAdapter, aclConfig: AclConfig, options: VaultOptions = {}) {
    this.adapter = adapter
    this.acl = new AclEngine(aclConfig)
    this.defaultProject = options.defaultProject
    this.defaultEnvironment = options.defaultEnvironment
    this.environments = options.environments ?? []
  }

  async authenticate(agentId: string): Promise<void> {
    const token = await this.adapter.authenticate(agentId)
    this.tokens.set(agentId, token)
  }

  async get(agentId: string, namespace: string, key: string): Promise<Secret | null> {
    this.assertPermission(agentId, namespace, 'read')
    const token = this.getToken(agentId)
    return this.adapter.get(token, `${namespace}/${key}`)
  }

  async set(agentId: string, namespace: string, key: string, value: string, metadata?: SecretMetadata): Promise<void> {
    this.assertPermission(agentId, namespace, 'write')
    const token = this.getToken(agentId)
    await this.adapter.set(token, `${namespace}/${key}`, value, metadata)
  }

  async delete(agentId: string, namespace: string, key: string): Promise<void> {
    this.assertPermission(agentId, namespace, 'delete')
    const token = this.getToken(agentId)
    await this.adapter.delete(token, `${namespace}/${key}`)
  }

  async list(agentId: string, namespace: string): Promise<string[]> {
    this.assertPermission(agentId, namespace, 'list')
    const token = this.getToken(agentId)
    return this.adapter.list(token, namespace)
  }

  async exists(agentId: string, namespace: string, key: string): Promise<boolean> {
    this.assertPermission(agentId, namespace, 'read')
    const token = this.getToken(agentId)
    return this.adapter.exists(token, `${namespace}/${key}`)
  }

  /**
   * Bootstrap a new agent-vault project. Gated by the 'create' permission on
   * the prospective project namespace (e.g. `ecommerce/*`). Uses the workspace-
   * admin identity to create folder trees across all configured environments.
   */
  async createProject(agentId: string, projectName: string): Promise<void> {
    if (this.environments.length === 0) {
      throw new Error(
        'No environments configured. Set `adapter.environments` in vault-config.yaml to enable project creation.',
      )
    }

    // ACL check against the project's root wildcard — creator must have 'create'
    // on the whole namespace, matching the devops override in the default ACL.
    this.assertPermission(agentId, `${projectName}/*`, 'create')

    const adminToken = await this.adapter.authenticateAdmin()
    await this.adapter.createProject(adminToken, projectName, this.environments)
  }

  async healthCheck(): Promise<boolean> {
    return this.adapter.healthCheck()
  }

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
}
