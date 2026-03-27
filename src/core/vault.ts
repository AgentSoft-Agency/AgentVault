import { AclEngine } from '../acl/acl-engine.js'
import type { VaultAdapter, AuthToken } from '../ports/vault-adapter.port.js'
import type { AclConfig, Secret, SecretMetadata, Permission } from '../types.js'

export class Vault {
  private acl: AclEngine
  private adapter: VaultAdapter
  private project: string
  private tokens: Map<string, AuthToken> = new Map()

  constructor(adapter: VaultAdapter, aclConfig: AclConfig, project: string) {
    this.adapter = adapter
    this.acl = new AclEngine(aclConfig)
    this.project = project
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

  async healthCheck(): Promise<boolean> {
    return this.adapter.healthCheck()
  }

  private assertPermission(agentId: string, namespace: string, permission: Permission): void {
    if (!this.acl.check(agentId, namespace, permission)) {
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
