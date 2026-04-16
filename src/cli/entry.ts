#!/usr/bin/env node
import { readFile } from 'node:fs/promises'
import { resolve, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import type { VaultConfig, AclConfig } from '../types.js'
import { parseAclConfig } from '../acl/acl-config.js'
import { Vault } from '../core/vault.js'
import { StateStore } from '../state/state-store.js'
import { AuditLogger } from '../audit/audit-logger.js'
import { createMcpServer } from '../mcp/server.js'
import { resolveConfigPath } from '../paths.js'

async function readVersion(): Promise<string> {
  try {
    const __dirname = dirname(fileURLToPath(import.meta.url))
    const pkg = JSON.parse(await readFile(join(__dirname, '../../package.json'), 'utf-8'))
    return pkg.version ?? '0.0.0'
  } catch {
    return '0.0.0'
  }
}

async function loadVaultConfig(configPath: string): Promise<VaultConfig> {
  const content = await readFile(configPath, 'utf-8')
  return parse(content) as VaultConfig
}

async function loadAclConfig(aclPath: string): Promise<AclConfig> {
  const content = await readFile(aclPath, 'utf-8')
  return parseAclConfig(content)
}

function resolveAclPath(config: VaultConfig, configDir: string): string {
  if (config.aclPath) return resolve(configDir, config.aclPath)
  const __dirname = dirname(fileURLToPath(import.meta.url))
  return join(__dirname, '../../vault-acl.default.yaml')
}

function resolveStatePath(config: VaultConfig, configDir: string): string {
  if (config.statePath) return resolve(configDir, config.statePath)
  return resolve(configDir, 'vault-state.json')
}

function resolveAuditLogPath(config: VaultConfig, configDir: string): string | null {
  // Explicit null in config → audit disabled.
  if (config.auditLogPath === null) return null
  if (config.auditLogPath) return resolve(configDir, config.auditLogPath)
  return resolve(configDir, 'vault-audit.jsonl')
}

async function startMcpServer(): Promise<void> {
  // v0.7.0: identity is per-call via the tool's `agent` param. VAULT_DEFAULT_AGENT is
  // an optional convenience fallback for single-identity sessions. We still honor the
  // legacy VAULT_AGENT_ID env var for one release so existing .mcp.json files keep
  // working — with a stderr deprecation note.
  let defaultAgent: string | null = process.env.VAULT_DEFAULT_AGENT ?? null
  if (!defaultAgent && process.env.VAULT_AGENT_ID) {
    console.error('[agent-vault] VAULT_AGENT_ID is deprecated — use VAULT_DEFAULT_AGENT instead (same semantics).')
    defaultAgent = process.env.VAULT_AGENT_ID
  }

  // Resolve config path: VAULT_CONFIG_PATH > ./vault-config.yaml > ~/.config/agent-vault/vault-config.yaml
  let resolvedConfigPath: string
  try {
    resolvedConfigPath = await resolveConfigPath()
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err))
    process.exit(1)
  }
  const config = await loadVaultConfig(resolvedConfigPath)
  const configDir = dirname(resolvedConfigPath)
  const aclPath = resolveAclPath(config, configDir)
  const aclConfig = await loadAclConfig(aclPath)
  const statePath = resolveStatePath(config, configDir)
  const state = await StateStore.load(statePath)

  const auditLogPath = resolveAuditLogPath(config, configDir)
  const audit = new AuditLogger(auditLogPath)

  const defaultEnvironment = process.env.VAULT_ENV ?? config.defaultEnvironment

  const adapter = await createAdapter(config)
  await adapter.initialize(config.adapter)

  const vault = new Vault(adapter, aclConfig, state, {
    defaultEnvironment,
    environments: config.adapter.environments,
  })
  // Pre-warm the default agent's auth if one is set. Lazy auth picks up the rest
  // (and tolerates this missing — if the agent isn't in config we'll surface the
  // error on the first tool call rather than failing server startup).
  if (defaultAgent && config.adapter.agentIdentities[defaultAgent]) {
    try {
      await vault.authenticate(defaultAgent)
    } catch {
      // Non-fatal — lazy auth will retry on first call.
    }
  }

  const version = await readVersion()
  const server = createMcpServer(vault, defaultAgent, version, audit)
  const transport = new StdioServerTransport()

  const shutdown = async () => process.exit(0)
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)

  await server.connect(transport)
}

async function createAdapter(config: VaultConfig) {
  switch (config.adapter.type) {
    case 'infisical': {
      const { InfisicalAdapter } = await import('../adapters/infisical.adapter.js')
      return new InfisicalAdapter()
    }
    default:
      throw new Error(`Unknown adapter type: "${config.adapter.type}". Supported: infisical`)
  }
}

async function main(): Promise<void> {
  const command = process.argv[2]

  switch (command) {
    case 'setup': {
      const { runSetup } = await import('./setup.js')
      await runSetup(process.argv.slice(3))
      break
    }
    case 'rotate': {
      const { runRotate } = await import('./rotate.js')
      await runRotate(process.argv.slice(3))
      break
    }
    case 'health': {
      const { runHealth } = await import('./health.js')
      await runHealth()
      break
    }
    case 'detect': {
      const { runDetect } = await import('./detect.js')
      await runDetect(process.argv.slice(3))
      break
    }
    case 'add-agent': {
      const { runAddAgent } = await import('./add-agent.js')
      await runAddAgent(process.argv.slice(3))
      break
    }
    case 'remove-agent': {
      const { runRemoveAgent } = await import('./remove-agent.js')
      await runRemoveAgent(process.argv.slice(3))
      break
    }
    case 'roles': {
      const { runRoles } = await import('./roles.js')
      await runRoles(process.argv.slice(3))
      break
    }
    default:
      await startMcpServer()
  }
}

main().catch((err) => {
  console.error('agent-vault failed:', err instanceof Error ? err.message : err)
  process.exit(1)
})
