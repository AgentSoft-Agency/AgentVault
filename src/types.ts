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

export type Permission = 'read' | 'write' | 'delete' | 'list' | 'create'

export interface AclConfig {
  domains: AclDomainMap
  access: AclRule[]
  overrides: AclOverride[]
  /**
   * Per-agent tool allow-list. Agents listed here are restricted to only the tools named;
   * agents not listed get every registered tool (backward-compatible default).
   * Layered above the namespace ACL — tool-level denial prevents the tool from being
   * registered at all, so the MCP client never sees it in tools/list.
   */
  tools?: Record<string, string[]>
}

export interface AgentIdentity {
  /** Infisical identity UUID — used to grant workspace memberships on project creation. */
  identityId: string
  clientId: string
  clientSecret: string
}

export interface AdapterConfig {
  type: string
  connection: Record<string, string>
  agentIdentities: Record<string, AgentIdentity>
  /** Workspace-admin identity used for project bootstrap (workspace + env + folder creation). */
  adminIdentity?: AgentIdentity
  /** Default environments created for every new workspace (e.g. ["dev", "qa", "prod"]). */
  environments?: string[]
}

export interface VaultConfig {
  adapter: AdapterConfig
  defaultEnvironment?: string
  aclPath?: string
  /** Path to the runtime state file. Defaults to ./vault-state.json next to vault-config.yaml. */
  statePath?: string
}

/** Runtime state — mutable, updated when projects are created. Persisted separately from config. */
export interface VaultState {
  /** Maps agent-vault project names to backend workspace identifiers. */
  workspaces: Record<string, string>
}

export interface ToolResult {
  [key: string]: unknown
  content: { type: 'text'; text: string }[]
  isError?: boolean
}
