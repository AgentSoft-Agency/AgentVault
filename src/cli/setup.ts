import * as readline from 'node:readline'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { resolve, dirname, join } from 'node:path'
import { homedir } from 'node:os'
import { parse, stringify } from 'yaml'
import { setupTargetDir, defaultConfigDir } from '../paths.js'
import {
  scanAgents,
  defaultScanSources,
  type DetectedAgent,
  type ScanOptions,
} from '../detection/scanner.js'
import { resolveAgentflowAssignment } from '../detection/agentflow-conventions.js'
import { BUILTIN_ROLES } from '../acl/roles.js'

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface ResolvedAgent {
  name: string
  domain: string
  role: string
  source: 'agentflow' | 'user'
}

interface ProvisionedIdentity {
  name: string
  identityId: string
  clientId: string
  clientSecret: string
  role: string
  domain: string
}

interface SetupOptions {
  agentsFile?: string
  noAgentflow?: boolean
  extraScanPaths?: string[]
  /** When true, write config/ACL/state to $PWD (legacy v0.5.0 behavior) instead of ~/.config/agent-vault. */
  projectScope?: boolean
}

// ---------------------------------------------------------------------------
// Prompt helpers
// ---------------------------------------------------------------------------

function prompt(rl: readline.Interface, q: string): Promise<string> {
  return new Promise((res) => rl.question(q, res))
}

async function promptRequired(rl: readline.Interface, q: string): Promise<string> {
  let value = ''
  while (!value.trim()) {
    value = await prompt(rl, q)
    if (!value.trim()) console.log('  (required — please enter a value)')
  }
  return value.trim()
}

// ---------------------------------------------------------------------------
// Infisical REST helpers
// ---------------------------------------------------------------------------

interface FetchOpts {
  baseUrl: string
  token: string
  method?: string
  path: string
  body?: unknown
}

async function infisicalFetch<T = unknown>(opts: FetchOpts): Promise<T> {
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

async function checkConnectivity(baseUrl: string, token: string): Promise<void> {
  await infisicalFetch({ baseUrl, token, path: '/api/status' })
}

interface ExistingIdentity {
  id: string
  name: string
}

async function listUniversalAuthIdentities(baseUrl: string, token: string): Promise<ExistingIdentity[]> {
  // Only identities with universal-auth configured — which is what we create.
  // Anything else (service tokens, user accounts) is ignored.
  try {
    const result = await infisicalFetch<{ identities: { identity: ExistingIdentity }[] }>({
      baseUrl,
      token,
      path: '/api/v1/auth/universal-auth/identities',
    })
    return result.identities.map((i) => i.identity)
  } catch {
    // Endpoint not available or permission denied — treat as "no existing" and let provisioning proceed.
    return []
  }
}

async function createIdentity(
  baseUrl: string,
  token: string,
  name: string,
  organizationId: string,
  role: 'member' | 'admin' = 'member',
): Promise<string> {
  const r = await infisicalFetch<{ identity: { id: string } }>({
    baseUrl,
    token,
    method: 'POST',
    path: '/api/v1/identities',
    body: { name, organizationId, role },
  })
  return r.identity.id
}

async function createUniversalAuth(baseUrl: string, token: string, identityId: string): Promise<string> {
  const r = await infisicalFetch<{ identityUniversalAuth: { clientId: string } }>({
    baseUrl,
    token,
    method: 'POST',
    path: `/api/v1/auth/universal-auth/identities/${identityId}`,
    body: {},
  })
  return r.identityUniversalAuth.clientId
}

async function createClientSecret(baseUrl: string, token: string, identityId: string): Promise<string> {
  const r = await infisicalFetch<{ clientSecret: string }>({
    baseUrl,
    token,
    method: 'POST',
    path: `/api/v1/auth/universal-auth/identities/${identityId}/client-secrets`,
    body: {},
  })
  return r.clientSecret
}

// ---------------------------------------------------------------------------
// Role validation
// ---------------------------------------------------------------------------

const VALID_DOMAINS = ['backend', 'frontend', 'mobile', 'devops', 'qa', 'shared'] as const
const VALID_ROLES = Object.keys(BUILTIN_ROLES)

function isValidDomain(d: string): boolean {
  return (VALID_DOMAINS as readonly string[]).includes(d)
}

function isValidRole(r: string): boolean {
  return VALID_ROLES.includes(r)
}

// ---------------------------------------------------------------------------
// Agent resolution — merge detection + frontmatter + conventions + prompts
// ---------------------------------------------------------------------------

async function resolveAgentsInteractively(
  rl: readline.Interface,
  detected: DetectedAgent[],
  noAgentflow: boolean,
): Promise<ResolvedAgent[]> {
  const resolved: ResolvedAgent[] = []
  const unmappedAgentflow: DetectedAgent[] = []

  // Auto-resolve agentflow agents (unless --no-agentflow).
  if (!noAgentflow) {
    for (const agent of detected) {
      if (agent.source !== 'agentflow') continue
      const assignment = resolveAgentflowAssignment(agent)
      if (assignment && isValidDomain(assignment.domain) && isValidRole(assignment.role)) {
        resolved.push({ name: agent.name, domain: assignment.domain, role: assignment.role, source: 'agentflow' })
      } else {
        unmappedAgentflow.push(agent)
      }
    }
    if (resolved.length > 0) {
      console.log(`\nAuto-assigning ${resolved.length} agentflow agents by convention.`)
    }
  }

  // Prompt for unmapped agentflow agents.
  if (unmappedAgentflow.length > 0) {
    console.log(`\n${unmappedAgentflow.length} agentflow agents did not match any convention. Please assign:`)
    for (const agent of unmappedAgentflow) {
      const { domain, role } = await promptAgentAssignment(rl, agent)
      resolved.push({ name: agent.name, domain, role, source: 'agentflow' })
    }
  }

  // Interactive selection for user agents.
  const userAgents = detected.filter((a) => a.source === 'user')
  if (userAgents.length > 0) {
    const selected = await selectUserAgents(rl, userAgents)
    for (const agent of selected) {
      const { domain, role } = await promptAgentAssignment(rl, agent)
      resolved.push({ name: agent.name, domain, role, source: 'user' })
    }
  }

  return resolved
}

async function selectUserAgents(
  rl: readline.Interface,
  agents: DetectedAgent[],
): Promise<DetectedAgent[]> {
  console.log(`\n${agents.length} user agents detected (not from agentflow/):`)
  agents.forEach((a, i) => {
    const desc = a.description ? ` — ${truncate(a.description, 50)}` : ''
    console.log(`  ${i + 1}) ${a.name}${desc}`)
  })
  const answer = await prompt(rl, 'Register which? (comma-separated indices, "a" for all, "n"/empty for none): ')
  const trimmed = answer.trim().toLowerCase()

  if (trimmed === '' || trimmed === 'n' || trimmed === 'none') return []
  if (trimmed === 'a' || trimmed === 'all') return agents

  const selected: DetectedAgent[] = []
  for (const part of trimmed.split(',')) {
    const n = parseInt(part.trim(), 10)
    if (!isNaN(n) && n >= 1 && n <= agents.length) {
      selected.push(agents[n - 1]!)
    }
  }
  return selected
}

async function promptAgentAssignment(
  rl: readline.Interface,
  agent: DetectedAgent,
): Promise<{ domain: string; role: string }> {
  console.log(`\n  ${agent.name}${agent.description ? ` — ${truncate(agent.description, 60)}` : ''}`)

  let domain = agent.vaultDomain ?? ''
  while (!isValidDomain(domain)) {
    domain = (await prompt(rl, `    Domain [${VALID_DOMAINS.join('/')}]: `)).trim()
    if (!isValidDomain(domain)) console.log(`    Invalid. Choose one of: ${VALID_DOMAINS.join(', ')}`)
  }

  let role = agent.vaultRole ?? ''
  while (!isValidRole(role)) {
    role = (await prompt(rl, `    Role [${VALID_ROLES.join('/')}]: `)).trim()
    if (!isValidRole(role)) console.log(`    Invalid. Choose one of: ${VALID_ROLES.join(', ')}`)
  }

  return { domain, role }
}

// ---------------------------------------------------------------------------
// Non-interactive agents-file loader
// ---------------------------------------------------------------------------

interface AgentsFileEntry {
  name: string
  domain: string
  role: string
}

async function loadAgentsFile(path: string): Promise<ResolvedAgent[]> {
  const content = await readFile(resolve(path), 'utf-8')
  const parsed = parse(content) as { agents?: AgentsFileEntry[] }
  if (!parsed?.agents || !Array.isArray(parsed.agents)) {
    throw new Error(`Invalid agents file at ${path}: expected { agents: [...] }`)
  }
  const result: ResolvedAgent[] = []
  for (const [i, entry] of parsed.agents.entries()) {
    if (!entry.name || !entry.domain || !entry.role) {
      throw new Error(`agents[${i}] must have name, domain, role`)
    }
    if (!isValidDomain(entry.domain)) {
      throw new Error(`agents[${i}] has invalid domain "${entry.domain}"`)
    }
    if (!isValidRole(entry.role)) {
      throw new Error(`agents[${i}] has invalid role "${entry.role}"`)
    }
    result.push({ name: entry.name, domain: entry.domain, role: entry.role, source: 'agentflow' })
  }
  return result
}

// ---------------------------------------------------------------------------
// ACL YAML generator
// ---------------------------------------------------------------------------

function generateAclYaml(agents: ResolvedAgent[]): string {
  const domains: Record<string, string[]> = {}
  const agentRoles: Record<string, string> = {}

  for (const agent of agents) {
    if (!domains[agent.domain]) domains[agent.domain] = []
    domains[agent.domain]!.push(agent.name)
    agentRoles[agent.name] = agent.role
  }

  // Stable alphabetical ordering keeps diffs clean when agents are added over time.
  for (const list of Object.values(domains)) list.sort()

  const config = {
    domains,
    access: [],
    agent_roles: agentRoles,
  }

  const header = [
    '# Generated by `agent-vault setup`.',
    '# Hand-edits are preserved on re-run as long as you keep the same shape.',
    '#',
    '# Roles come from built-in templates (worker/planner/tester/devops/shared-reader/auditor/custom)',
    '# or user-defined `roles:` sections. `access:` is left empty because roles provide all rules.',
    '# Add custom `roles:` or `overrides:` sections below as needed.',
    '',
  ].join('\n')

  return header + stringify(config, { lineWidth: 0 })
}

// ---------------------------------------------------------------------------
// Argument parsing
// ---------------------------------------------------------------------------

function parseArgs(argv: string[]): SetupOptions {
  const options: SetupOptions = {}
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--agents-file' && argv[i + 1]) {
      options.agentsFile = argv[i + 1]
      i++
    } else if (arg === '--no-agentflow') {
      options.noAgentflow = true
    } else if (arg === '--project-scope') {
      options.projectScope = true
    } else if (arg === '--scan' && argv[i + 1]) {
      options.extraScanPaths = [...(options.extraScanPaths ?? []), argv[i + 1]!]
      i++
    }
  }
  return options
}

// ---------------------------------------------------------------------------
// Main entry point
// ---------------------------------------------------------------------------

export async function runSetup(argv: string[] = []): Promise<void> {
  const options = parseArgs(argv)
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })

  console.log('')
  console.log('agent-vault setup wizard (v0.4.0)')
  console.log('=================================')
  console.log('Detects agent .md files, auto-registers agentflow agents by convention,')
  console.log('and prompts for user-source agents. Provisions Infisical identities and')
  console.log('generates vault-acl.yaml + vault-config.yaml + vault-state.json.')
  console.log('')

  try {
    // Env-var fallbacks for non-interactive runs (CI, automated testing, agent-driven flows).
    // When the var is set, skip the corresponding prompt entirely.
    const baseUrl = process.env.VAULT_SETUP_URL
      ? process.env.VAULT_SETUP_URL.trim()
      : await promptRequired(rl, 'Infisical URL (e.g. http://localhost:80): ')
    const adminToken = process.env.VAULT_SETUP_TOKEN
      ? process.env.VAULT_SETUP_TOKEN.trim()
      : await promptRequired(rl, 'Admin API token (user JWT or PAT): ')
    const organizationId = process.env.VAULT_SETUP_ORG
      ? process.env.VAULT_SETUP_ORG.trim()
      : await promptRequired(rl, 'Organization ID: ')

    const envsRaw = process.env.VAULT_SETUP_ENVS
      ? process.env.VAULT_SETUP_ENVS.trim()
      : await prompt(rl, 'Default environments for new projects [dev,qa,prod]: ')
    const envListInput = envsRaw.trim() || 'dev,qa,prod'
    const environments = envListInput.split(',').map((e) => e.trim()).filter(Boolean)
    if (environments.length === 0) {
      console.error('At least one environment is required.')
      rl.close()
      process.exit(1)
    }

    // Connectivity check
    console.log('')
    process.stdout.write('Checking Infisical connectivity... ')
    try {
      await checkConnectivity(baseUrl, adminToken)
      console.log('OK')
    } catch (err) {
      console.log('FAILED')
      console.error(`Cannot reach Infisical at ${baseUrl}: ${errMsg(err)}`)
      rl.close()
      process.exit(1)
    }

    // Resolve which agents to register.
    let agents: ResolvedAgent[]
    if (options.agentsFile) {
      console.log('')
      console.log(`Loading agents list from ${options.agentsFile}...`)
      agents = await loadAgentsFile(options.agentsFile)
      console.log(`  Loaded ${agents.length} agents (non-interactive mode).`)
      rl.close()
    } else {
      const defaults = defaultScanSources(process.cwd(), homedir())
      const sources: ScanOptions['sources'] = {
        agentflow: options.noAgentflow ? [] : defaults.agentflow,
        user: [...(defaults.user ?? []), ...(options.extraScanPaths ?? [])],
      }
      console.log('')
      console.log('Scanning for agents...')
      for (const dir of sources.agentflow ?? []) console.log(`  agentflow → ${dir}`)
      for (const dir of sources.user ?? []) console.log(`  user      → ${dir}`)
      const detected = await scanAgents({ sources })
      console.log(`  Found ${detected.length} unique agents.`)

      if (detected.length === 0) {
        rl.close()
        console.log('\nNothing to register. Exiting.')
        return
      }

      agents = await resolveAgentsInteractively(rl, detected, options.noAgentflow ?? false)
      rl.close()
    }

    if (agents.length === 0) {
      console.log('\nNo agents selected. Nothing to provision.')
      return
    }

    // Idempotency: list existing identities so we don't create duplicates.
    process.stdout.write('\nChecking for existing Infisical identities... ')
    const existing = await listUniversalAuthIdentities(baseUrl, adminToken)
    const existingNames = new Set(existing.map((i) => i.name))
    console.log(`found ${existing.length}`)

    // Provision admin identity if missing.
    const adminName = 'vault-admin'
    let adminIdentity: { identityId: string; clientId: string; clientSecret: string } | undefined
    const existingAdmin = existing.find((e) => e.name === adminName)
    if (existingAdmin) {
      console.log(`\n${adminName} already exists — run \`agent-vault rotate vault-admin\` if you need fresh credentials.`)
    } else {
      console.log('\nProvisioning admin identity (vault-admin)...')
      try {
        const id = await createIdentity(baseUrl, adminToken, adminName, organizationId, 'admin')
        const cid = await createUniversalAuth(baseUrl, adminToken, id)
        const csec = await createClientSecret(baseUrl, adminToken, id)
        adminIdentity = { identityId: id, clientId: cid, clientSecret: csec }
        console.log('  vault-admin ... OK')
      } catch (err) {
        console.log(`  vault-admin ... FAILED: ${errMsg(err)}`)
      }
    }

    // Provision per-agent identities (skip ones that already exist by name).
    console.log('\nProvisioning per-agent machine identities...')
    const provisioned: ProvisionedIdentity[] = []
    const skipped: string[] = []
    const failed: string[] = []

    for (const agent of agents) {
      const identityName = `vault-${agent.name}`
      process.stdout.write(`  ${identityName} (${agent.domain}/${agent.role}) ... `)
      if (existingNames.has(identityName)) {
        console.log('SKIPPED (already exists)')
        skipped.push(agent.name)
        continue
      }
      try {
        const id = await createIdentity(baseUrl, adminToken, identityName, organizationId)
        const cid = await createUniversalAuth(baseUrl, adminToken, id)
        const csec = await createClientSecret(baseUrl, adminToken, id)
        provisioned.push({
          name: agent.name,
          identityId: id,
          clientId: cid,
          clientSecret: csec,
          role: agent.role,
          domain: agent.domain,
        })
        console.log('OK')
      } catch (err) {
        console.log(`FAILED: ${errMsg(err)}`)
        failed.push(agent.name)
      }
    }

    // Write files to the user-scoped config dir by default (~/.config/agent-vault),
    // or the current dir if --project-scope. Create the target dir if missing.
    const targetDir = setupTargetDir(process.cwd(), options.projectScope ?? false)
    await mkdir(targetDir, { recursive: true })
    const configPath = join(targetDir, 'vault-config.yaml')
    const aclPath = join(targetDir, 'vault-acl.yaml')
    const statePath = join(targetDir, 'vault-state.json')

    // ACL includes ALL resolved agents (provisioned + already-existing), since
    // existing ones still need to be in domains/agent_roles for ACL to cover them.
    const aclYaml = generateAclYaml(agents)
    await writeFile(aclPath, aclYaml, 'utf-8')

    const agentIdentities: Record<string, { identityId: string; clientId: string; clientSecret: string }> = {}
    for (const p of provisioned) {
      agentIdentities[p.name] = { identityId: p.identityId, clientId: p.clientId, clientSecret: p.clientSecret }
    }
    // If vault-config.yaml already exists, merge with its existing identities.
    const mergedIdentities = await mergeExistingIdentities(configPath, agentIdentities)

    const vaultConfig: Record<string, unknown> = {
      adapter: {
        type: 'infisical',
        connection: { siteUrl: baseUrl, organizationId },
        environments,
        agentIdentities: mergedIdentities,
        ...(adminIdentity ? { adminIdentity } : {}),
      },
      defaultEnvironment: environments[0],
      aclPath: './vault-acl.yaml',
      statePath: './vault-state.json',
    }

    await writeFile(configPath, stringify(vaultConfig, { lineWidth: 0 }), 'utf-8')

    // Only create state file if absent — don't overwrite workspace mappings.
    try {
      await readFile(statePath, 'utf-8')
    } catch {
      await writeFile(statePath, JSON.stringify({ workspaces: {} }, null, 2), 'utf-8')
    }

    // Summary
    const scopeLabel = options.projectScope ? 'project-scoped' : 'user-scoped'
    console.log('')
    console.log(`Setup complete (${scopeLabel}).`)
    console.log(`  Config dir:         ${targetDir}`)
    console.log(`  Config:             ${configPath}`)
    console.log(`  ACL:                ${aclPath}`)
    console.log(`  State:              ${statePath}`)
    console.log(`  Environments:       ${environments.join(', ')}`)
    console.log(`  Default env:        ${environments[0]}`)
    console.log(`  Admin identity:     ${adminIdentity ? 'provisioned' : existingAdmin ? 'pre-existing' : 'FAILED'}`)
    console.log(`  Agents provisioned: ${provisioned.length}`)
    console.log(`  Agents skipped:     ${skipped.length} ${skipped.length > 0 ? `(${skipped.join(', ')})` : ''}`)
    if (failed.length > 0) {
      console.log(`  Agents failed:      ${failed.length} (${failed.join(', ')})`)
    }
    console.log('')
    if (!options.projectScope) {
      console.log('Next: in any project where you want vault access, add to .mcp.json:')
      console.log('')
      console.log('  {')
      console.log('    "mcpServers": {')
      console.log('      "agent-vault": { "command": "agent-vault" }')
      console.log('    }')
      console.log('  }')
      console.log('')
      console.log(`The MCP server auto-discovers ${configPath} — no env vars needed.`)
      console.log('Pass `agent: "<agent-name>"` on each tool call, OR set VAULT_DEFAULT_AGENT')
      console.log('in the server env for a single-identity session.')
    } else {
      console.log('Next: start the MCP and pass `agent: "<name>"` per call, or set VAULT_DEFAULT_AGENT.')
    }
  } catch (err) {
    rl.close()
    throw err
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function truncate(s: string, n: number): string {
  return s.length <= n ? s : s.slice(0, n - 1) + '…'
}

async function mergeExistingIdentities(
  configPath: string,
  fresh: Record<string, { identityId: string; clientId: string; clientSecret: string }>,
): Promise<Record<string, { identityId: string; clientId: string; clientSecret: string }>> {
  try {
    const existing = parse(await readFile(configPath, 'utf-8')) as {
      adapter?: { agentIdentities?: typeof fresh }
    }
    const merged = { ...(existing?.adapter?.agentIdentities ?? {}) }
    // Fresh entries overwrite any stale ones — credentials are fresher.
    for (const [name, creds] of Object.entries(fresh)) {
      merged[name] = creds
    }
    return merged
  } catch {
    return fresh
  }
}
