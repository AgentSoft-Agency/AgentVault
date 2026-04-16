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
  ToolResult,
} from './types.js'

// Port interface
export type { VaultAdapter, AuthToken } from './ports/vault-adapter.port.js'

// ACL
export { parseAclConfig } from './acl/acl-config.js'
export { AclEngine } from './acl/acl-engine.js'

// Core
export { Vault } from './core/vault.js'
export type { VaultOptions } from './core/vault.js'

// Adapters
export { InfisicalAdapter } from './adapters/infisical.adapter.js'

// MCP
export { createMcpServer } from './mcp/server.js'
