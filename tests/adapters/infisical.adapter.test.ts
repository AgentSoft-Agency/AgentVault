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

function MockInfisicalSDK(this: Record<string, unknown>, _options?: unknown) {
  this.auth = () => mockAuthClient
  this.secrets = () => mockSecretsClient
}

vi.mock('@infisical/sdk', () => ({
  InfisicalSDK: MockInfisicalSDK,
}))

// Admin auth + admin REST endpoints use fetch.
const mockFetch = vi.fn()
vi.stubGlobal('fetch', mockFetch)

const { InfisicalAdapter } = await import('../../src/adapters/infisical.adapter.js')

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeConfig(overrides: Partial<AdapterConfig> = {}): AdapterConfig {
  return {
    type: 'infisical',
    connection: {
      siteUrl: 'http://localhost:80',
      organizationId: 'org-uuid',
      ...overrides.connection,
    },
    environments: overrides.environments ?? ['dev', 'qa', 'prod'],
    agentIdentities: {
      'my-agent': { identityId: 'id-my-agent', clientId: 'cid-123', clientSecret: 'csec-456' },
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
  // initialize
  // -------------------------------------------------------------------------

  describe('initialize', () => {
    it('throws if organizationId is missing', async () => {
      const bad = new InfisicalAdapter()
      await expect(
        bad.initialize({
          type: 'infisical',
          connection: { siteUrl: 'http://localhost:80' },
          agentIdentities: {},
        }),
      ).rejects.toThrow(/organizationId/)
    })
  })

  // -------------------------------------------------------------------------
  // authenticate — per-agent
  // -------------------------------------------------------------------------

  describe('authenticate', () => {
    it('logs in via Universal Auth and returns agent token', async () => {
      const token = await adapter.authenticate('my-agent')

      expect(mockLogin).toHaveBeenCalledWith({ clientId: 'cid-123', clientSecret: 'csec-456' })
      expect(token).toMatchObject({ _kind: 'agent' })
      expect(token).toHaveProperty('_sdk')
    })

    it('throws for unknown agent', async () => {
      await expect(adapter.authenticate('unknown-agent')).rejects.toThrow(/No identity configured/)
    })
  })

  // -------------------------------------------------------------------------
  // authenticateAdmin
  // -------------------------------------------------------------------------

  describe('authenticateAdmin', () => {
    it('throws when adminIdentity is not configured', async () => {
      await expect(adapter.authenticateAdmin()).rejects.toThrow(/No adminIdentity configured/)
    })

    it('logs in via REST and returns admin token', async () => {
      adapter = new InfisicalAdapter()
      await adapter.initialize(
        makeConfig({
          adminIdentity: { identityId: 'id-admin', clientId: 'admin-cid', clientSecret: 'admin-csec' },
        }),
      )
      mockFetch.mockResolvedValueOnce(jsonResponse({ accessToken: 'admin-access-token' }))

      const token = await adapter.authenticateAdmin()

      expect(mockFetch).toHaveBeenCalledWith(
        'http://localhost:80/api/v1/auth/universal-auth/login',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ clientId: 'admin-cid', clientSecret: 'admin-csec' }),
        }),
      )
      expect(token).toMatchObject({ _kind: 'admin', _accessToken: 'admin-access-token' })
    })
  })

  // -------------------------------------------------------------------------
  // Secret CRUD — explicit routing primitives
  // -------------------------------------------------------------------------

  describe('get', () => {
    let token: Awaited<ReturnType<typeof adapter.authenticate>>

    beforeEach(async () => {
      token = await adapter.authenticate('my-agent')
    })

    it('returns a Secret when SDK returns a value', async () => {
      mockGetSecret.mockResolvedValue({
        secretKey: 'API_KEY',
        secretValue: 'super-secret',
        secretComment: 'a comment',
      })

      const result = await adapter.get(token, 'ws-uuid', 'dev', '/backend', 'API_KEY')

      expect(mockGetSecret).toHaveBeenCalledWith({
        projectId: 'ws-uuid',
        environment: 'dev',
        secretName: 'API_KEY',
        secretPath: '/backend',
        viewSecretValue: true,
      })
      expect(result).toEqual({ value: 'super-secret', metadata: { description: 'a comment' } })
    })

    it('returns null when SDK throws', async () => {
      mockGetSecret.mockRejectedValue(new Error('not found'))
      const result = await adapter.get(token, 'ws-uuid', 'dev', '/backend', 'MISSING')
      expect(result).toBeNull()
    })

    it('returns null when secretValue is undefined', async () => {
      mockGetSecret.mockResolvedValue({ secretKey: 'K', secretValue: undefined })
      const result = await adapter.get(token, 'ws-uuid', 'dev', '/backend', 'K')
      expect(result).toBeNull()
    })
  })

  describe('set', () => {
    let token: Awaited<ReturnType<typeof adapter.authenticate>>

    beforeEach(async () => {
      token = await adapter.authenticate('my-agent')
    })

    it('creates a new secret when one does not exist', async () => {
      mockGetSecret.mockRejectedValue(new Error('not found'))
      mockCreateSecret.mockResolvedValue({})

      await adapter.set(token, 'ws-uuid', 'prod', '/backend', 'NEW_KEY', 'new-value', {
        description: 'fresh secret',
      })

      expect(mockCreateSecret).toHaveBeenCalledWith('NEW_KEY', {
        projectId: 'ws-uuid',
        environment: 'prod',
        secretPath: '/backend',
        secretValue: 'new-value',
        secretComment: 'fresh secret',
      })
      expect(mockUpdateSecret).not.toHaveBeenCalled()
    })

    it('updates an existing secret', async () => {
      mockGetSecret.mockResolvedValue({ secretKey: 'K', secretValue: 'old' })
      mockUpdateSecret.mockResolvedValue({})

      await adapter.set(token, 'ws-uuid', 'dev', '/backend', 'K', 'updated')

      expect(mockUpdateSecret).toHaveBeenCalledWith('K', {
        projectId: 'ws-uuid',
        environment: 'dev',
        secretPath: '/backend',
        secretValue: 'updated',
        secretComment: undefined,
      })
      expect(mockCreateSecret).not.toHaveBeenCalled()
    })
  })

  describe('delete', () => {
    it('delegates to SDK deleteSecret', async () => {
      const token = await adapter.authenticate('my-agent')
      mockDeleteSecret.mockResolvedValue({})

      await adapter.delete(token, 'ws-uuid', 'dev', '/backend', 'OLD_KEY')

      expect(mockDeleteSecret).toHaveBeenCalledWith('OLD_KEY', {
        projectId: 'ws-uuid',
        environment: 'dev',
        secretPath: '/backend',
      })
    })
  })

  describe('list', () => {
    it('returns array of secret key names', async () => {
      const token = await adapter.authenticate('my-agent')
      mockListSecrets.mockResolvedValue({
        secrets: [
          { secretKey: 'KEY_A', secretValue: 'a' },
          { secretKey: 'KEY_B', secretValue: 'b' },
        ],
      })

      const result = await adapter.list(token, 'ws-uuid', 'dev', '/backend')

      expect(mockListSecrets).toHaveBeenCalledWith({
        projectId: 'ws-uuid',
        environment: 'dev',
        secretPath: '/backend',
      })
      expect(result).toEqual(['KEY_A', 'KEY_B'])
    })

    it('returns empty array when SDK throws', async () => {
      const token = await adapter.authenticate('my-agent')
      mockListSecrets.mockRejectedValue(new Error('path not found'))

      const result = await adapter.list(token, 'ws-uuid', 'dev', '/nothing')
      expect(result).toEqual([])
    })
  })

  describe('exists', () => {
    it('returns true when get returns a Secret', async () => {
      const token = await adapter.authenticate('my-agent')
      mockGetSecret.mockResolvedValue({ secretKey: 'K', secretValue: 'v' })

      expect(await adapter.exists(token, 'ws-uuid', 'dev', '/backend', 'K')).toBe(true)
    })

    it('returns false when get returns null', async () => {
      const token = await adapter.authenticate('my-agent')
      mockGetSecret.mockRejectedValue(new Error('not found'))

      expect(await adapter.exists(token, 'ws-uuid', 'dev', '/backend', 'MISSING')).toBe(false)
    })
  })

  // -------------------------------------------------------------------------
  // createProject — v0.3.0 workspace bootstrap
  // -------------------------------------------------------------------------

  describe('createProject', () => {
    beforeEach(async () => {
      adapter = new InfisicalAdapter()
      await adapter.initialize(
        makeConfig({
          adminIdentity: { identityId: 'id-admin', clientId: 'admin-cid', clientSecret: 'admin-csec' },
          agentIdentities: {
            agent1: { identityId: 'id-1', clientId: 'c1', clientSecret: 's1' },
            agent2: { identityId: 'id-2', clientId: 'c2', clientSecret: 's2' },
          },
        }),
      )
    })

    it('rejects agent tokens (only admin tokens allowed)', async () => {
      mockLogin.mockResolvedValue(undefined)
      const agentToken = await adapter.authenticate('agent1')

      await expect(adapter.createProject(agentToken, 'ecommerce', ['dev'])).rejects.toThrow(
        /Expected admin token/,
      )
    })

    it('creates workspace + envs + memberships + folders, returns workspaceId', async () => {
      // 1. authenticateAdmin
      mockFetch.mockResolvedValueOnce(jsonResponse({ accessToken: 'admin-token' }))
      const adminToken = await adapter.authenticateAdmin()

      // 2. createWorkspace returns workspace id
      mockFetch.mockResolvedValueOnce(jsonResponse({ project: { id: 'ws-ecommerce' } }))

      // 3+ everything else succeeds.
      mockFetch.mockResolvedValue(jsonResponse({}))

      const workspaceId = await adapter.createProject(adminToken, 'ecommerce', ['dev', 'prod'])

      expect(workspaceId).toBe('ws-ecommerce')

      // Assert first call was workspace creation.
      const createCalls = mockFetch.mock.calls
      expect(createCalls[1]![0]).toContain('/api/v2/workspace')
      expect(JSON.parse(createCalls[1]![1]?.body as string)).toEqual({
        projectName: 'ecommerce',
        organizationId: 'org-uuid',
      })

      // Env creation (2 envs)
      const envCalls = createCalls.filter(
        (c) => typeof c[0] === 'string' && c[0].includes('/environments'),
      )
      expect(envCalls).toHaveLength(2)

      // Identity membership (2 agents)
      const membershipCalls = createCalls.filter(
        (c) => typeof c[0] === 'string' && c[0].includes('/identity-memberships/'),
      )
      expect(membershipCalls).toHaveLength(2)

      // Folder creation: 2 envs × 6 domains = 12
      const folderCalls = createCalls.filter(
        (c) => typeof c[0] === 'string' && c[0].endsWith('/api/v1/folders'),
      )
      expect(folderCalls).toHaveLength(12)
    })

    it('throws when workspace creation fails', async () => {
      mockFetch.mockResolvedValueOnce(jsonResponse({ accessToken: 'admin-token' }))
      const adminToken = await adapter.authenticateAdmin()

      mockFetch.mockResolvedValueOnce(jsonResponse({ error: 'nope' }, { ok: false, status: 500 }))

      await expect(adapter.createProject(adminToken, 'ecommerce', ['dev'])).rejects.toThrow(
        /Workspace creation failed/,
      )
    })

    it('treats 400/409 on env/folder/membership as idempotent', async () => {
      mockFetch.mockResolvedValueOnce(jsonResponse({ accessToken: 'admin-token' }))
      const adminToken = await adapter.authenticateAdmin()

      mockFetch.mockResolvedValueOnce(jsonResponse({ project: { id: 'ws-x' } }))
      mockFetch.mockResolvedValue(
        jsonResponse({ error: 'already exists' }, { ok: false, status: 400 }),
      )

      await expect(adapter.createProject(adminToken, 'ecommerce', ['dev'])).resolves.toBe('ws-x')
    })
  })

  // -------------------------------------------------------------------------
  // healthCheck
  // -------------------------------------------------------------------------

  describe('healthCheck', () => {
    it('returns true when admin auth succeeds', async () => {
      adapter = new InfisicalAdapter()
      await adapter.initialize(
        makeConfig({
          adminIdentity: { identityId: 'id-admin', clientId: 'admin-cid', clientSecret: 'admin-csec' },
        }),
      )
      mockFetch.mockResolvedValueOnce(jsonResponse({ accessToken: 'ok' }))

      expect(await adapter.healthCheck()).toBe(true)
    })

    it('returns false when adminIdentity is missing', async () => {
      expect(await adapter.healthCheck()).toBe(false)
    })

    it('returns false when admin login fails', async () => {
      adapter = new InfisicalAdapter()
      await adapter.initialize(
        makeConfig({
          adminIdentity: { identityId: 'id-admin', clientId: 'admin-cid', clientSecret: 'admin-csec' },
        }),
      )
      mockFetch.mockResolvedValueOnce(jsonResponse({ error: 'bad creds' }, { ok: false, status: 401 }))

      expect(await adapter.healthCheck()).toBe(false)
    })
  })
})
