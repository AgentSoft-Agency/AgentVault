import { describe, it, expect, beforeEach, vi } from 'vitest'
import { Vault, parseNamespace } from '../../src/core/vault.js'
import { StateStore } from '../../src/state/state-store.js'
import type { VaultAdapter, AuthToken } from '../../src/ports/vault-adapter.port.js'
import type { AclConfig, VaultState } from '../../src/types.js'

// ---------------------------------------------------------------------------
// ACL fixture — v0.3.0 (no global namespace)
// ---------------------------------------------------------------------------

const aclConfig: AclConfig = {
  domains: {
    backend: ['mid-backend-developer'],
    devops: ['devops-engineer'],
    shared: ['auditor'],
  },
  access: [
    { namespace: '{project}/{env}/shared', permissions: ['read', 'list'] },
    { namespace: '{project}/{env}/{domain}', permissions: ['read', 'write', 'delete', 'list'] },
  ],
  overrides: [
    {
      agent: 'devops-engineer',
      namespace: '{project}/*',
      permissions: ['read', 'write', 'delete', 'list', 'create'],
    },
  ],
}

// ---------------------------------------------------------------------------
// Mock adapter
// ---------------------------------------------------------------------------

function createMockAdapter(overrides: Partial<VaultAdapter> = {}): VaultAdapter {
  const token: AuthToken = { _kind: 'agent', _type: 'mock' }
  return {
    initialize: vi.fn().mockResolvedValue(undefined),
    healthCheck: vi.fn().mockResolvedValue(true),
    authenticate: vi.fn().mockResolvedValue(token),
    authenticateAdmin: vi.fn().mockResolvedValue({ _kind: 'admin', _type: 'mock-admin' }),
    get: vi.fn().mockResolvedValue({ value: 'secret-value', metadata: { createdBy: 'human' } }),
    set: vi.fn().mockResolvedValue(undefined),
    delete: vi.fn().mockResolvedValue(undefined),
    list: vi.fn().mockResolvedValue(['KEY_A', 'KEY_B']),
    exists: vi.fn().mockResolvedValue(true),
    createProject: vi.fn().mockResolvedValue('new-workspace-uuid'),
    ...overrides,
  }
}

function createStateStore(initial: VaultState = { workspaces: { 'my-app': 'ws-123' } }): StateStore {
  // Use a dummy path — tests don't trigger save() unless createProject runs.
  return new StateStore('/tmp/_vault-state-test.json', initial)
}

// ---------------------------------------------------------------------------
// parseNamespace — standalone utility
// ---------------------------------------------------------------------------

describe('parseNamespace', () => {
  it('parses {project}/{env}/{domain}', () => {
    expect(parseNamespace('ecommerce/dev/backend')).toEqual({
      project: 'ecommerce',
      env: 'dev',
      folderPath: '/backend',
    })
  })

  it('parses nested folders within domain', () => {
    expect(parseNamespace('ecommerce/prod/backend/stripe')).toEqual({
      project: 'ecommerce',
      env: 'prod',
      folderPath: '/backend/stripe',
    })
  })

  it('parses {project}/{env} root', () => {
    expect(parseNamespace('ecommerce/dev')).toEqual({
      project: 'ecommerce',
      env: 'dev',
      folderPath: '/',
    })
  })

  it('throws on too-short namespace', () => {
    expect(() => parseNamespace('ecommerce')).toThrow(/too short/)
    expect(() => parseNamespace('')).toThrow(/too short/)
  })
})

// ---------------------------------------------------------------------------
// Vault
// ---------------------------------------------------------------------------

describe('Vault', () => {
  let vault: Vault
  let adapter: VaultAdapter
  let state: StateStore

  beforeEach(async () => {
    adapter = createMockAdapter()
    state = createStateStore()
    vault = new Vault(adapter, aclConfig, state, {
      defaultEnvironment: 'dev',
      environments: ['dev', 'qa', 'prod'],
    })
    await vault.authenticate('mid-backend-developer')
  })

  describe('get', () => {
    it('resolves workspace + env and delegates to adapter', async () => {
      const result = await vault.get('mid-backend-developer', 'my-app/dev/backend', 'STRIPE_KEY')
      expect(result).toEqual({ value: 'secret-value', metadata: { createdBy: 'human' } })
      expect(adapter.get).toHaveBeenCalledWith(
        expect.anything(),
        'ws-123',        // workspaceId from state
        'dev',           // env
        '/backend',      // folderPath
        'STRIPE_KEY',    // secretName
      )
    })

    it('throws when agent lacks read access on a domain it does not own', async () => {
      await expect(vault.get('mid-backend-developer', 'my-app/dev/frontend', 'KEY'))
        .rejects.toThrow('Access denied')
    })

    it('throws clearly when project does not exist in state', async () => {
      await expect(vault.get('mid-backend-developer', 'unknown/dev/backend', 'KEY'))
        .rejects.toThrow(/does not exist/)
    })
  })

  describe('set', () => {
    it('writes secret when agent has write access', async () => {
      await vault.set('mid-backend-developer', 'my-app/dev/backend', 'NEW_KEY', 'val')
      expect(adapter.set).toHaveBeenCalledWith(
        expect.anything(),
        'ws-123',
        'dev',
        '/backend',
        'NEW_KEY',
        'val',
        undefined,
      )
    })

    it('throws when agent lacks write access on shared', async () => {
      await expect(vault.set('mid-backend-developer', 'my-app/dev/shared', 'KEY', 'val'))
        .rejects.toThrow('Access denied')
    })
  })

  describe('delete', () => {
    it('delegates to adapter with resolved workspace info', async () => {
      await vault.delete('mid-backend-developer', 'my-app/dev/backend', 'OLD_KEY')
      expect(adapter.delete).toHaveBeenCalledWith(expect.anything(), 'ws-123', 'dev', '/backend', 'OLD_KEY')
    })
  })

  describe('list', () => {
    it('lists keys in the agent domain', async () => {
      const keys = await vault.list('mid-backend-developer', 'my-app/dev/backend')
      expect(keys).toEqual(['KEY_A', 'KEY_B'])
    })

    it('allows listing the shared namespace in the agent env', async () => {
      const keys = await vault.list('mid-backend-developer', 'my-app/dev/shared')
      expect(keys).toEqual(['KEY_A', 'KEY_B'])
    })
  })

  describe('exists', () => {
    it('delegates via adapter.exists', async () => {
      const result = await vault.exists('mid-backend-developer', 'my-app/dev/backend', 'KEY')
      expect(result).toBe(true)
    })
  })

  // -------------------------------------------------------------------------
  // createProject — v0.3.0 orchestration
  // -------------------------------------------------------------------------

  describe('createProject', () => {
    beforeEach(async () => {
      await vault.authenticate('devops-engineer')
    })

    it('refuses when environments list is empty', async () => {
      const emptyEnvsVault = new Vault(adapter, aclConfig, state, {
        defaultEnvironment: 'dev',
        environments: [],
      })
      await emptyEnvsVault.authenticate('devops-engineer')
      await expect(emptyEnvsVault.createProject('devops-engineer', 'new-proj'))
        .rejects.toThrow(/No environments configured/)
    })

    it('refuses when project already exists in state', async () => {
      await expect(vault.createProject('devops-engineer', 'my-app'))
        .rejects.toThrow(/already exists/)
    })

    it('refuses when agent lacks create permission', async () => {
      await vault.authenticate('mid-backend-developer')
      await expect(vault.createProject('mid-backend-developer', 'new-proj'))
        .rejects.toThrow('Access denied')
    })

    it('bootstraps a new workspace and persists the mapping', async () => {
      // Provide a StateStore with a real save() path for this test.
      const tmpState = new StateStore('/tmp/_vault-state-createproject-test.json')
      const createProjectAdapter = createMockAdapter({
        createProject: vi.fn().mockResolvedValue('workspace-xyz-new'),
      })
      const createProjectVault = new Vault(createProjectAdapter, aclConfig, tmpState, {
        defaultEnvironment: 'dev',
        environments: ['dev', 'qa', 'prod'],
      })
      await createProjectVault.authenticate('devops-engineer')

      await createProjectVault.createProject('devops-engineer', 'ecommerce')

      expect(createProjectAdapter.authenticateAdmin).toHaveBeenCalled()
      expect(createProjectAdapter.createProject).toHaveBeenCalledWith(
        expect.anything(),
        'ecommerce',
        ['dev', 'qa', 'prod'],
      )
      expect(tmpState.getWorkspaceId('ecommerce')).toBe('workspace-xyz-new')
    })
  })

  describe('listProjects', () => {
    it('returns the project names from state', () => {
      expect(vault.listProjects()).toEqual(['my-app'])
    })
  })

  // -------------------------------------------------------------------------
  // v0.7.0 — lazy authentication
  // -------------------------------------------------------------------------

  describe('lazy per-agent auth', () => {
    it('authenticates an agent on first CRUD call and caches for subsequent ones', async () => {
      const freshAdapter = createMockAdapter()
      const freshState = createStateStore()
      const freshVault = new Vault(freshAdapter, aclConfig, freshState, {
        defaultEnvironment: 'dev',
        environments: ['dev', 'qa', 'prod'],
      })
      // No explicit authenticate() call — lazy auth should kick in.
      await freshVault.get('mid-backend-developer', 'my-app/dev/backend', 'K')
      expect(freshAdapter.authenticate).toHaveBeenCalledTimes(1)
      expect(freshAdapter.authenticate).toHaveBeenCalledWith('mid-backend-developer')

      // Second call for the same agent reuses the cached token.
      await freshVault.get('mid-backend-developer', 'my-app/dev/backend', 'K2')
      expect(freshAdapter.authenticate).toHaveBeenCalledTimes(1)
    })

    it('authenticates a second distinct agent separately', async () => {
      const freshAdapter = createMockAdapter()
      const freshVault = new Vault(freshAdapter, aclConfig, createStateStore(), {
        defaultEnvironment: 'dev',
        environments: ['dev', 'qa', 'prod'],
      })
      await freshVault.list('mid-backend-developer', 'my-app/dev/backend')
      await freshVault.list('devops-engineer', 'my-app/dev/backend')
      expect(freshAdapter.authenticate).toHaveBeenCalledTimes(2)
    })
  })

  // -------------------------------------------------------------------------
  // v0.7.0 — isToolAllowed delegates directly to ACL engine (no ceiling param)
  // -------------------------------------------------------------------------

  describe('isToolAllowed', () => {
    it('returns true when ACL has no tool restrictions for the agent', () => {
      expect(vault.isToolAllowed('mid-backend-developer', 'vault_set')).toBe(true)
    })

    it('returns false when ACL restricts the tool for that agent', () => {
      const vaultWithTools = new Vault(
        createMockAdapter(),
        { ...aclConfig, tools: { auditor: ['vault_list', 'vault_exists'] } },
        createStateStore(),
        { defaultEnvironment: 'dev', environments: ['dev', 'qa', 'prod'] },
      )
      expect(vaultWithTools.isToolAllowed('auditor', 'vault_set')).toBe(false)
      expect(vaultWithTools.isToolAllowed('auditor', 'vault_list')).toBe(true)
    })
  })
})
