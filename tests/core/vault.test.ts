import { describe, it, expect, beforeEach, vi } from 'vitest'
import { Vault } from '../../src/core/vault.js'
import type { VaultAdapter, AuthToken } from '../../src/ports/vault-adapter.port.js'
import type { AclConfig } from '../../src/types.js'

const aclConfig: AclConfig = {
  domains: {
    backend: ['mid-backend-developer'],
    devops: ['devops-engineer'],
    shared: ['auditor'],
  },
  access: [
    { namespace: 'global/agent/{self}', permissions: ['read', 'write', 'delete', 'list'] },
    { namespace: '{project}/shared', permissions: ['read', 'list'] },
    { namespace: '{project}/{domain}', permissions: ['read', 'write', 'delete', 'list'] },
  ],
  overrides: [],
}

function createMockAdapter(): VaultAdapter {
  const token: AuthToken = { _type: 'mock' }
  return {
    initialize: vi.fn().mockResolvedValue(undefined),
    healthCheck: vi.fn().mockResolvedValue(true),
    authenticate: vi.fn().mockResolvedValue(token),
    get: vi.fn().mockResolvedValue({ value: 'secret-value', metadata: { createdBy: 'human' } }),
    set: vi.fn().mockResolvedValue(undefined),
    delete: vi.fn().mockResolvedValue(undefined),
    list: vi.fn().mockResolvedValue(['KEY_A', 'KEY_B']),
    exists: vi.fn().mockResolvedValue(true),
  }
}

describe('Vault', () => {
  let vault: Vault
  let adapter: VaultAdapter

  beforeEach(async () => {
    adapter = createMockAdapter()
    vault = new Vault(adapter, aclConfig, 'my-app')
    await vault.authenticate('mid-backend-developer')
  })

  describe('get', () => {
    it('returns secret when agent has read access', async () => {
      const result = await vault.get('mid-backend-developer', 'my-app/backend', 'STRIPE_KEY')
      expect(result).toEqual({ value: 'secret-value', metadata: { createdBy: 'human' } })
      expect(adapter.get).toHaveBeenCalledWith(expect.anything(), 'my-app/backend/STRIPE_KEY')
    })

    it('throws when agent lacks read access', async () => {
      await expect(vault.get('mid-backend-developer', 'my-app/frontend', 'KEY'))
        .rejects.toThrow('Access denied')
    })
  })

  describe('set', () => {
    it('writes secret when agent has write access', async () => {
      await vault.set('mid-backend-developer', 'my-app/backend', 'NEW_KEY', 'val')
      expect(adapter.set).toHaveBeenCalledWith(
        expect.anything(),
        'my-app/backend/NEW_KEY',
        'val',
        undefined,
      )
    })

    it('throws when agent lacks write access', async () => {
      await expect(vault.set('mid-backend-developer', 'my-app/shared', 'KEY', 'val'))
        .rejects.toThrow('Access denied')
    })
  })

  describe('delete', () => {
    it('deletes when agent has delete access', async () => {
      await vault.delete('mid-backend-developer', 'my-app/backend', 'OLD_KEY')
      expect(adapter.delete).toHaveBeenCalledWith(expect.anything(), 'my-app/backend/OLD_KEY')
    })

    it('throws when agent lacks delete access', async () => {
      await expect(vault.delete('mid-backend-developer', 'my-app/shared', 'KEY'))
        .rejects.toThrow('Access denied')
    })
  })

  describe('list', () => {
    it('lists keys when agent has list access', async () => {
      const keys = await vault.list('mid-backend-developer', 'my-app/backend')
      expect(keys).toEqual(['KEY_A', 'KEY_B'])
    })

    it('allows listing shared namespace', async () => {
      const keys = await vault.list('mid-backend-developer', 'my-app/shared')
      expect(keys).toEqual(['KEY_A', 'KEY_B'])
    })
  })

  describe('exists', () => {
    it('checks existence when agent has read access', async () => {
      const result = await vault.exists('mid-backend-developer', 'my-app/backend', 'KEY')
      expect(result).toBe(true)
    })
  })

  describe('global agent space', () => {
    it('allows agent to access own global space', async () => {
      const result = await vault.get('mid-backend-developer', 'global/agent/mid-backend-developer', 'TOKEN')
      expect(result).toEqual({ value: 'secret-value', metadata: { createdBy: 'human' } })
    })

    it('denies agent from accessing another agent global space', async () => {
      await expect(vault.get('mid-backend-developer', 'global/agent/devops-engineer', 'TOKEN'))
        .rejects.toThrow('Access denied')
    })
  })

  describe('auditor', () => {
    it('auditor can list shared namespace', async () => {
      await vault.authenticate('auditor')
      const keys = await vault.list('auditor', 'my-app/shared')
      expect(keys).toEqual(['KEY_A', 'KEY_B'])
    })
  })
})
