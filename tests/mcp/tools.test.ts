import { describe, it, expect, beforeEach, vi } from 'vitest'
import {
  handleGet,
  handleSet,
  handleDelete,
  handleList,
  handleExists,
  handleCreateProject,
} from '../../src/mcp/tools.js'
import type { Vault } from '../../src/core/vault.js'
import type { AuditLogger } from '../../src/audit/audit-logger.js'

function createMockVault(isToolAllowed = true): Vault {
  return {
    get: vi.fn().mockResolvedValue({ value: 'my-secret', metadata: { createdBy: 'human' } }),
    set: vi.fn().mockResolvedValue(undefined),
    delete: vi.fn().mockResolvedValue(undefined),
    list: vi.fn().mockResolvedValue(['KEY_A', 'KEY_B']),
    exists: vi.fn().mockResolvedValue(true),
    authenticate: vi.fn().mockResolvedValue(undefined),
    healthCheck: vi.fn().mockResolvedValue(true),
    createProject: vi.fn().mockResolvedValue(undefined),
    isToolAllowed: vi.fn().mockReturnValue(isToolAllowed),
  } as unknown as Vault
}

function createMockAudit(): AuditLogger {
  return {
    log: vi.fn().mockResolvedValue(undefined),
  } as unknown as AuditLogger
}

describe('Tool Handlers', () => {
  let vault: Vault
  let audit: AuditLogger
  const agentId = 'mid-backend-developer'

  beforeEach(() => {
    vault = createMockVault()
    audit = createMockAudit()
  })

  // ---------------------------------------------------------------------------
  // handleGet
  // ---------------------------------------------------------------------------

  describe('handleGet', () => {
    it('returns secret value and metadata, logs allowed', async () => {
      const result = await handleGet(vault, audit, agentId, { namespace: 'my-app/dev/backend', key: 'STRIPE_KEY' })
      expect(result.content[0]!.text).toContain('my-secret')
      expect(result.content[0]!.text).toContain('createdBy')
      expect(vault.get).toHaveBeenCalledWith(agentId, 'my-app/dev/backend', 'STRIPE_KEY', agentId)
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({ tool: 'vault_get', result: 'allowed', sessionAgent: agentId, claimedAgent: agentId }),
      )
    })

    it('returns not found message for null', async () => {
      vi.mocked(vault.get).mockResolvedValue(null)
      const result = await handleGet(vault, audit, agentId, { namespace: 'my-app/dev/backend', key: 'MISSING' })
      expect(result.content[0]!.text).toContain('not found')
    })

    it('returns error on access denied + logs denial', async () => {
      vi.mocked(vault.get).mockRejectedValue(new Error('Access denied: agent "x" cannot read'))
      const result = await handleGet(vault, audit, agentId, { namespace: 'my-app/dev/frontend', key: 'K' })
      expect(result.isError).toBe(true)
      expect(result.content[0]!.text).toContain('Access denied')
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({ tool: 'vault_get', result: 'denied' }),
      )
    })
  })

  // ---------------------------------------------------------------------------
  // handleSet — ceiling check via as_agent
  // ---------------------------------------------------------------------------

  describe('handleSet', () => {
    it('writes secret and returns confirmation (no as_agent)', async () => {
      const result = await handleSet(vault, audit, agentId, {
        namespace: 'my-app/dev/backend',
        key: 'NEW_KEY',
        value: 'new-val',
        metadata: { description: 'test' },
      })
      expect(result.content[0]!.text).toContain('NEW_KEY')
      expect(vault.set).toHaveBeenCalledWith(
        agentId,
        'my-app/dev/backend',
        'NEW_KEY',
        'new-val',
        { description: 'test' },
        agentId,
      )
    })

    it('passes as_agent through to vault.set', async () => {
      await handleSet(vault, audit, agentId, {
        namespace: 'my-app/dev/backend',
        key: 'NEW_KEY',
        value: 'v',
        as_agent: 'subagent-x',
      })
      expect(vault.set).toHaveBeenCalledWith(
        agentId,
        'my-app/dev/backend',
        'NEW_KEY',
        'v',
        undefined,
        'subagent-x',
      )
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({ sessionAgent: agentId, claimedAgent: 'subagent-x' }),
      )
    })
  })

  // ---------------------------------------------------------------------------
  // Tool-level ACL is checked at runtime for claimed identity
  // ---------------------------------------------------------------------------

  describe('tool-level ACL at runtime', () => {
    it('denies when isToolAllowed returns false, logs with claimed identity', async () => {
      const restrictedVault = createMockVault(false) // isToolAllowed → false
      const result = await handleGet(restrictedVault, audit, agentId, {
        namespace: 'my-app/dev/backend',
        key: 'K',
        as_agent: 'auditor',
      })
      expect(result.isError).toBe(true)
      expect(result.content[0]!.text).toContain('Access denied')
      expect(restrictedVault.get).not.toHaveBeenCalled()
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          tool: 'vault_get',
          result: 'denied',
          sessionAgent: agentId,
          claimedAgent: 'auditor',
        }),
      )
    })

    it('passes both session and claimed identity to isToolAllowed', async () => {
      await handleList(vault, audit, agentId, {
        namespace: 'my-app/dev/backend',
        as_agent: 'auditor',
      })
      expect(vault.isToolAllowed).toHaveBeenCalledWith(agentId, 'vault_list', 'auditor')
    })
  })

  // ---------------------------------------------------------------------------
  // Existing handlers
  // ---------------------------------------------------------------------------

  describe('handleDelete', () => {
    it('deletes and returns confirmation', async () => {
      const result = await handleDelete(vault, audit, agentId, {
        namespace: 'my-app/dev/backend',
        key: 'OLD',
      })
      expect(result.content[0]!.text).toContain('Deleted')
      expect(vault.delete).toHaveBeenCalledWith(agentId, 'my-app/dev/backend', 'OLD', agentId)
    })
  })

  describe('handleList', () => {
    it('returns list of keys', async () => {
      const result = await handleList(vault, audit, agentId, { namespace: 'my-app/dev/backend' })
      expect(result.content[0]!.text).toContain('KEY_A')
      expect(result.content[0]!.text).toContain('KEY_B')
    })

    it('returns empty message when no keys', async () => {
      vi.mocked(vault.list).mockResolvedValue([])
      const result = await handleList(vault, audit, agentId, { namespace: 'my-app/dev/backend' })
      expect(result.content[0]!.text).toContain('No secrets')
    })
  })

  describe('handleExists', () => {
    it('returns exists=true', async () => {
      const result = await handleExists(vault, audit, agentId, { namespace: 'my-app/dev/backend', key: 'K' })
      expect(result.content[0]!.text).toContain('exists')
    })

    it('returns exists=false', async () => {
      vi.mocked(vault.exists).mockResolvedValue(false)
      const result = await handleExists(vault, audit, agentId, { namespace: 'my-app/dev/backend', key: 'K' })
      expect(result.content[0]!.text).toContain('does not exist')
    })
  })

  describe('handleCreateProject', () => {
    it('creates project and logs create permission', async () => {
      const result = await handleCreateProject(vault, audit, agentId, { name: 'ecommerce' })
      expect(result.content[0]!.text).toContain('created')
      expect(vault.createProject).toHaveBeenCalledWith(agentId, 'ecommerce', agentId)
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          tool: 'vault_create_project',
          namespace: 'ecommerce/*',
          permission: 'create',
          result: 'allowed',
        }),
      )
    })
  })
})
