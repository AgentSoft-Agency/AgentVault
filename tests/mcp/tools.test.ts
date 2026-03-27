import { describe, it, expect, beforeEach, vi } from 'vitest'
import { handleGet, handleSet, handleDelete, handleList, handleExists } from '../../src/mcp/tools.js'
import type { Vault } from '../../src/core/vault.js'

function createMockVault(): Vault {
  return {
    get: vi.fn().mockResolvedValue({ value: 'my-secret', metadata: { createdBy: 'human' } }),
    set: vi.fn().mockResolvedValue(undefined),
    delete: vi.fn().mockResolvedValue(undefined),
    list: vi.fn().mockResolvedValue(['KEY_A', 'KEY_B']),
    exists: vi.fn().mockResolvedValue(true),
    authenticate: vi.fn().mockResolvedValue(undefined),
    healthCheck: vi.fn().mockResolvedValue(true),
  } as unknown as Vault
}

describe('Tool Handlers', () => {
  let vault: Vault
  const agentId = 'mid-backend-developer'

  beforeEach(() => {
    vault = createMockVault()
  })

  describe('handleGet', () => {
    it('returns secret value and metadata', async () => {
      const result = await handleGet(vault, agentId, { namespace: 'my-app/backend', key: 'STRIPE_KEY' })
      expect(result.content[0].text).toContain('my-secret')
      expect(result.content[0].text).toContain('createdBy')
      expect(vault.get).toHaveBeenCalledWith(agentId, 'my-app/backend', 'STRIPE_KEY')
    })

    it('returns not found message for null', async () => {
      vi.mocked(vault.get).mockResolvedValue(null)
      const result = await handleGet(vault, agentId, { namespace: 'my-app/backend', key: 'MISSING' })
      expect(result.content[0].text).toContain('not found')
    })

    it('returns error on access denied', async () => {
      vi.mocked(vault.get).mockRejectedValue(new Error('Access denied: agent "x" cannot read'))
      const result = await handleGet(vault, agentId, { namespace: 'my-app/frontend', key: 'K' })
      expect(result.isError).toBe(true)
      expect(result.content[0].text).toContain('Access denied')
    })
  })

  describe('handleSet', () => {
    it('writes secret and returns confirmation', async () => {
      const result = await handleSet(vault, agentId, {
        namespace: 'my-app/backend',
        key: 'NEW_KEY',
        value: 'new-val',
        metadata: { description: 'test' },
      })
      expect(result.content[0].text).toContain('NEW_KEY')
      expect(result.content[0].text).toContain('my-app/backend')
      expect(vault.set).toHaveBeenCalledWith(agentId, 'my-app/backend', 'NEW_KEY', 'new-val', { description: 'test' })
    })
  })

  describe('handleDelete', () => {
    it('deletes and returns confirmation', async () => {
      const result = await handleDelete(vault, agentId, { namespace: 'my-app/backend', key: 'OLD' })
      expect(result.content[0].text).toContain('Deleted')
      expect(vault.delete).toHaveBeenCalledWith(agentId, 'my-app/backend', 'OLD')
    })
  })

  describe('handleList', () => {
    it('returns list of keys', async () => {
      const result = await handleList(vault, agentId, { namespace: 'my-app/backend' })
      expect(result.content[0].text).toContain('KEY_A')
      expect(result.content[0].text).toContain('KEY_B')
    })

    it('returns empty message when no keys', async () => {
      vi.mocked(vault.list).mockResolvedValue([])
      const result = await handleList(vault, agentId, { namespace: 'my-app/backend' })
      expect(result.content[0].text).toContain('No secrets')
    })
  })

  describe('handleExists', () => {
    it('returns exists=true', async () => {
      const result = await handleExists(vault, agentId, { namespace: 'my-app/backend', key: 'K' })
      expect(result.content[0].text).toContain('exists')
    })

    it('returns exists=false', async () => {
      vi.mocked(vault.exists).mockResolvedValue(false)
      const result = await handleExists(vault, agentId, { namespace: 'my-app/backend', key: 'K' })
      expect(result.content[0].text).toContain('does not exist')
    })
  })
})
