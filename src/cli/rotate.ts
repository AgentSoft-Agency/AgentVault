import { readFile, writeFile } from 'node:fs/promises'
import { parse, stringify } from 'yaml'
import type { VaultConfig } from '../types.js'
import { resolveConfigPath } from '../paths.js'

// ---------------------------------------------------------------------------
// Infisical REST helper
// ---------------------------------------------------------------------------

interface InfisicalFetchOptions {
  baseUrl: string
  token: string
  method?: string
  path: string
  body?: unknown
}

async function infisicalFetch<T = unknown>(opts: InfisicalFetchOptions): Promise<T> {
  const url = `${opts.baseUrl.replace(/\/$/, '')}${opts.path}`
  const res = await fetch(url, {
    method: opts.method ?? 'GET',
    headers: {
      Authorization: `Bearer ${opts.token}`,
      'Content-Type': 'application/json',
    },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  })

  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(`Infisical ${opts.method ?? 'GET'} ${opts.path} → ${res.status}: ${text}`)
  }

  return res.json() as Promise<T>
}

// ---------------------------------------------------------------------------
// API operations
// ---------------------------------------------------------------------------

interface Identity {
  id: string
  name: string
}

interface IdentityListResult {
  identities: { identity: Identity }[]
}

async function listIdentities(baseUrl: string, token: string): Promise<Identity[]> {
  const result = await infisicalFetch<IdentityListResult>({
    baseUrl,
    token,
    path: '/api/v1/auth/universal-auth/identities',
  })
  return result.identities.map((i) => i.identity)
}

interface ClientSecret {
  id: string
}

interface ClientSecretListResult {
  clientSecretData: ClientSecret[]
}

async function listClientSecrets(
  baseUrl: string,
  token: string,
  identityId: string,
): Promise<ClientSecret[]> {
  const result = await infisicalFetch<ClientSecretListResult>({
    baseUrl,
    token,
    path: `/api/v1/auth/universal-auth/identities/${identityId}/client-secrets`,
  })
  return result.clientSecretData
}

interface NewClientSecretResult {
  clientSecret: string
}

async function createClientSecret(
  baseUrl: string,
  token: string,
  identityId: string,
): Promise<string> {
  const result = await infisicalFetch<NewClientSecretResult>({
    baseUrl,
    token,
    method: 'POST',
    path: `/api/v1/auth/universal-auth/identities/${identityId}/client-secrets`,
    body: {},
  })
  return result.clientSecret
}

async function revokeClientSecret(
  baseUrl: string,
  token: string,
  identityId: string,
  secretId: string,
): Promise<void> {
  await infisicalFetch({
    baseUrl,
    token,
    method: 'DELETE',
    path: `/api/v1/auth/universal-auth/identities/${identityId}/client-secrets/${secretId}`,
  })
}

interface UniversalAuthInfo {
  identityUniversalAuth: { clientId: string }
}

async function getClientId(baseUrl: string, token: string, identityId: string): Promise<string> {
  const result = await infisicalFetch<UniversalAuthInfo>({
    baseUrl,
    token,
    path: `/api/v1/auth/universal-auth/identities/${identityId}`,
  })
  return result.identityUniversalAuth.clientId
}

// ---------------------------------------------------------------------------
// Config loading / writing
// ---------------------------------------------------------------------------

async function loadVaultConfig(configPath: string): Promise<VaultConfig> {
  const content = await readFile(configPath, 'utf-8')
  return parse(content) as VaultConfig
}

async function writeVaultConfig(configPath: string, config: VaultConfig): Promise<void> {
  const yamlContent = stringify(config, { lineWidth: 0 })
  await writeFile(configPath, yamlContent, 'utf-8')
}

// ---------------------------------------------------------------------------
// Rotation logic
// ---------------------------------------------------------------------------

async function rotateAgent(
  agentName: string,
  baseUrl: string,
  adminToken: string,
  config: VaultConfig,
): Promise<boolean> {
  const identityName = `vault-${agentName}`
  process.stdout.write(`  ${agentName} ... `)

  try {
    // Find the identity by name
    const identities = await listIdentities(baseUrl, adminToken)
    const identity = identities.find((i) => i.name === identityName)
    if (!identity) {
      console.log(`SKIPPED (identity "${identityName}" not found in Infisical)`)
      return false
    }

    // Get current clientId
    const clientId = await getClientId(baseUrl, adminToken, identity.id)

    // List existing secrets (to revoke after creating new one)
    const oldSecrets = await listClientSecrets(baseUrl, adminToken, identity.id)

    // Create new secret
    const newSecret = await createClientSecret(baseUrl, adminToken, identity.id)

    // Revoke all old secrets
    for (const secret of oldSecrets) {
      try {
        await revokeClientSecret(baseUrl, adminToken, identity.id, secret.id)
      } catch {
        // Non-fatal — old secret may have expired already
      }
    }

    // Update config in memory — preserve identityId so workspace-membership grants still work.
    config.adapter.agentIdentities[agentName] = { identityId: identity.id, clientId, clientSecret: newSecret }
    console.log('OK')
    return true
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    console.log(`FAILED: ${msg}`)
    return false
  }
}

// ---------------------------------------------------------------------------
// Entrypoint
// ---------------------------------------------------------------------------

export async function runRotate(args: string[]): Promise<void> {
  const adminToken = process.env.INFISICAL_TOKEN
  if (!adminToken) {
    console.error('Error: INFISICAL_TOKEN environment variable is required for rotation.')
    process.exit(1)
  }

  const rotateAll = args.includes('--all')
  const agentName = !rotateAll ? args.find((a) => !a.startsWith('--')) : undefined

  if (!rotateAll && !agentName) {
    console.error('Usage: agent-vault rotate <agent-name>')
    console.error('       agent-vault rotate --all')
    process.exit(1)
  }

  let configPath: string
  try {
    configPath = await resolveConfigPath()
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err))
    process.exit(1)
  }

  let config: VaultConfig
  try {
    config = await loadVaultConfig(configPath)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    console.error(`Failed to load vault-config.yaml at ${configPath}: ${msg}`)
    process.exit(1)
  }

  const baseUrl = config.adapter.connection.siteUrl
  if (!baseUrl) {
    console.error('Error: adapter.connection.siteUrl is not set in vault-config.yaml')
    process.exit(1)
  }

  // Determine which agents to rotate
  let agentsToRotate: string[]
  if (rotateAll) {
    agentsToRotate = Object.keys(config.adapter.agentIdentities)
    if (agentsToRotate.length === 0) {
      console.log('No agent identities found in vault-config.yaml. Nothing to rotate.')
      process.exit(0)
    }
  } else {
    // Single agent
    if (!config.adapter.agentIdentities[agentName!]) {
      console.error(
        `Agent "${agentName}" is not in vault-config.yaml (adapter.agentIdentities). ` +
          `Run setup first or check the agent name.`,
      )
      process.exit(1)
    }
    agentsToRotate = [agentName!]
  }

  console.log('')
  console.log(`Rotating credentials for ${agentsToRotate.length} agent(s)...`)

  let succeeded = 0
  let failed = 0
  for (const name of agentsToRotate) {
    const ok = await rotateAgent(name, baseUrl, adminToken, config)
    if (ok) succeeded++
    else failed++
  }

  // Write updated config
  try {
    await writeVaultConfig(configPath, config)
    console.log('')
    console.log(`vault-config.yaml updated: ${configPath}`)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    console.error(`Failed to write vault-config.yaml: ${msg}`)
    process.exit(1)
  }

  console.log('')
  console.log(`Rotation complete. Succeeded: ${succeeded}, Failed: ${failed}`)

  if (failed > 0) {
    process.exit(1)
  }
}
