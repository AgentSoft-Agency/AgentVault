// Types
export type {
  Secret,
  SecretMetadata,
  AclDomainMap,
  AclRule,
  AclOverride,
  Permission,
  AclConfig,
  AdapterConfig,
  AgentIdentity,
  VaultConfig,
  VaultState,
  RoleDefinition,
  AuditEvent,
  ToolResult,
} from './types.js'

// Port interface
export type { VaultAdapter, AuthToken } from './ports/vault-adapter.port.js'

// ACL
export { parseAclConfig } from './acl/acl-config.js'
export { AclEngine } from './acl/acl-engine.js'
export { BUILTIN_ROLES, isBuiltinRole } from './acl/roles.js'

// State
export { StateStore } from './state/state-store.js'

// Audit
export { AuditLogger } from './audit/audit-logger.js'

// Paths
export { defaultConfigDir, defaultConfigPath, resolveConfigPath, setupTargetDir } from './paths.js'

// Core
export { Vault, parseNamespace } from './core/vault.js'
export type { VaultOptions } from './core/vault.js'

// Adapters
export { InfisicalAdapter } from './adapters/infisical.adapter.js'

// MCP
export { createMcpServer } from './mcp/server.js'
