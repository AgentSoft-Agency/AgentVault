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

    const envListInput = await promptRequired(rl, 'Environments (comma-separated, e.g. "dev,qa,prod"): ')
    const environments = envListInput.split(',').map((e) => e.trim()).filter(Boolean)
    if (environments.length === 0) {
      console.error('At least one environment is required.')
      rl.close()
      process.exit(1)
    }

    const defaultEnvPrompt = await prompt(rl, `Default environment for global/personal secrets [${environments[0]}]: `)
    const defaultEnvironment = defaultEnvPrompt.trim() || environments[0]!
    if (!environments.includes(defaultEnvironment)) {
      console.error(`Default env "${defaultEnvironment}" is not in the environments list.`)
      rl.close()
      process.exit(1)
    }

    const projectNameInput = await prompt(rl, 'Initial project name (optional — devops can create projects later via MCP): ')
    const projectName = projectNameInput.trim() || undefined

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

    // 4. Create folders in Infisical
    const domains = ['backend', 'frontend', 'mobile', 'devops', 'qa', 'shared']
    console.log('')
    console.log('Creating folders...')

    // Global folder — lives in the default env (personal/shared namespaces are not env-scoped).
    process.stdout.write(`  [${defaultEnvironment}] /global ... `)
    try {
      await createFolder(baseUrl, adminToken, workspaceId, defaultEnvironment, 'global', '/')
      console.log('created')
    } catch {
      console.log('skipped (may already exist)')
    }

    // Project folders — created in every env so dev/qa/prod all have them.
    if (projectName) {
      for (const env of environments) {
        process.stdout.write(`  [${env}] /${projectName} ... `)
        try {
          await createFolder(baseUrl, adminToken, workspaceId, env, projectName, '/')
          console.log('created')
        } catch {
          console.log('skipped (may already exist)')
        }
        for (const domain of domains) {
          process.stdout.write(`  [${env}] /${projectName}/${domain} ... `)
          try {
            await createFolder(baseUrl, adminToken, workspaceId, env, domain, `/${projectName}`)
            console.log('created')
          } catch {
            console.log('skipped (may already exist)')
          }
        }
      }
    } else {
      console.log('  (no initial project — devops can bootstrap one later via vault_create_project)')
    }

    // 5. Provision the admin identity (for project creation at runtime).
    console.log('')
    console.log('Provisioning admin identity (vault-admin)...')
    let adminIdentity: { clientId: string; clientSecret: string } | undefined
    try {
      const adminIdentityId = await createIdentity(baseUrl, adminToken, 'vault-admin', organizationId, 'admin')
      const adminClientId = await createUniversalAuth(baseUrl, adminToken, adminIdentityId)
      const adminClientSecret = await createClientSecret(baseUrl, adminToken, adminIdentityId)
      adminIdentity = { clientId: adminClientId, clientSecret: adminClientSecret }
      console.log('  vault-admin ... OK')
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      console.log(`  vault-admin ... FAILED: ${msg}`)
      console.log('  Project creation via MCP will be unavailable until adminIdentity is set.')
    }

    // 6. Provision per-agent machine identities and Universal Auth credentials
    console.log('')
    console.log('Provisioning per-agent machine identities...')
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

    // 7. Write vault-config.yaml
    const configPath = resolve(process.cwd(), 'vault-config.yaml')
    const vaultConfig: Record<string, unknown> = {
      adapter: {
        type: 'infisical',
        connection: {
          siteUrl: baseUrl,
          projectId: workspaceId,
          environment: defaultEnvironment,
        },
        environments,
        agentIdentities,
        ...(adminIdentity ? { adminIdentity } : {}),
      },
      defaultEnvironment,
      ...(projectName ? { defaultProject: projectName } : {}),
    }

    const yamlContent = stringify(vaultConfig, { lineWidth: 0 })
    await writeFile(configPath, yamlContent, 'utf-8')

    console.log('')
    console.log(`vault-config.yaml written to: ${configPath}`)
    console.log('')
    console.log('Setup complete.')
    console.log(`  Environments:         ${environments.join(', ')}`)
    console.log(`  Default environment:  ${defaultEnvironment}`)
    console.log(`  Initial project:      ${projectName ?? '(none)'}`)
    console.log(`  Admin identity:       ${adminIdentity ? 'provisioned' : 'FAILED (project creation disabled)'}`)
    console.log(`  Agent identities:     ${agents.length - failed.length}/${agents.length}`)
    if (failed.length > 0) {
      console.log('  Some identities failed — re-run setup or provision them manually.')
    }
  } catch (err) {
    rl.close()
    throw err
  }
}
