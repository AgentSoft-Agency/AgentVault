#!/usr/bin/env node
import { readFile } from 'node:fs/promises'
import { resolve, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import type { VaultConfig, AclConfig } from '../types.js'
import { parseAclConfig } from '../acl/acl-config.js'
import { Vault } from '../core/vault.js'
import { createMcpServer } from '../mcp/server.js'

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
  // Default: vault-acl.default.yaml shipped with the package
  const __dirname = dirname(fileURLToPath(import.meta.url))
  return join(__dirname, '../../vault-acl.default.yaml')
}

async function startMcpServer(): Promise<void> {
  const agentId = process.env.VAULT_AGENT_ID
  const configPath = process.env.VAULT_CONFIG_PATH

  if (!agentId) {
    console.error('VAULT_AGENT_ID environment variable is required')
    process.exit(1)
  }
  if (!configPath) {
    console.error('VAULT_CONFIG_PATH environment variable is required')
    process.exit(1)
  }

  const resolvedConfigPath = resolve(configPath)
  const config = await loadVaultConfig(resolvedConfigPath)
  const aclPath = resolveAclPath(config, dirname(resolvedConfigPath))
  const aclConfig = await loadAclConfig(aclPath)

  // Project and env are optional session defaults.
  // Namespaces are fully qualified by the caller (e.g. "ecommerce/dev/backend/KEY");
  // the env default is only consulted by the ACL when resolving the {env} template.
  const defaultProject = process.env.VAULT_PROJECT ?? config.defaultProject
  const defaultEnvironment = process.env.VAULT_ENV ?? config.defaultEnvironment

  // Dynamic adapter import based on config type
  const adapter = await createAdapter(config)
  await adapter.initialize(config.adapter)

  const vault = new Vault(adapter, aclConfig, {
    defaultProject,
    defaultEnvironment,
    environments: config.adapter.environments,
  })
  await vault.authenticate(agentId)

  const version = await readVersion()
  const server = createMcpServer(vault, agentId, version)
  const transport = new StdioServerTransport()

  const shutdown = async () => {
    process.exit(0)
  }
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
      await runSetup()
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
    default:
      await startMcpServer()
  }
}

main().catch((err) => {
  console.error('agent-vault failed:', err instanceof Error ? err.message : err)
  process.exit(1)
})
