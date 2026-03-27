export interface Secret {
  value: string
  metadata?: SecretMetadata
}

export interface SecretMetadata {
  description?: string
  createdBy?: string
  expiresAt?: string
  tags?: string[]
}

export interface AclDomainMap {
  [domain: string]: string[]
}

export interface AclRule {
  namespace: string
  permissions: Permission[]
}

export interface AclOverride {
  agent: string
  namespace: string
  permissions: Permission[]
}

export type Permission = 'read' | 'write' | 'delete' | 'list'

export interface AclConfig {
  domains: AclDomainMap
  access: AclRule[]
  overrides: AclOverride[]
}

export interface AdapterConfig {
  type: string
  connection: Record<string, string>
  agentIdentities: Record<string, AgentIdentity>
}

export interface AgentIdentity {
  clientId: string
  clientSecret: string
}

export interface VaultConfig {
  adapter: AdapterConfig
  defaultProject?: string
  aclPath?: string
}

export interface ToolResult {
  [key: string]: unknown
  content: { type: 'text'; text: string }[]
  isError?: boolean
}
