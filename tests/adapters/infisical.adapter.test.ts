import { describe, it, expect, beforeEach, vi } from 'vitest'
import type { AdapterConfig } from '../../src/types.js'

// ---------------------------------------------------------------------------
// Mock @infisical/sdk before importing the adapter
// ---------------------------------------------------------------------------

const mockLogin = vi.fn()
const mockGetSecret = vi.fn()
const mockCreateSecret = vi.fn()
const mockUpdateSecret = vi.fn()
const mockDeleteSecret = vi.fn()
const mockListSecrets = vi.fn()

const mockSecretsClient = {
  getSecret: mockGetSecret,
  createSecret: mockCreateSecret,
  updateSecret: mockUpdateSecret,
  deleteSecret: mockDeleteSecret,
  listSecrets: mockListSecrets,
}

const mockAuthClient = {
  universalAuth: {
    login: mockLogin,
  },
}

// Use a proper constructor function so `new InfisicalSDK(...)` works
function MockInfisicalSDK(this: Record<string, unknown>, _options?: unknown) {
  this.auth = () => mockAuthClient
  this.secrets = () => mockSecretsClient
}

vi.mock('@infisical/sdk', () => ({
  InfisicalSDK: MockInfisicalSDK,
}))

// Import adapter AFTER mocking
const { InfisicalAdapter } = await import('../../src/adapters/infisical.adapter.js')

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeConfig(overrides: Partial<AdapterConfig> = {}): AdapterConfig {
  return {
    type: 'infisical',
    connection: {
      siteUrl: 'https://app.infisical.com',
      projectId: 'proj-abc',
      environment: 'production',
      ...overrides.connection,
    },
    agentIdentities: {
      'my-agent': { clientId: 'cid-123', clientSecret: 'csec-456' },
      ...overrides.agentIdentities,
    },
    ...overrides,
  }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('InfisicalAdapter', () => {
  let adapter: InstanceType<typeof InfisicalAdapter>

  beforeEach(async () => {
    vi.clearAllMocks()

    // Default: login resolves successfully
    mockLogin.mockResolvedValue(undefined)

    adapter = new InfisicalAdapter()
    await adapter.initialize(makeConfig())
  })

  // -------------------------------------------------------------------------
  // parsePath
  // -------------------------------------------------------------------------

  describe('parsePath', () => {
    it('splits a deep path into secretName + secretPath', () => {
      const result = adapter.parsePath('my-app/backend/KEY_NAME')
      expect(result).toEqual({ secretName: 'KEY_NAME', secretPath: '/my-app/backend' })
    })

    it('handles a single-segment path (root secret)', () => {
      const result = adapter.parsePath('TOP_LEVEL_KEY')
      expect(result).toEqual({ secretName: 'TOP_LEVEL_KEY', secretPath: '/' })
    })

    it('handles two-segment path', () => {
      const result = adapter.parsePath('my-app/DB_URL')
      expect(result).toEqual({ secretName: 'DB_URL', secretPath: '/my-app' })
    })
  })

  // -------------------------------------------------------------------------
  // authenticate
  // -------------------------------------------------------------------------

  describe('authenticate', () => {
    it('creates an InfisicalSDK instance and calls Universal Auth login', async () => {
      const token = await adapter.authenticate('my-agent')

      expect(mockLogin).toHaveBeenCalledWith({ clientId: 'cid-123', clientSecret: 'csec-456' })
      // Token must carry the SDK instance
      expect(token).toHaveProperty('_sdk')
      // The SDK instance should expose auth and secrets (from our mock constructor)
      const sdk = (token as { _sdk: { auth: () => unknown; secrets: () => unknown } })._sdk
      expect(typeof sdk.auth).toBe('function')
      expect(typeof sdk.secrets).toBe('function')
    })

    it('throws for an unknown agent', async () => {
      await expect(adapter.authenticate('unknown-agent')).rejects.toThrow(
        /No identity configured for agent/,
      )
    })
  })

  // -------------------------------------------------------------------------
  // get
  // -------------------------------------------------------------------------

  describe('get', () => {
    let token: Awaited<ReturnType<typeof adapter.authenticate>>

    beforeEach(async () => {
      token = await adapter.authenticate('my-agent')
    })

    it('returns a Secret when the SDK returns a value', async () => {
      mockGetSecret.mockResolvedValue({
        secretKey: 'API_KEY',
        secretValue: 'super-secret',
        secretComment: 'a comment',
        createdAt: '2024-01-01',
      })

      const result = await adapter.get(token, 'my-app/backend/API_KEY')

      expect(mockGetSecret).toHaveBeenCalledWith({
        projectId: 'proj-abc',
        environment: 'production',
        secretName: 'API_KEY',
        secretPath: '/my-app/backend',
        viewSecretValue: true,
      })
      expect(result).toEqual({
        value: 'super-secret',
        metadata: { description: 'a comment' },
      })
    })

    it('returns null when the secret is not found (SDK throws)', async () => {
      mockGetSecret.mockRejectedValue(new Error('Secret not found'))

      const result = await adapter.get(token, 'my-app/backend/MISSING_KEY')

      expect(result).toBeNull()
    })

    it('returns null when secretValue is undefined', async () => {
      mockGetSecret.mockResolvedValue({ secretKey: 'KEY', secretValue: undefined })

      const result = await adapter.get(token, 'my-app/backend/KEY')

      expect(result).toBeNull()
    })
  })

  // -------------------------------------------------------------------------
  // set
  // -------------------------------------------------------------------------

  describe('set', () => {
    let token: Awaited<ReturnType<typeof adapter.authenticate>>

    beforeEach(async () => {
      token = await adapter.authenticate('my-agent')
    })

    it('creates a new secret when one does not exist', async () => {
      // get returns null → create
      mockGetSecret.mockRejectedValue(new Error('not found'))
      mockCreateSecret.mockResolvedValue({})

      await adapter.set(token, 'my-app/backend/NEW_KEY', 'new-value', {
        description: 'fresh secret',
      })

      expect(mockCreateSecret).toHaveBeenCalledWith('NEW_KEY', {
        projectId: 'proj-abc',
        environment: 'production',
        secretPath: '/my-app/backend',
        secretValue: 'new-value',
        secretComment: 'fresh secret',
      })
      expect(mockUpdateSecret).not.toHaveBeenCalled()
    })

    it('updates an existing secret when one already exists', async () => {
      // get returns a value → update
      mockGetSecret.mockResolvedValue({ secretKey: 'EXISTING_KEY', secretValue: 'old-value' })
      mockUpdateSecret.mockResolvedValue({})

      await adapter.set(token, 'my-app/backend/EXISTING_KEY', 'updated-value')

      expect(mockUpdateSecret).toHaveBeenCalledWith('EXISTING_KEY', {
        projectId: 'proj-abc',
        environment: 'production',
        secretPath: '/my-app/backend',
        secretValue: 'updated-value',
        secretComment: undefined,
      })
      expect(mockCreateSecret).not.toHaveBeenCalled()
    })
  })

  // -------------------------------------------------------------------------
  // delete
  // -------------------------------------------------------------------------

  describe('delete', () => {
    it('calls SDK deleteSecret with correct params', async () => {
      const token = await adapter.authenticate('my-agent')
      mockDeleteSecret.mockResolvedValue({})

      await adapter.delete(token, 'my-app/backend/OLD_KEY')

      expect(mockDeleteSecret).toHaveBeenCalledWith('OLD_KEY', {
        projectId: 'proj-abc',
        environment: 'production',
        secretPath: '/my-app/backend',
      })
    })
  })

  // -------------------------------------------------------------------------
  // list
  // -------------------------------------------------------------------------

  describe('list', () => {
    it('returns array of secret key names', async () => {
      const token = await adapter.authenticate('my-agent')
      mockListSecrets.mockResolvedValue({
        secrets: [
          { secretKey: 'KEY_A', secretValue: 'val-a' },
          { secretKey: 'KEY_B', secretValue: 'val-b' },
        ],
      })

      const result = await adapter.list(token, 'my-app/backend')

      expect(mockListSecrets).toHaveBeenCalledWith({
        projectId: 'proj-abc',
        environment: 'production',
        secretPath: '/my-app/backend',
      })
      expect(result).toEqual(['KEY_A', 'KEY_B'])
    })

    it('returns an empty array when no secrets exist', async () => {
      const token = await adapter.authenticate('my-agent')
      mockListSecrets.mockResolvedValue({ secrets: [] })

      const result = await adapter.list(token, 'my-app/backend')

      expect(result).toEqual([])
    })

    it('returns an empty array when SDK throws', async () => {
      const token = await adapter.authenticate('my-agent')
      mockListSecrets.mockRejectedValue(new Error('path not found'))

      const result = await adapter.list(token, 'my-app/empty')

      expect(result).toEqual([])
    })
  })

  // -------------------------------------------------------------------------
  // exists
  // -------------------------------------------------------------------------

  describe('exists', () => {
    it('returns true when get returns a Secret', async () => {
      const token = await adapter.authenticate('my-agent')
      mockGetSecret.mockResolvedValue({ secretKey: 'K', secretValue: 'v' })

      const result = await adapter.exists(token, 'my-app/backend/K')

      expect(result).toBe(true)
    })

    it('returns false when get returns null', async () => {
      const token = await adapter.authenticate('my-agent')
      mockGetSecret.mockRejectedValue(new Error('not found'))

      const result = await adapter.exists(token, 'my-app/backend/MISSING')

      expect(result).toBe(false)
    })
  })

  // -------------------------------------------------------------------------
  // healthCheck
  // -------------------------------------------------------------------------

  describe('healthCheck', () => {
    it('returns true when listing secrets succeeds', async () => {
      mockLogin.mockResolvedValue(undefined)
      mockListSecrets.mockResolvedValue({ secrets: [] })

      const result = await adapter.healthCheck()

      expect(result).toBe(true)
    })

    it('returns false when authenticate throws', async () => {
      mockLogin.mockRejectedValue(new Error('Auth failed'))

      const result = await adapter.healthCheck()

      expect(result).toBe(false)
    })

    it('returns false when list throws', async () => {
      mockLogin.mockResolvedValue(undefined)
      mockListSecrets.mockRejectedValue(new Error('connection refused'))

      const result = await adapter.healthCheck()

      expect(result).toBe(false)
    })
  })
})
