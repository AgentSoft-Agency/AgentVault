import { InfisicalSDK } from '@infisical/sdk'
import type { VaultAdapter, AuthToken } from '../ports/vault-adapter.port.js'
import type { Secret, SecretMetadata, AdapterConfig } from '../types.js'

// ---------------------------------------------------------------------------
// Internal token shape — wraps the authenticated SDK instance
// ---------------------------------------------------------------------------

interface InfisicalToken extends AuthToken {
  _sdk: InfisicalSDK
}

function assertInfisicalToken(token: AuthToken): InfisicalToken {
  if (!('_sdk' in token)) {
    throw new Error('Invalid token: expected InfisicalToken with _sdk property')
  }
  return token as InfisicalToken
}

// ---------------------------------------------------------------------------
// Path parsing
// ---------------------------------------------------------------------------

export interface ParsedPath {
  secretName: string
  secretPath: string
}

// ---------------------------------------------------------------------------
// Adapter
// ---------------------------------------------------------------------------

export class InfisicalAdapter implements VaultAdapter {
  private siteUrl = 'https://app.infisical.com'
  private projectId = ''
  private environment = 'dev'
  private config!: AdapterConfig

  // -------------------------------------------------------------------------
  // VaultAdapter — initialize
  // -------------------------------------------------------------------------

  async initialize(config: AdapterConfig): Promise<void> {
    this.config = config
    this.siteUrl = config.connection.siteUrl ?? 'https://app.infisical.com'
    this.projectId = config.connection.projectId ?? ''
    this.environment = config.connection.environment ?? 'dev'
  }

  // -------------------------------------------------------------------------
  // VaultAdapter — healthCheck
  // -------------------------------------------------------------------------

  async healthCheck(): Promise<boolean> {
    try {
      // Use the first configured identity for the health check
      const agentIds = Object.keys(this.config.agentIdentities)
      if (agentIds.length === 0) return false

      const token = await this.authenticate(agentIds[0]!)
      const sdk = assertInfisicalToken(token)._sdk

      await sdk.secrets().listSecrets({
        projectId: this.projectId,
        environment: this.environment,
        secretPath: '/',
      })

      return true
    } catch {
      return false
    }
  }

  // -------------------------------------------------------------------------
  // VaultAdapter — authenticate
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

    return { _sdk: sdk } satisfies InfisicalToken
  }

  // -------------------------------------------------------------------------
  // VaultAdapter — get
  // -------------------------------------------------------------------------

  async get(token: AuthToken, path: string): Promise<Secret | null> {
    const { _sdk: sdk } = assertInfisicalToken(token)
    const { secretName, secretPath } = this.parsePath(path)

    try {
      const secret = await sdk.secrets().getSecret({
        projectId: this.projectId,
        environment: this.environment,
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
  // VaultAdapter — set
  // -------------------------------------------------------------------------

  async set(token: AuthToken, path: string, value: string, metadata?: SecretMetadata): Promise<void> {
    const { _sdk: sdk } = assertInfisicalToken(token)
    const { secretName, secretPath } = this.parsePath(path)

    const existing = await this.get(token, path)

    if (existing === null) {
      // Create
      await sdk.secrets().createSecret(secretName, {
        projectId: this.projectId,
        environment: this.environment,
        secretPath,
        secretValue: value,
        secretComment: metadata?.description,
      })
    } else {
      // Update
      await sdk.secrets().updateSecret(secretName, {
        projectId: this.projectId,
        environment: this.environment,
        secretPath,
        secretValue: value,
        secretComment: metadata?.description,
      })
    }
  }

  // -------------------------------------------------------------------------
  // VaultAdapter — delete
  // -------------------------------------------------------------------------

  async delete(token: AuthToken, path: string): Promise<void> {
    const { _sdk: sdk } = assertInfisicalToken(token)
    const { secretName, secretPath } = this.parsePath(path)

    await sdk.secrets().deleteSecret(secretName, {
      projectId: this.projectId,
      environment: this.environment,
      secretPath,
    })
  }

  // -------------------------------------------------------------------------
  // VaultAdapter — list
  // -------------------------------------------------------------------------

  async list(token: AuthToken, namespace: string): Promise<string[]> {
    const { _sdk: sdk } = assertInfisicalToken(token)
    const secretPath = '/' + namespace.replace(/^\//, '')

    try {
      const response = await sdk.secrets().listSecrets({
        projectId: this.projectId,
        environment: this.environment,
        secretPath,
      })

      return (response.secrets ?? []).map((s) => s.secretKey)
    } catch {
      return []
    }
  }

  // -------------------------------------------------------------------------
  // VaultAdapter — exists
  // -------------------------------------------------------------------------

  async exists(token: AuthToken, path: string): Promise<boolean> {
    const result = await this.get(token, path)
    return result !== null
  }

  // -------------------------------------------------------------------------
  // parsePath (public for testing)
  // -------------------------------------------------------------------------

  parsePath(path: string): ParsedPath {
    const parts = path.split('/')
    const secretName = parts[parts.length - 1]!
    const folderParts = parts.slice(0, -1)
    const secretPath = folderParts.length > 0 ? '/' + folderParts.join('/') : '/'
    return { secretName, secretPath }
  }
}
