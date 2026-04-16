import { readFile } from 'node:fs/promises'
import { parse } from 'yaml'
import { InfisicalSDK } from '@infisical/sdk'
import type { VaultConfig } from '../types.js'
import { resolveConfigPath } from '../paths.js'

// ---------------------------------------------------------------------------
// Config loading
// ---------------------------------------------------------------------------

async function loadVaultConfig(configPath: string): Promise<VaultConfig> {
  const content = await readFile(configPath, 'utf-8')
  return parse(content) as VaultConfig
}

// ---------------------------------------------------------------------------
// Connectivity check
// ---------------------------------------------------------------------------

async function checkInfisicalConnectivity(baseUrl: string): Promise<boolean> {
  try {
    const url = `${baseUrl.replace(/\/$/, '')}/api/status`
    const res = await fetch(url, { method: 'GET' })
    return res.ok
  } catch {
    return false
  }
}

// ---------------------------------------------------------------------------
// Identity validation via Universal Auth login
// ---------------------------------------------------------------------------

async function validateIdentity(
  baseUrl: string,
  agentName: string,
  clientId: string,
  clientSecret: string,
): Promise<{ valid: boolean; error?: string }> {
  try {
    const sdk = new InfisicalSDK({ siteUrl: baseUrl })
    await sdk.auth().universalAuth.login({ clientId, clientSecret })
    return { valid: true }
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err)
    return { valid: false, error }
  }
}

// ---------------------------------------------------------------------------
// Entrypoint
// ---------------------------------------------------------------------------

export async function runHealth(): Promise<void> {
  console.log('')
  console.log('agent-vault health check')
  console.log('========================')

  // Resolve config path: VAULT_CONFIG_PATH > ./vault-config.yaml > ~/.config/agent-vault/vault-config.yaml
  let configPath: string
  try {
    configPath = await resolveConfigPath()
  } catch (err) {
    console.log('Config: NOT FOUND')
    console.log('')
    console.log(err instanceof Error ? err.message : String(err))
    process.exit(1)
  }

  let config: VaultConfig | null = null
  process.stdout.write(`Config (${configPath}): `)
  try {
    config = await loadVaultConfig(configPath)
    console.log('OK')
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    console.log(`INVALID — ${msg}`)
    console.log('')
    console.log('Summary: config=FAILED')
    process.exit(1)
  }

  const baseUrl = config.adapter.connection.siteUrl
  if (!baseUrl) {
    console.log('')
    console.log('Error: adapter.connection.siteUrl is not set in vault-config.yaml')
    process.exit(1)
  }

  // 2. Connectivity
  process.stdout.write(`Connection (${baseUrl}): `)
  const connected = await checkInfisicalConnectivity(baseUrl)
  if (connected) {
    console.log('OK')
  } else {
    console.log('FAILED')
    console.log('')
    console.log('Summary: config=OK connection=FAILED')
    process.exit(1)
  }

  // 3. Validate each agent identity
  const agentIdentities = config.adapter.agentIdentities
  const agentNames = Object.keys(agentIdentities)

  console.log('')
  console.log(`Validating ${agentNames.length} agent identities...`)

  let valid = 0
  let invalid = 0

  for (const agentName of agentNames) {
    const identity = agentIdentities[agentName]!
    process.stdout.write(`  ${agentName} ... `)

    if (!identity.clientId || !identity.clientSecret) {
      console.log('INVALID (missing clientId or clientSecret in config)')
      invalid++
      continue
    }

    const result = await validateIdentity(baseUrl, agentName, identity.clientId, identity.clientSecret)
    if (result.valid) {
      console.log('OK')
      valid++
    } else {
      console.log(`INVALID — ${result.error ?? 'authentication failed'}`)
      invalid++
    }
  }

  // 4. Summary
  console.log('')
  console.log('Summary:')
  console.log(`  config:     OK`)
  console.log(`  connection: OK`)
  console.log(`  identities: ${valid}/${agentNames.length} valid`)

  if (invalid > 0) {
    console.log('')
    console.log(`${invalid} identity(ies) failed validation. Run "agent-vault rotate --all" to refresh credentials.`)
    process.exit(1)
  }

  console.log('')
  console.log('All checks passed.')
}
