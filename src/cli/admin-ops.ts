/**
 * Shared admin-operation helpers used by add-agent / remove-agent / sync.
 *
 * All helpers assume you're authenticated via the stored `adminIdentity` in
 * vault-config.yaml (Universal Auth → access token). No user JWT needed after
 * initial setup.
 */

import { readFile, writeFile } from 'node:fs/promises'
import { resolve, dirname } from 'node:path'
import { parse, stringify } from 'yaml'
import type { VaultConfig, AgentIdentity, VaultState, AclConfig } from '../types.js'
import { parseAclConfig } from '../acl/acl-config.js'
import { resolveConfigPath } from '../paths.js'

// ---------------------------------------------------------------------------
// File I/O
// ---------------------------------------------------------------------------

export interface LoadedContext {
  config: VaultConfig
  configPath: string
  aclPath: string
  acl: AclConfig
  /** Raw parsed YAML of vault-acl.yaml, preserved for write-back. */
  aclRaw: Record<string, unknown>
  statePath: string
  state: VaultState
}

export async function loadContext(configPath?: string): Promise<LoadedContext> {
  // Explicit argument wins (used by tests and advanced callers); otherwise defer
  // to the shared resolver which checks VAULT_CONFIG_PATH → ./vault-config.yaml
  // → ~/.config/agent-vault/vault-config.yaml.
  const path = configPath ? resolve(configPath) : await resolveConfigPath()
  const configContent = await readFile(path, 'utf-8')
  const config = parse(configContent) as VaultConfig
  const configDir = dirname(path)

  const aclPath = config.aclPath ? resolve(configDir, config.aclPath) : resolve(configDir, 'vault-acl.yaml')
  const aclContent = await readFile(aclPath, 'utf-8')
  const aclRaw = parse(aclContent) as Record<string, unknown>
  const acl = parseAclConfig(aclContent)

  const statePath = config.statePath ? resolve(configDir, config.statePath) : resolve(configDir, 'vault-state.json')
  let state: VaultState
  try {
    state = JSON.parse(await readFile(statePath, 'utf-8')) as VaultState
  } catch {
    state = { workspaces: {} }
  }

  return { config, configPath: path, aclPath, acl, aclRaw, statePath, state }
}

export async function saveConfig(ctx: LoadedContext): Promise<void> {
  await writeFile(ctx.configPath, stringify(ctx.config, { lineWidth: 0 }), 'utf-8')
}

export async function saveAcl(ctx: LoadedContext): Promise<void> {
  // Preserve the existing file's header comments when possible — but since `yaml`
  // doesn't round-trip comments easily, we just rewrite the structural fields.
  await writeFile(ctx.aclPath, stringify(ctx.aclRaw, { lineWidth: 0 }), 'utf-8')
}

// ---------------------------------------------------------------------------
// Admin API client (Universal Auth login + REST endpoints)
// ---------------------------------------------------------------------------

export async function getAdminAccessToken(config: VaultConfig): Promise<string> {
  const admin = config.adapter.adminIdentity
  if (!admin?.clientId || !admin?.clientSecret) {
    throw new Error(
      'No adminIdentity in vault-config.yaml. Re-run `agent-vault setup` to provision one.',
    )
  }
  const baseUrl = config.adapter.connection.siteUrl
  if (!baseUrl) throw new Error('connection.siteUrl is missing from vault-config.yaml')

  const res = await fetch(`${baseUrl.replace(/\/$/, '')}/api/v1/auth/universal-auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ clientId: admin.clientId, clientSecret: admin.clientSecret }),
  })
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(`Admin login failed: ${res.status} ${text}`)
  }
  return (await res.json() as { accessToken: string }).accessToken
}

interface AdminFetchOptions {
  baseUrl: string
  token: string
  method?: string
  path: string
  body?: unknown
  allowStatus?: number[]
}

export async function adminFetch<T = unknown>(opts: AdminFetchOptions): Promise<T | null> {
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
    if (opts.allowStatus?.includes(res.status)) return null
    const text = await res.text().catch(() => '')
    throw new Error(`Admin ${opts.method ?? 'GET'} ${opts.path} → ${res.status}: ${text}`)
  }
  // DELETE often returns empty body.
  const text = await res.text()
  if (!text) return null
  return JSON.parse(text) as T
}

// ---------------------------------------------------------------------------
// Identity + membership operations
// ---------------------------------------------------------------------------

export async function createAgentIdentity(
  baseUrl: string,
  token: string,
  identityName: string,
  organizationId: string,
): Promise<AgentIdentity> {
  const created = await adminFetch<{ identity: { id: string } }>({
    baseUrl,
    token,
    method: 'POST',
    path: '/api/v1/identities',
    body: { name: identityName, organizationId, role: 'member' },
  })
  if (!created) throw new Error(`Identity creation returned no body for ${identityName}`)

  const auth = await adminFetch<{ identityUniversalAuth: { clientId: string } }>({
    baseUrl,
    token,
    method: 'POST',
    path: `/api/v1/auth/universal-auth/identities/${created.identity.id}`,
    body: {},
  })
  if (!auth) throw new Error(`Universal Auth enable returned no body for ${identityName}`)

  const secret = await adminFetch<{ clientSecret: string }>({
    baseUrl,
    token,
    method: 'POST',
    path: `/api/v1/auth/universal-auth/identities/${created.identity.id}/client-secrets`,
    body: {},
  })
  if (!secret) throw new Error(`Client secret creation returned no body for ${identityName}`)

  return {
    identityId: created.identity.id,
    clientId: auth.identityUniversalAuth.clientId,
    clientSecret: secret.clientSecret,
  }
}

export async function deleteIdentity(baseUrl: string, token: string, identityId: string): Promise<void> {
  await adminFetch({
    baseUrl,
    token,
    method: 'DELETE',
    path: `/api/v1/identities/${identityId}`,
    allowStatus: [404],
  })
}

export async function addIdentityToWorkspace(
  baseUrl: string,
  token: string,
  workspaceId: string,
  identityId: string,
): Promise<void> {
  // 400/409 means already a member — idempotent.
  await adminFetch({
    baseUrl,
    token,
    method: 'POST',
    path: `/api/v2/workspace/${workspaceId}/identity-memberships/${identityId}`,
    body: { role: 'member' },
    allowStatus: [400, 409],
  })
}

export async function removeIdentityFromWorkspace(
  baseUrl: string,
  token: string,
  workspaceId: string,
  identityId: string,
): Promise<void> {
  await adminFetch({
    baseUrl,
    token,
    method: 'DELETE',
    path: `/api/v2/workspace/${workspaceId}/identity-memberships/${identityId}`,
    allowStatus: [404, 400],
  })
}

// ---------------------------------------------------------------------------
// ACL manipulation (operates on ctx.aclRaw so user-added sections survive)
// ---------------------------------------------------------------------------

export function addAgentToAcl(
  ctx: LoadedContext,
  agentName: string,
  domain: string,
  role: string,
): void {
  const raw = ctx.aclRaw as {
    domains?: Record<string, string[]>
    agent_roles?: Record<string, string>
  }
  raw.domains = raw.domains ?? {}
  raw.domains[domain] = raw.domains[domain] ?? []
  if (!raw.domains[domain]!.includes(agentName)) {
    raw.domains[domain]!.push(agentName)
    raw.domains[domain]!.sort()
  }
  raw.agent_roles = raw.agent_roles ?? {}
  raw.agent_roles[agentName] = role
}

export function removeAgentFromAcl(ctx: LoadedContext, agentName: string): void {
  const raw = ctx.aclRaw as {
    domains?: Record<string, string[]>
    agent_roles?: Record<string, string>
  }
  if (raw.domains) {
    for (const [domain, agents] of Object.entries(raw.domains)) {
      raw.domains[domain] = agents.filter((a) => a !== agentName)
    }
  }
  if (raw.agent_roles) {
    delete raw.agent_roles[agentName]
  }
}
