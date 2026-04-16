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
  // v0.5.0 — as_agent ceiling enforcement
  // -------------------------------------------------------------------------

  describe('as_agent ceiling', () => {
    // ACL gives devops-engineer the broadest access; backend has narrower access;
    // auditor has list-only on shared. We'll use those to exercise ceiling semantics.
    const ceilingAcl: AclConfig = {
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

    let ceilingVault: Vault
    let ceilingAdapter: VaultAdapter

    beforeEach(async () => {
      ceilingAdapter = createMockAdapter()
      ceilingVault = new Vault(ceilingAdapter, ceilingAcl, createStateStore(), {
        defaultEnvironment: 'dev',
        environments: ['dev', 'qa', 'prod'],
      })
      await ceilingVault.authenticate('devops-engineer')
      await ceilingVault.authenticate('mid-backend-developer')
    })

    it('allows session devops + claimed backend on backend namespace', async () => {
      await expect(
        ceilingVault.get('devops-engineer', 'my-app/dev/backend', 'KEY', 'mid-backend-developer'),
      ).resolves.toBeTruthy()
    })

    it('denies when claimed identity cannot access the namespace', async () => {
      // session devops CAN read mobile (cross-domain override), but claimed backend cannot.
      await expect(
        ceilingVault.get('devops-engineer', 'my-app/dev/mobile', 'KEY', 'mid-backend-developer'),
      ).rejects.toThrow(/claimed identity "mid-backend-developer"/)
    })

    it('denies when session identity cannot access the namespace (ceiling enforced)', async () => {
      // session backend CANNOT access devops — ceiling check rejects even if claimed could.
      await expect(
        ceilingVault.get('mid-backend-developer', 'my-app/dev/devops', 'KEY', 'devops-engineer'),
      ).rejects.toThrow(/session agent "mid-backend-developer"/)
    })

    it('when session and claimed are the same agent, checks only once (no re-check)', async () => {
      await expect(
        ceilingVault.get('mid-backend-developer', 'my-app/dev/backend', 'KEY', 'mid-backend-developer'),
      ).resolves.toBeTruthy()
    })

    it('isToolAllowed: claimed auditor is denied vault_set even if session allows', () => {
      const aclWithTools = new Vault(
        createMockAdapter(),
        {
          ...ceilingAcl,
          tools: { auditor: ['vault_list', 'vault_exists'] },
        },
        createStateStore(),
        { defaultEnvironment: 'dev', environments: ['dev', 'qa', 'prod'] },
      )
      // devops-engineer has no tool restrictions; auditor is tool-gated.
      expect(aclWithTools.isToolAllowed('devops-engineer', 'vault_set')).toBe(true)
      expect(aclWithTools.isToolAllowed('devops-engineer', 'vault_set', 'auditor')).toBe(false)
      expect(aclWithTools.isToolAllowed('devops-engineer', 'vault_list', 'auditor')).toBe(true)
    })
  })
})
