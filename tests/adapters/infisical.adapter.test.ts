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

// Mock fetch globally for the admin REST endpoints (login + folders).
const mockFetch = vi.fn()
vi.stubGlobal('fetch', mockFetch)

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
    environments: overrides.environments ?? ['dev', 'qa', 'prod'],
    agentIdentities: {
      'my-agent': { clientId: 'cid-123', clientSecret: 'csec-456' },
      ...overrides.agentIdentities,
    },
    ...overrides,
  }
}

function jsonResponse(body: unknown, init: { ok?: boolean; status?: number } = {}) {
  return {
    ok: init.ok ?? true,
    status: init.status ?? 200,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as Response
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('InfisicalAdapter', () => {
  let adapter: InstanceType<typeof InfisicalAdapter>

  beforeEach(async () => {
    vi.clearAllMocks()
    mockLogin.mockResolvedValue(undefined)

    adapter = new InfisicalAdapter()
    await adapter.initialize(makeConfig())
  })

  // -------------------------------------------------------------------------
  // parsePath — v0.2.0 4-segment path semantics
  // -------------------------------------------------------------------------

  describe('parsePath', () => {
    it('extracts env from second segment of a project path', () => {
      const result = adapter.parsePath('my-app/prod/backend/KEY_NAME')
      expect(result).toEqual({
        env: 'prod',
        secretName: 'KEY_NAME',
        secretPath: '/my-app/backend',
      })
    })

    it('handles nested folders within a domain', () => {
      const result = adapter.parsePath('my-app/dev/backend/stripe/SIGNING_KEY')
      expect(result).toEqual({
        env: 'dev',
        secretName: 'SIGNING_KEY',
        secretPath: '/my-app/backend/stripe',
      })
    })

    it('strips env for project root with no domain', () => {
      const result = adapter.parsePath('my-app/dev/KEY')
      expect(result).toEqual({
        env: 'dev',
        secretName: 'KEY',
        secretPath: '/my-app',
      })
    })

    it('does not extract env for global paths', () => {
      const result = adapter.parsePath('global/agent/devops-engineer/GITHUB_TOKEN')
      expect(result).toEqual({
        env: null,
        secretName: 'GITHUB_TOKEN',
        secretPath: '/global/agent/devops-engineer',
      })
    })

    it('handles a single-segment path (root secret)', () => {
      const result = adapter.parsePath('TOP_LEVEL_KEY')
      expect(result).toEqual({
        env: null,
        secretName: 'TOP_LEVEL_KEY',
        secretPath: '/',
      })
    })

    it('handles a two-segment path as folder+key with no env', () => {
      const result = adapter.parsePath('my-app/DB_URL')
      expect(result).toEqual({
        env: null,
        secretName: 'DB_URL',
        secretPath: '/my-app',
      })
    })
  })

  // -------------------------------------------------------------------------
  // parseNamespace — folder listing (no trailing key)
  // -------------------------------------------------------------------------

  describe('parseNamespace', () => {
    it('extracts env from project namespace', () => {
      expect(adapter.parseNamespace('my-app/prod/backend')).toEqual({
        env: 'prod',
        folderPath: '/my-app/backend',
      })
    })

    it('handles project root (project + env only)', () => {
      expect(adapter.parseNamespace('my-app/prod')).toEqual({
        env: 'prod',
        folderPath: '/my-app',
      })
    })

    it('leaves global namespace env-less', () => {
      expect(adapter.parseNamespace('global/agent/devops-engineer')).toEqual({
        env: null,
        folderPath: '/global/agent/devops-engineer',
      })
    })
  })

  // -------------------------------------------------------------------------
  // authenticate — per-agent
  // -------------------------------------------------------------------------

  describe('authenticate', () => {
    it('creates an InfisicalSDK instance and calls Universal Auth login', async () => {
      const token = await adapter.authenticate('my-agent')

      expect(mockLogin).toHaveBeenCalledWith({ clientId: 'cid-123', clientSecret: 'csec-456' })
      expect(token).toMatchObject({ _kind: 'agent' })
      expect(token).toHaveProperty('_sdk')
    })

    it('throws for an unknown agent', async () => {
      await expect(adapter.authenticate('unknown-agent')).rejects.toThrow(
        /No identity configured for agent/,
      )
    })
  })

  // -------------------------------------------------------------------------
  // authenticateAdmin
  // -------------------------------------------------------------------------

  describe('authenticateAdmin', () => {
    it('throws when adminIdentity is not configured', async () => {
      await expect(adapter.authenticateAdmin()).rejects.toThrow(/No adminIdentity configured/)
    })

    it('performs Universal Auth login via REST and returns admin token', async () => {
      adapter = new InfisicalAdapter()
      await adapter.initialize(
        makeConfig({
          adminIdentity: { clientId: 'admin-cid', clientSecret: 'admin-csec' },
        }),
      )
      mockFetch.mockResolvedValueOnce(jsonResponse({ accessToken: 'admin-access-token' }))

      const token = await adapter.authenticateAdmin()

      expect(mockFetch).toHaveBeenCalledWith(
        'https://app.infisical.com/api/v1/auth/universal-auth/login',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ clientId: 'admin-cid', clientSecret: 'admin-csec' }),
        }),
      )
      expect(token).toMatchObject({ _kind: 'admin', _accessToken: 'admin-access-token' })
    })
  })

  // -------------------------------------------------------------------------
  // get — env pulled from path
  // -------------------------------------------------------------------------

  describe('get', () => {
    let token: Awaited<ReturnType<typeof adapter.authenticate>>

    beforeEach(async () => {
      token = await adapter.authenticate('my-agent')
    })

    it('uses env from path and returns a Secret when the SDK returns a value', async () => {
      mockGetSecret.mockResolvedValue({
        secretKey: 'API_KEY',
        secretValue: 'super-secret',
        secretComment: 'a comment',
        createdAt: '2024-01-01',
      })

      const result = await adapter.get(token, 'my-app/prod/backend/API_KEY')

      expect(mockGetSecret).toHaveBeenCalledWith({
        projectId: 'proj-abc',
        environment: 'prod',
        secretName: 'API_KEY',
        secretPath: '/my-app/backend',
        viewSecretValue: true,
      })
      expect(result).toEqual({
        value: 'super-secret',
        metadata: { description: 'a comment' },
      })
    })

    it('falls back to default environment for global paths', async () => {
      mockGetSecret.mockResolvedValue({ secretKey: 'GITHUB_TOKEN', secretValue: 'ghp_xxx' })

      await adapter.get(token, 'global/agent/my-agent/GITHUB_TOKEN')

      expect(mockGetSecret).toHaveBeenCalledWith(
        expect.objectContaining({
          environment: 'production',
          secretPath: '/global/agent/my-agent',
          secretName: 'GITHUB_TOKEN',
        }),
      )
    })

    it('returns null when the secret is not found (SDK throws)', async () => {
      mockGetSecret.mockRejectedValue(new Error('Secret not found'))

      const result = await adapter.get(token, 'my-app/prod/backend/MISSING_KEY')

      expect(result).toBeNull()
    })

    it('returns null when secretValue is undefined', async () => {
      mockGetSecret.mockResolvedValue({ secretKey: 'KEY', secretValue: undefined })

      const result = await adapter.get(token, 'my-app/prod/backend/KEY')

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

    it('creates a new secret when one does not exist, using env from path', async () => {
      mockGetSecret.mockRejectedValue(new Error('not found'))
      mockCreateSecret.mockResolvedValue({})

      await adapter.set(token, 'my-app/prod/backend/NEW_KEY', 'new-value', {
        description: 'fresh secret',
      })

      expect(mockCreateSecret).toHaveBeenCalledWith('NEW_KEY', {
        projectId: 'proj-abc',
        environment: 'prod',
        secretPath: '/my-app/backend',
        secretValue: 'new-value',
        secretComment: 'fresh secret',
      })
      expect(mockUpdateSecret).not.toHaveBeenCalled()
    })

    it('updates an existing secret when one already exists', async () => {
      mockGetSecret.mockResolvedValue({ secretKey: 'EXISTING_KEY', secretValue: 'old-value' })
      mockUpdateSecret.mockResolvedValue({})

      await adapter.set(token, 'my-app/prod/backend/EXISTING_KEY', 'updated-value')

      expect(mockUpdateSecret).toHaveBeenCalledWith('EXISTING_KEY', {
        projectId: 'proj-abc',
        environment: 'prod',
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
    it('calls SDK deleteSecret with env from path', async () => {
      const token = await adapter.authenticate('my-agent')
      mockDeleteSecret.mockResolvedValue({})

      await adapter.delete(token, 'my-app/prod/backend/OLD_KEY')

      expect(mockDeleteSecret).toHaveBeenCalledWith('OLD_KEY', {
        projectId: 'proj-abc',
        environment: 'prod',
        secretPath: '/my-app/backend',
      })
    })
  })

  // -------------------------------------------------------------------------
  // list
  // -------------------------------------------------------------------------

  describe('list', () => {
    it('returns array of secret key names using env from namespace', async () => {
      const token = await adapter.authenticate('my-agent')
      mockListSecrets.mockResolvedValue({
        secrets: [
          { secretKey: 'KEY_A', secretValue: 'val-a' },
          { secretKey: 'KEY_B', secretValue: 'val-b' },
        ],
      })

      const result = await adapter.list(token, 'my-app/prod/backend')

      expect(mockListSecrets).toHaveBeenCalledWith({
        projectId: 'proj-abc',
        environment: 'prod',
        secretPath: '/my-app/backend',
      })
      expect(result).toEqual(['KEY_A', 'KEY_B'])
    })

    it('returns an empty array when no secrets exist', async () => {
      const token = await adapter.authenticate('my-agent')
      mockListSecrets.mockResolvedValue({ secrets: [] })

      const result = await adapter.list(token, 'my-app/prod/backend')

      expect(result).toEqual([])
    })

    it('returns an empty array when SDK throws', async () => {
      const token = await adapter.authenticate('my-agent')
      mockListSecrets.mockRejectedValue(new Error('path not found'))

      const result = await adapter.list(token, 'my-app/prod/empty')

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

      const result = await adapter.exists(token, 'my-app/prod/backend/K')

      expect(result).toBe(true)
    })

    it('returns false when get returns null', async () => {
      const token = await adapter.authenticate('my-agent')
      mockGetSecret.mockRejectedValue(new Error('not found'))

      const result = await adapter.exists(token, 'my-app/prod/backend/MISSING')

      expect(result).toBe(false)
    })
  })

  // -------------------------------------------------------------------------
  // createProject
  // -------------------------------------------------------------------------

  describe('createProject', () => {
    beforeEach(async () => {
      adapter = new InfisicalAdapter()
      await adapter.initialize(
        makeConfig({
          adminIdentity: { clientId: 'admin-cid', clientSecret: 'admin-csec' },
        }),
      )
    })

    it('rejects agent tokens (only admin tokens allowed)', async () => {
      mockLogin.mockResolvedValue(undefined)
      const agentToken = await adapter.authenticate('my-agent')

      await expect(adapter.createProject(agentToken, 'ecommerce', ['dev'])).rejects.toThrow(
        /Expected admin token/,
      )
    })

    it('creates project + 6 domain folders per environment', async () => {
      mockFetch.mockResolvedValueOnce(jsonResponse({ accessToken: 'admin-token' }))
      const adminToken = await adapter.authenticateAdmin()

      // All folder-creation calls succeed.
      mockFetch.mockResolvedValue(jsonResponse({}))

      await adapter.createProject(adminToken, 'ecommerce', ['dev', 'prod'])

      const folderCalls = mockFetch.mock.calls.filter(
        (call) => typeof call[0] === 'string' && call[0].endsWith('/api/v1/folders'),
      )

      // 2 envs × (1 project root + 6 domains) = 14 folder creation calls
      expect(folderCalls).toHaveLength(14)

      // Spot-check the first call for dev env — project root.
      const firstBody = JSON.parse(folderCalls[0]![1]?.body as string)
      expect(firstBody).toEqual({
        workspaceId: 'proj-abc',
        environment: 'dev',
        name: 'ecommerce',
        path: '/',
      })
    })

    it('treats 400/409 conflicts as idempotent (folder already exists)', async () => {
      mockFetch.mockResolvedValueOnce(jsonResponse({ accessToken: 'admin-token' }))
      const adminToken = await adapter.authenticateAdmin()

      mockFetch.mockResolvedValue(jsonResponse({ error: 'exists' }, { ok: false, status: 400 }))

      await expect(adapter.createProject(adminToken, 'ecommerce', ['dev'])).resolves.toBeUndefined()
    })

    it('throws on non-conflict folder creation errors', async () => {
      mockFetch.mockResolvedValueOnce(jsonResponse({ accessToken: 'admin-token' }))
      const adminToken = await adapter.authenticateAdmin()

      mockFetch.mockResolvedValueOnce(jsonResponse({ error: 'server error' }, { ok: false, status: 500 }))

      await expect(adapter.createProject(adminToken, 'ecommerce', ['dev'])).rejects.toThrow(
        /Folder creation failed/,
      )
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
