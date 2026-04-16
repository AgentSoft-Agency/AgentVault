import * as readline from 'node:readline'
import { readFile, writeFile } from 'node:fs/promises'
import { resolve, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { stringify } from 'yaml'
import { parseAclConfig } from '../acl/acl-config.js'

// ---------------------------------------------------------------------------
// Prompt helpers
// ---------------------------------------------------------------------------

function prompt(rl: readline.Interface, question: string): Promise<string> {
  return new Promise((res) => rl.question(question, res))
}

async function promptRequired(rl: readline.Interface, question: string): Promise<string> {
  let value = ''
  while (!value.trim()) {
    value = await prompt(rl, question)
    if (!value.trim()) console.log('  (required — please enter a value)')
  }
  return value.trim()
}

// ---------------------------------------------------------------------------
// Infisical REST helpers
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
// Identity provisioning
// ---------------------------------------------------------------------------

interface IdentityResult {
  identity: { id: string; name: string }
}

async function createIdentity(
  baseUrl: string,
  token: string,
  name: string,
  organizationId: string,
  role: 'member' | 'admin' = 'member',
): Promise<string> {
  const result = await infisicalFetch<IdentityResult>({
    baseUrl,
    token,
    method: 'POST',
    path: '/api/v1/identities',
    body: { name, organizationId, role },
  })
  return result.identity.id
}

interface UniversalAuthResult {
  identityUniversalAuth: { clientId: string }
}

async function createUniversalAuth(
  baseUrl: string,
  token: string,
  identityId: string,
): Promise<string> {
  const result = await infisicalFetch<UniversalAuthResult>({
    baseUrl,
    token,
    method: 'POST',
    path: `/api/v1/auth/universal-auth/identities/${identityId}`,
    body: {},
  })
  return result.identityUniversalAuth.clientId
}

interface ClientSecretResult {
  // Infisical returns the secret value as a plain string at `clientSecret`,
  // alongside a `clientSecretData` metadata object. Older docs suggested a
  // nested `clientSecret.clientSecretValue` shape — that's incorrect for the
  // self-hosted API as of v0.60+.
  clientSecret: string
}

async function createClientSecret(
  baseUrl: string,
  token: string,
  identityId: string,
): Promise<string> {
  const result = await infisicalFetch<ClientSecretResult>({
    baseUrl,
    token,
    method: 'POST',
    path: `/api/v1/auth/universal-auth/identities/${identityId}/client-secrets`,
    body: {},
  })
  return result.clientSecret
}

async function checkConnectivity(baseUrl: string, token: string): Promise<void> {
  await infisicalFetch({ baseUrl, token, path: '/api/status' })
}

// ---------------------------------------------------------------------------
// Default ACL discovery
// ---------------------------------------------------------------------------

async function loadDefaultAclAgents(): Promise<string[]> {
  const __dirname = dirname(fileURLToPath(import.meta.url))
  const aclPath = join(__dirname, '../../vault-acl.default.yaml')
  const content = await readFile(aclPath, 'utf-8')
  const acl = parseAclConfig(content)
  const agents = new Set<string>()
  for (const domainAgents of Object.values(acl.domains)) {
    for (const agent of domainAgents) {
      agents.add(agent)
    }
  }
  return Array.from(agents)
}

// ---------------------------------------------------------------------------
// Main setup wizard
//
// v0.3.0 setup only provisions org-level identities — no workspace is created.
// Workspaces (agent-vault projects) are created on-demand via the MCP tool
// `vault_create_project` after the server starts.
// ---------------------------------------------------------------------------

export async function runSetup(): Promise<void> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })

  console.log('')
  console.log('agent-vault setup wizard (v0.3.0)')
  console.log('=================================')
  console.log('Provisions Infisical identities at the org level. Projects are')
  console.log('created later via the MCP tool `vault_create_project`.')
  console.log('')

  try {
    const baseUrl = await promptRequired(rl, 'Infisical URL (e.g. http://localhost:80): ')
    const adminToken = await promptRequired(rl, 'Admin API token (user JWT or PAT): ')
    const organizationId = await promptRequired(rl, 'Organization ID: ')

    const envListPrompt = await prompt(rl, 'Default environments for new projects [dev,qa,prod]: ')
    const envListInput = envListPrompt.trim() || 'dev,qa,prod'
    const environments = envListInput.split(',').map((e) => e.trim()).filter(Boolean)
    if (environments.length === 0) {
      console.error('At least one environment is required.')
      rl.close()
      process.exit(1)
    }

    rl.close()

    // Connectivity
    console.log('')
    process.stdout.write('Checking Infisical connectivity... ')
    try {
      await checkConnectivity(baseUrl, adminToken)
      console.log('OK')
    } catch (err) {
      console.log('FAILED')
      const msg = err instanceof Error ? err.message : String(err)
      console.error(`Cannot connect to Infisical at ${baseUrl}: ${msg}`)
      process.exit(1)
    }

    // Load agents from default ACL
    console.log('')
    process.stdout.write('Loading default ACL config... ')
    let agents: string[]
    try {
      agents = await loadDefaultAclAgents()
      console.log(`OK (${agents.length} agents found)`)
    } catch (err) {
      console.log('FAILED')
      const msg = err instanceof Error ? err.message : String(err)
      console.error(`Failed to load ACL config: ${msg}`)
      process.exit(1)
    }

    // Provision admin identity
    console.log('')
    console.log('Provisioning admin identity (vault-admin)...')
    let adminIdentity: { identityId: string; clientId: string; clientSecret: string } | undefined
    try {
      const adminIdentityId = await createIdentity(baseUrl, adminToken, 'vault-admin', organizationId, 'admin')
      const adminClientId = await createUniversalAuth(baseUrl, adminToken, adminIdentityId)
      const adminClientSecret = await createClientSecret(baseUrl, adminToken, adminIdentityId)
      adminIdentity = { identityId: adminIdentityId, clientId: adminClientId, clientSecret: adminClientSecret }
      console.log('  vault-admin ... OK')
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      console.log(`  vault-admin ... FAILED: ${msg}`)
      console.log('  Project creation via MCP will be unavailable until adminIdentity is set.')
    }

    // Provision per-agent identities
    console.log('')
    console.log('Provisioning per-agent machine identities...')
    const agentIdentities: Record<string, { identityId: string; clientId: string; clientSecret: string }> = {}
    const failed: string[] = []

    for (const agentName of agents) {
      const identityName = `vault-${agentName}`
      process.stdout.write(`  ${identityName} ... `)
      try {
        const identityId = await createIdentity(baseUrl, adminToken, identityName, organizationId)
        const clientId = await createUniversalAuth(baseUrl, adminToken, identityId)
        const clientSecret = await createClientSecret(baseUrl, adminToken, identityId)
        agentIdentities[agentName] = { identityId, clientId, clientSecret }
        console.log('OK')
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        console.log(`FAILED: ${msg}`)
        failed.push(agentName)
      }
    }

    if (failed.length > 0) {
      console.log('')
      console.log(`Warning: failed to provision ${failed.length} identities:`)
      for (const name of failed) console.log(`  - ${name}`)
    }

    // Write config + empty state
    const configPath = resolve(process.cwd(), 'vault-config.yaml')
    const statePath = resolve(process.cwd(), 'vault-state.json')

    const vaultConfig: Record<string, unknown> = {
      adapter: {
        type: 'infisical',
        connection: {
          siteUrl: baseUrl,
          organizationId,
        },
        environments,
        agentIdentities,
        ...(adminIdentity ? { adminIdentity } : {}),
      },
      defaultEnvironment: environments[0],
      statePath: './vault-state.json',
    }

    const yamlContent = stringify(vaultConfig, { lineWidth: 0 })
    await writeFile(configPath, yamlContent, 'utf-8')
    await writeFile(statePath, JSON.stringify({ workspaces: {} }, null, 2), 'utf-8')

    console.log('')
    console.log(`vault-config.yaml written to: ${configPath}`)
    console.log(`vault-state.json  written to: ${statePath}`)
    console.log('')
    console.log('Setup complete.')
    console.log(`  Environments:       ${environments.join(', ')}`)
    console.log(`  Default env:        ${environments[0]}`)
    console.log(`  Admin identity:     ${adminIdentity ? 'provisioned' : 'FAILED'}`)
    console.log(`  Agent identities:   ${agents.length - failed.length}/${agents.length}`)
    console.log('')
    console.log('Next steps:')
    console.log('  1. Start the MCP server with VAULT_AGENT_ID=senior-devops-engineer')
    console.log('  2. Call vault_create_project({ name: "<project>" }) from an agent to bootstrap a workspace')
    if (failed.length > 0) {
      console.log('  3. Some identities failed — re-run setup or provision them manually.')
    }
  } catch (err) {
    rl.close()
    throw err
  }
}
