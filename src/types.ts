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
  /**
   * Reusable role templates. Built-in roles (worker, planner, tester, devops,
   * shared-reader, auditor, custom) are always available; user-defined roles listed
   * here either extend the set or override built-ins of the same name.
   */
  roles?: Record<string, RoleDefinition>
  /**
   * Maps an agent name to a role name. When AclEngine loads, role rules get
   * materialized into per-agent overrides + tool allow-lists, so the existing
   * check() logic needs no change.
   */
  agentRoles?: Record<string, string>
}

/**
 * Reusable permission template. When assigned to an agent via agentRoles:
 *   - role.access entries are added as per-agent overrides (templates like {domain} are
 *     resolved against the agent's domain at check-time)
 *   - role.overrides entries are added as per-agent overrides (same agent scope)
 *   - role.tools (if non-null) becomes the agent's tool allow-list
 */
export interface RoleDefinition {
  access?: AclRule[]
  overrides?: AclRule[]
  /** null = no tool restriction; array = restrict to named tools. */
  tools?: string[] | null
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
  /**
   * Append-only JSONL audit log. Every tool call records session agent, claimed agent,
   * tool name, namespace/key, permission, and result. Defaults to ./vault-audit.jsonl
   * next to vault-config.yaml. Set to null to disable.
   */
  auditLogPath?: string | null
}

/**
 * One audit-log entry. Emitted for every MCP tool invocation — allowed or denied.
 * Written as JSONL (one object per line) so it's trivially grep/jq-able.
 */
export interface AuditEvent {
  ts: string // ISO-8601
  /** The identity the call was executed as — authoritative for ACL + Infisical auth. */
  agent: string
  /**
   * Optional: the MCP server's `VAULT_DEFAULT_AGENT` at the time of the call, for context.
   * Null when the server was launched without a default (pure per-call identity mode).
   */
  defaultAgent?: string | null
  tool: string
  namespace?: string
  key?: string
  permission?: Permission
  result: 'allowed' | 'denied' | 'error'
  reason?: string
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
