import * as readline from 'node:readline'
import { readFile, writeFile } from 'node:fs/promises'
import { resolve, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { stringify } from 'yaml'
import { parseAclConfig } from '../acl/acl-config.js'

// ---------------------------------------------------------------------------
// Prompt helper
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
// API operations
// ---------------------------------------------------------------------------

async function checkConnectivity(baseUrl: string, token: string): Promise<void> {
  await infisicalFetch({ baseUrl, token, path: '/api/status' })
}

interface IdentityResult {
  identity: { id: string; name: string }
}

async function createIdentity(
  baseUrl: string,
  token: string,
  name: string,
  organizationId: string,
): Promise<string> {
  const result = await infisicalFetch<IdentityResult>({
    baseUrl,
    token,
    method: 'POST',
    path: '/api/v1/identities',
    body: { name, organizationId, role: 'member' },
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
  clientSecret: { clientSecretValue: string }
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
  return result.clientSecret.clientSecretValue
}

async function createFolder(
  baseUrl: string,
  token: string,
  workspaceId: string,
  environment: string,
  name: string,
  path: string,
): Promise<void> {
  await infisicalFetch({
    baseUrl,
    token,
    method: 'POST',
    path: '/api/v1/folders',
    body: { workspaceId, environment, name, path },
  })
}

// ---------------------------------------------------------------------------
// Load default ACL to discover agents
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
// ---------------------------------------------------------------------------

export async function runSetup(): Promise<void> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })

  console.log('')
  console.log('agent-vault setup wizard')
  console.log('========================')
  console.log('This will provision Infisical identities for all agentflow agents.')
  console.log('')

  try {
    // 1. Gather connection details
    const baseUrl = await promptRequired(rl, 'Infisical URL (e.g. https://app.infisical.com): ')
    const adminToken = await promptRequired(rl, 'Admin API token: ')
    const organizationId = await promptRequired(rl, 'Organization ID: ')
    const workspaceId = await promptRequired(rl, 'Project ID (workspace ID): ')
    const environment = await promptRequired(rl, 'Environment (e.g. dev): ')
    const projectName = await promptRequired(rl, 'Project name for agentflow secrets: ')

    rl.close()

    // 2. Check connectivity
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

    // 3. Load agents from default ACL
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

    // 4. Create domain folders in Infisical
    console.log('')
    console.log('Creating domain folders...')
    const domains = ['backend', 'frontend', 'mobile', 'devops', 'qa', 'shared']
    for (const domain of domains) {
      process.stdout.write(`  /${projectName}/${domain} ... `)
      try {
        await createFolder(baseUrl, adminToken, workspaceId, environment, domain, `/${projectName}`)
        console.log('created')
      } catch {
        // Folder may already exist — not fatal
        console.log('skipped (may already exist)')
      }
    }

    // Also create the global folder
    process.stdout.write(`  /global ... `)
    try {
      await createFolder(baseUrl, adminToken, workspaceId, environment, 'global', '/')
      console.log('created')
    } catch {
      console.log('skipped (may already exist)')
    }

    // 5. Provision machine identities and Universal Auth credentials
    console.log('')
    console.log('Provisioning machine identities...')
    const agentIdentities: Record<string, { clientId: string; clientSecret: string }> = {}
    const failed: string[] = []

    for (const agentName of agents) {
      const identityName = `vault-${agentName}`
      process.stdout.write(`  ${identityName} ... `)
      try {
        const identityId = await createIdentity(baseUrl, adminToken, identityName, organizationId)
        const clientId = await createUniversalAuth(baseUrl, adminToken, identityId)
        const clientSecret = await createClientSecret(baseUrl, adminToken, identityId)
        agentIdentities[agentName] = { clientId, clientSecret }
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
      for (const name of failed) {
        console.log(`  - ${name}`)
      }
    }

    // 6. Write vault-config.yaml
    const configPath = resolve(process.cwd(), 'vault-config.yaml')
    const vaultConfig = {
      adapter: {
        type: 'infisical',
        connection: {
          siteUrl: baseUrl,
          projectId: workspaceId,
          environment,
        },
        agentIdentities,
      },
      defaultProject: projectName,
    }

    const yamlContent = stringify(vaultConfig, { lineWidth: 0 })
    await writeFile(configPath, yamlContent, 'utf-8')

    console.log('')
    console.log(`vault-config.yaml written to: ${configPath}`)
    console.log('')
    console.log('Setup complete.')
    console.log(`  Identities provisioned: ${agents.length - failed.length}/${agents.length}`)
    if (failed.length > 0) {
      console.log('  Some identities failed — re-run setup or provision them manually.')
    }
  } catch (err) {
    rl.close()
    throw err
  }
}
