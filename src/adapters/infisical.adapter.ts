import { InfisicalSDK } from '@infisical/sdk'
import type { VaultAdapter, AuthToken } from '../ports/vault-adapter.port.js'
import type { Secret, SecretMetadata, AdapterConfig } from '../types.js'

// ---------------------------------------------------------------------------
// Token shapes
//
// Two distinct token kinds:
//   - 'agent' — per-agent Universal Auth login wrapped in an SDK instance. Used
//     for secret CRUD (get/set/delete/list/exists). Scoped by Infisical to
//     whatever the per-agent machine identity is allowed to read.
//   - 'admin' — workspace-admin Universal Auth login surfaced as a raw access
//     token. Used for folder creation (project bootstrap), which the SDK does
//     not expose and which per-agent identities typically lack permission for.
// ---------------------------------------------------------------------------

interface InfisicalAgentToken extends AuthToken {
  _kind: 'agent'
  _sdk: InfisicalSDK
}

interface InfisicalAdminToken extends AuthToken {
  _kind: 'admin'
  _accessToken: string
}

function assertAgentToken(token: AuthToken): InfisicalAgentToken {
  if ((token as InfisicalAgentToken)._kind !== 'agent') {
    throw new Error('Expected agent token for secret operation, got admin token')
  }
  return token as InfisicalAgentToken
}

function assertAdminToken(token: AuthToken): InfisicalAdminToken {
  if ((token as InfisicalAdminToken)._kind !== 'admin') {
    throw new Error('Expected admin token for workspace operation, got agent token')
  }
  return token as InfisicalAdminToken
}

// ---------------------------------------------------------------------------
// Path parsing
//
// agent-vault namespace → (env, folderPath, secretName) for Infisical.
// Two shapes:
//   - global/...           — no env dimension; uses default env + full folder
//   - {project}/{env}/...  — env is second segment; folder omits env
// ---------------------------------------------------------------------------

export interface ParsedPath {
  env: string | null
  secretPath: string
  secretName: string
}

export interface ParsedNamespace {
  env: string | null
  folderPath: string
}

// ---------------------------------------------------------------------------
// Adapter
// ---------------------------------------------------------------------------

export class InfisicalAdapter implements VaultAdapter {
  private siteUrl = 'https://app.infisical.com'
  private projectId = ''
  private defaultEnvironment = 'dev'
  private config!: AdapterConfig

  // -------------------------------------------------------------------------
  // initialize
  // -------------------------------------------------------------------------

  async initialize(config: AdapterConfig): Promise<void> {
    this.config = config
    this.siteUrl = config.connection.siteUrl ?? 'https://app.infisical.com'
    this.projectId = config.connection.projectId ?? ''
    this.defaultEnvironment = config.connection.environment ?? 'dev'
  }

  // -------------------------------------------------------------------------
  // healthCheck
  // -------------------------------------------------------------------------

  async healthCheck(): Promise<boolean> {
    try {
      const agentIds = Object.keys(this.config.agentIdentities)
      if (agentIds.length === 0) return false

      const token = await this.authenticate(agentIds[0]!)
      const sdk = assertAgentToken(token)._sdk

      await sdk.secrets().listSecrets({
        projectId: this.projectId,
        environment: this.defaultEnvironment,
        secretPath: '/',
      })

      return true
    } catch {
      return false
    }
  }

  // -------------------------------------------------------------------------
  // authenticate (per-agent)
  // -------------------------------------------------------------------------

  async authenticate(agentId: string): Promise<AuthToken> {
    const identity = this.config.agentIdentities[agentId]
    if (!identity) {
      throw new Error(`No identity configured for agent "${agentId}"`)
    }

    const sdk = new InfisicalSDK({ siteUrl: this.siteUrl })
    await sdk.auth().universalAuth.login({
      clientId: identity.clientId,
      clientSecret: identity.clientSecret,
    })

    return { _kind: 'agent', _sdk: sdk } satisfies InfisicalAgentToken
  }

  // -------------------------------------------------------------------------
  // authenticateAdmin (workspace-admin, for folder ops)
  // -------------------------------------------------------------------------

  async authenticateAdmin(): Promise<AuthToken> {
    const admin = this.config.adminIdentity
    if (!admin) {
      throw new Error(
        'No adminIdentity configured in vault-config.yaml. ' +
          'Project creation requires a workspace-admin machine identity. ' +
          'Re-run `agent-vault setup` to provision one.',
      )
    }

    const url = `${this.siteUrl.replace(/\/$/, '')}/api/v1/auth/universal-auth/login`
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId: admin.clientId, clientSecret: admin.clientSecret }),
    })
    if (!res.ok) {
      const text = await res.text().catch(() => '')
      throw new Error(`Admin Universal Auth login failed: ${res.status} ${text}`)
    }
    const { accessToken } = (await res.json()) as { accessToken: string }

    return { _kind: 'admin', _accessToken: accessToken } satisfies InfisicalAdminToken
  }

  // -------------------------------------------------------------------------
  // get
  // -------------------------------------------------------------------------

  async get(token: AuthToken, path: string): Promise<Secret | null> {
    const { _sdk: sdk } = assertAgentToken(token)
    const { env, secretPath, secretName } = this.parsePath(path)

    try {
      const secret = await sdk.secrets().getSecret({
        projectId: this.projectId,
        environment: env ?? this.defaultEnvironment,
        secretName,
        secretPath,
        viewSecretValue: true,
      })

      if (secret.secretValue === undefined || secret.secretValue === null) {
        return null
      }

      const metadata: SecretMetadata | undefined = secret.secretComment
        ? { description: secret.secretComment }
        : undefined

      return { value: secret.secretValue, metadata }
    } catch {
      return null
    }
  }

  // -------------------------------------------------------------------------
  // set
  // -------------------------------------------------------------------------

  async set(token: AuthToken, path: string, value: string, metadata?: SecretMetadata): Promise<void> {
    const { _sdk: sdk } = assertAgentToken(token)
    const { env, secretPath, secretName } = this.parsePath(path)
    const environment = env ?? this.defaultEnvironment

    const existing = await this.get(token, path)

    if (existing === null) {
      await sdk.secrets().createSecret(secretName, {
        projectId: this.projectId,
        environment,
        secretPath,
        secretValue: value,
        secretComment: metadata?.description,
      })
    } else {
      await sdk.secrets().updateSecret(secretName, {
        projectId: this.projectId,
        environment,
        secretPath,
        secretValue: value,
        secretComment: metadata?.description,
      })
    }
  }

  // -------------------------------------------------------------------------
  // delete
  // -------------------------------------------------------------------------

  async delete(token: AuthToken, path: string): Promise<void> {
    const { _sdk: sdk } = assertAgentToken(token)
    const { env, secretPath, secretName } = this.parsePath(path)

    await sdk.secrets().deleteSecret(secretName, {
      projectId: this.projectId,
      environment: env ?? this.defaultEnvironment,
      secretPath,
    })
  }

  // -------------------------------------------------------------------------
  // list
  // -------------------------------------------------------------------------

  async list(token: AuthToken, namespace: string): Promise<string[]> {
    const { _sdk: sdk } = assertAgentToken(token)
    const { env, folderPath } = this.parseNamespace(namespace)

    try {
      const response = await sdk.secrets().listSecrets({
        projectId: this.projectId,
        environment: env ?? this.defaultEnvironment,
        secretPath: folderPath,
      })

      return (response.secrets ?? []).map((s) => s.secretKey)
    } catch {
      return []
    }
  }

  // -------------------------------------------------------------------------
  // exists
  // -------------------------------------------------------------------------

  async exists(token: AuthToken, path: string): Promise<boolean> {
    const result = await this.get(token, path)
    return result !== null
  }

  // -------------------------------------------------------------------------
  // createProject — creates /{projectName}/{domain} folders across all envs.
  //
  // Assumes `environments` matches actual Infisical env slugs in the workspace.
  // Infisical envs are workspace-level and must exist beforehand; this method
  // creates folders within each env, not the envs themselves.
  // -------------------------------------------------------------------------

  async createProject(token: AuthToken, projectName: string, environments: string[]): Promise<void> {
    const { _accessToken } = assertAdminToken(token)

    const domains = ['backend', 'frontend', 'mobile', 'devops', 'qa', 'shared']

    for (const env of environments) {
      // Create the project root folder first (/projectName). Non-fatal if it
      // already exists — Infisical returns 400-class for duplicates.
      await this.createFolderIgnoreConflict(_accessToken, env, projectName, '/')

      // Then create each domain folder under the project.
      for (const domain of domains) {
        await this.createFolderIgnoreConflict(_accessToken, env, domain, `/${projectName}`)
      }
    }
  }

  private async createFolderIgnoreConflict(
    accessToken: string,
    environment: string,
    name: string,
    path: string,
  ): Promise<void> {
    const url = `${this.siteUrl.replace(/\/$/, '')}/api/v1/folders`
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        workspaceId: this.projectId,
        environment,
        name,
        path,
      }),
    })

    if (!res.ok) {
      const text = await res.text().catch(() => '')
      // Conflict (folder exists) is acceptable — project creation is idempotent.
      if (res.status === 400 || res.status === 409) return
      throw new Error(`Folder creation failed (${environment}${path}/${name}): ${res.status} ${text}`)
    }
  }

  // -------------------------------------------------------------------------
  // Path parsing (public for testing)
  // -------------------------------------------------------------------------

  parsePath(path: string): ParsedPath {
    const parts = path.split('/').filter(Boolean)
    if (parts.length === 0) {
      return { env: null, secretPath: '/', secretName: '' }
    }

    const secretName = parts[parts.length - 1]!
    const folderParts = parts.slice(0, -1)

    // global/... — no env dimension, keep full folder path.
    if (folderParts[0] === 'global') {
      const secretPath = folderParts.length > 0 ? '/' + folderParts.join('/') : '/'
      return { env: null, secretPath, secretName }
    }

    // {project}/{env}/... — extract env, drop it from folder path.
    if (folderParts.length >= 2) {
      const project = folderParts[0]!
      const env = folderParts[1]!
      const rest = folderParts.slice(2)
      const secretPath = rest.length > 0 ? `/${project}/${rest.join('/')}` : `/${project}`
      return { env, secretPath, secretName }
    }

    // Single-segment folder — fall back to no env, use folder as-is.
    const secretPath = folderParts.length > 0 ? '/' + folderParts.join('/') : '/'
    return { env: null, secretPath, secretName }
  }

  parseNamespace(namespace: string): ParsedNamespace {
    const parts = namespace.split('/').filter(Boolean)
    if (parts.length === 0) {
      return { env: null, folderPath: '/' }
    }

    if (parts[0] === 'global') {
      return { env: null, folderPath: '/' + parts.join('/') }
    }

    if (parts.length >= 2) {
      const project = parts[0]!
      const env = parts[1]!
      const rest = parts.slice(2)
      const folderPath = rest.length > 0 ? `/${project}/${rest.join('/')}` : `/${project}`
      return { env, folderPath }
    }

    return { env: null, folderPath: '/' + parts.join('/') }
  }
}
