import { InfisicalSDK } from '@infisical/sdk'
import type { VaultAdapter, AuthToken } from '../ports/vault-adapter.port.js'
import type { Secret, SecretMetadata, AdapterConfig } from '../types.js'

// ---------------------------------------------------------------------------
// Token shapes
//
// 'agent'  — SDK-wrapped Universal Auth login. Used for secret CRUD.
// 'admin'  — raw access token from Universal Auth login. Used for workspace/env/
//            folder creation and identity membership grants — ops the SDK doesn't
//            expose and that per-agent identities typically can't perform.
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
// Adapter
// ---------------------------------------------------------------------------

export class InfisicalAdapter implements VaultAdapter {
  private siteUrl = 'https://app.infisical.com'
  private organizationId = ''
  private config!: AdapterConfig

  async initialize(config: AdapterConfig): Promise<void> {
    this.config = config
    this.siteUrl = config.connection.siteUrl ?? 'https://app.infisical.com'
    this.organizationId = config.connection.organizationId ?? ''
    if (!this.organizationId) {
      throw new Error('InfisicalAdapter requires `connection.organizationId` in vault-config.yaml')
    }
  }

  // -------------------------------------------------------------------------
  // healthCheck — admin auth smoke test (no workspace needed)
  // -------------------------------------------------------------------------

  async healthCheck(): Promise<boolean> {
    try {
      if (!this.config.adminIdentity) return false
      await this.authenticateAdmin()
      return true
    } catch {
      return false
    }
  }

  // -------------------------------------------------------------------------
  // authenticate — per-agent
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
  // authenticateAdmin — workspace-admin identity
  // -------------------------------------------------------------------------

  async authenticateAdmin(): Promise<AuthToken> {
    const admin = this.config.adminIdentity
    if (!admin) {
      throw new Error(
        'No adminIdentity configured in vault-config.yaml. ' +
          'Admin operations (project creation, workspace bootstrap) require it. ' +
          'Re-run `agent-vault setup` to provision one.',
      )
    }

    const accessToken = await this.universalAuthLogin(admin.clientId, admin.clientSecret)
    return { _kind: 'admin', _accessToken: accessToken } satisfies InfisicalAdminToken
  }

  private async universalAuthLogin(clientId: string, clientSecret: string): Promise<string> {
    const url = `${this.siteUrl.replace(/\/$/, '')}/api/v1/auth/universal-auth/login`
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId, clientSecret }),
    })
    if (!res.ok) {
      const text = await res.text().catch(() => '')
      throw new Error(`Universal Auth login failed: ${res.status} ${text}`)
    }
    const { accessToken } = (await res.json()) as { accessToken: string }
    return accessToken
  }

  // -------------------------------------------------------------------------
  // Secret CRUD — all take explicit workspaceId + env + folder + key
  // -------------------------------------------------------------------------

  async get(
    token: AuthToken,
    workspaceId: string,
    environment: string,
    folderPath: string,
    secretName: string,
  ): Promise<Secret | null> {
    const { _sdk: sdk } = assertAgentToken(token)
    try {
      const secret = await sdk.secrets().getSecret({
        projectId: workspaceId,
        environment,
        secretName,
        secretPath: folderPath,
        viewSecretValue: true,
      })

      if (secret.secretValue === undefined || secret.secretValue === null) return null

      const metadata: SecretMetadata | undefined = secret.secretComment
        ? { description: secret.secretComment }
        : undefined
      return { value: secret.secretValue, metadata }
    } catch {
      return null
    }
  }

  async set(
    token: AuthToken,
    workspaceId: string,
    environment: string,
    folderPath: string,
    secretName: string,
    value: string,
    metadata?: SecretMetadata,
  ): Promise<void> {
    const { _sdk: sdk } = assertAgentToken(token)
    const existing = await this.get(token, workspaceId, environment, folderPath, secretName)

    if (existing === null) {
      await sdk.secrets().createSecret(secretName, {
        projectId: workspaceId,
        environment,
        secretPath: folderPath,
        secretValue: value,
        secretComment: metadata?.description,
      })
    } else {
      await sdk.secrets().updateSecret(secretName, {
        projectId: workspaceId,
        environment,
        secretPath: folderPath,
        secretValue: value,
        secretComment: metadata?.description,
      })
    }
  }

  async delete(
    token: AuthToken,
    workspaceId: string,
    environment: string,
    folderPath: string,
    secretName: string,
  ): Promise<void> {
    const { _sdk: sdk } = assertAgentToken(token)
    await sdk.secrets().deleteSecret(secretName, {
      projectId: workspaceId,
      environment,
      secretPath: folderPath,
    })
  }

  async list(
    token: AuthToken,
    workspaceId: string,
    environment: string,
    folderPath: string,
  ): Promise<string[]> {
    const { _sdk: sdk } = assertAgentToken(token)
    try {
      const response = await sdk.secrets().listSecrets({
        projectId: workspaceId,
        environment,
        secretPath: folderPath,
      })
      return (response.secrets ?? []).map((s) => s.secretKey)
    } catch {
      return []
    }
  }

  async exists(
    token: AuthToken,
    workspaceId: string,
    environment: string,
    folderPath: string,
    secretName: string,
  ): Promise<boolean> {
    const result = await this.get(token, workspaceId, environment, folderPath, secretName)
    return result !== null
  }

  // -------------------------------------------------------------------------
  // createProject — workspace bootstrap
  //
  // 1. Create workspace (admin is auto-added by Infisical as its creator)
  // 2. Create each requested environment inside it
  // 3. Grant every configured agent identity membership as "member"
  // 4. Create standard domain folders in each env
  // -------------------------------------------------------------------------

  async createProject(token: AuthToken, name: string, environments: string[]): Promise<string> {
    const { _accessToken } = assertAdminToken(token)
    const domains = ['backend', 'frontend', 'mobile', 'devops', 'qa', 'shared']

    const workspaceId = await this.createWorkspace(_accessToken, name)

    // Infisical creates a default "dev" env; create others and drop the default if not wanted.
    // We just create all requested envs — if one already exists, the call is a no-op via conflict handling.
    for (const env of environments) {
      await this.createEnvironmentIgnoreConflict(_accessToken, workspaceId, env)
    }

    // Grant each agent identity membership (so per-agent SDK auth can read/write secrets).
    for (const [agentName, identity] of Object.entries(this.config.agentIdentities)) {
      if (!identity.identityId) continue
      await this.addIdentityToWorkspace(_accessToken, workspaceId, identity.identityId, agentName)
    }

    // Folder structure per env.
    for (const env of environments) {
      for (const domain of domains) {
        await this.createFolderIgnoreConflict(_accessToken, workspaceId, env, domain, '/')
      }
    }

    return workspaceId
  }

  // -------------------------------------------------------------------------
  // REST helpers (admin-only)
  // -------------------------------------------------------------------------

  private async adminFetch(
    accessToken: string,
    method: string,
    path: string,
    body?: unknown,
  ): Promise<Response> {
    const url = `${this.siteUrl.replace(/\/$/, '')}${path}`
    return fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
  }

  private async createWorkspace(accessToken: string, name: string): Promise<string> {
    const res = await this.adminFetch(accessToken, 'POST', '/api/v2/workspace', {
      projectName: name,
      organizationId: this.organizationId,
    })
    if (!res.ok) {
      const text = await res.text().catch(() => '')
      throw new Error(`Workspace creation failed: ${res.status} ${text}`)
    }
    const body = (await res.json()) as { project?: { id?: string }; workspace?: { id?: string } }
    const workspaceId = body.project?.id ?? body.workspace?.id
    if (!workspaceId) {
      throw new Error(`Workspace creation returned no id: ${JSON.stringify(body)}`)
    }
    return workspaceId
  }

  private async createEnvironmentIgnoreConflict(
    accessToken: string,
    workspaceId: string,
    slug: string,
  ): Promise<void> {
    const res = await this.adminFetch(
      accessToken,
      'POST',
      `/api/v1/workspace/${workspaceId}/environments`,
      { name: slug, slug },
    )
    if (!res.ok) {
      const text = await res.text().catch(() => '')
      // 400/409 — env already exists (e.g. "dev" created by default). Idempotent path.
      if (res.status === 400 || res.status === 409) return
      throw new Error(`Env creation failed (${workspaceId}/${slug}): ${res.status} ${text}`)
    }
  }

  private async addIdentityToWorkspace(
    accessToken: string,
    workspaceId: string,
    identityId: string,
    agentName: string,
  ): Promise<void> {
    const res = await this.adminFetch(
      accessToken,
      'POST',
      `/api/v2/workspace/${workspaceId}/identity-memberships/${identityId}`,
      { role: 'member' },
    )
    if (!res.ok) {
      const text = await res.text().catch(() => '')
      // 400/409 — identity already a member. Idempotent.
      if (res.status === 400 || res.status === 409) return
      throw new Error(`Identity membership failed (${agentName} → ${workspaceId}): ${res.status} ${text}`)
    }
  }

  private async createFolderIgnoreConflict(
    accessToken: string,
    workspaceId: string,
    environment: string,
    name: string,
    path: string,
  ): Promise<void> {
    const res = await this.adminFetch(accessToken, 'POST', '/api/v1/folders', {
      workspaceId,
      environment,
      name,
      path,
    })
    if (!res.ok) {
      const text = await res.text().catch(() => '')
      if (res.status === 400 || res.status === 409) return
      throw new Error(`Folder creation failed (${environment}${path}/${name}): ${res.status} ${text}`)
    }
  }
}
