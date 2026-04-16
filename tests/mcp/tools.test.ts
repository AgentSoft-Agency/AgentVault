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
  return { log: vi.fn().mockResolvedValue(undefined) } as unknown as AuditLogger
}

// v0.7.0 model: handlers take (vault, audit, defaultAgent, params). The `agent`
// param is required on every call — handlers fall back to defaultAgent when missing.
describe('Tool Handlers (v0.7.0 per-call identity)', () => {
  let vault: Vault
  let audit: AuditLogger

  beforeEach(() => {
    vault = createMockVault()
    audit = createMockAudit()
  })

  // ---------------------------------------------------------------------------
  // Identity resolution
  // ---------------------------------------------------------------------------

  describe('agent identity resolution', () => {
    it('uses the agent param when provided', async () => {
      await handleGet(vault, audit, null, {
        namespace: 'my-app/dev/backend',
        key: 'K',
        agent: 'backend-executor',
      })
      expect(vault.get).toHaveBeenCalledWith('backend-executor', 'my-app/dev/backend', 'K')
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({ agent: 'backend-executor', defaultAgent: null }),
      )
    })

    it('falls back to defaultAgent when agent param is absent', async () => {
      await handleGet(vault, audit, 'default-bob', { namespace: 'my-app/dev/backend', key: 'K' })
      expect(vault.get).toHaveBeenCalledWith('default-bob', 'my-app/dev/backend', 'K')
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({ agent: 'default-bob', defaultAgent: 'default-bob' }),
      )
    })

    it('prefers agent param over defaultAgent', async () => {
      await handleGet(vault, audit, 'default-bob', {
        namespace: 'my-app/dev/backend',
        key: 'K',
        agent: 'override-alice',
      })
      expect(vault.get).toHaveBeenCalledWith('override-alice', 'my-app/dev/backend', 'K')
    })

    it('denies + logs when neither agent param nor defaultAgent is set', async () => {
      const result = await handleGet(vault, audit, null, { namespace: 'my-app/dev/backend', key: 'K' })
      expect(result.isError).toBe(true)
      expect(result.content[0]!.text).toContain('No agent identity')
      expect(vault.get).not.toHaveBeenCalled()
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({ agent: '(none)', result: 'denied' }),
      )
    })

    it('treats empty-string agent param as absent', async () => {
      await handleGet(vault, audit, 'default-bob', {
        namespace: 'my-app/dev/backend',
        key: 'K',
        agent: '   ',
      })
      expect(vault.get).toHaveBeenCalledWith('default-bob', 'my-app/dev/backend', 'K')
    })
  })

  // ---------------------------------------------------------------------------
  // handleGet
  // ---------------------------------------------------------------------------

  describe('handleGet', () => {
    it('returns secret + metadata, logs allowed', async () => {
      const result = await handleGet(vault, audit, 'a', { namespace: 'my-app/dev/backend', key: 'STRIPE' })
      expect(result.content[0]!.text).toContain('my-secret')
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({ tool: 'vault_get', result: 'allowed' }),
      )
    })

    it('returns not-found for null', async () => {
      vi.mocked(vault.get).mockResolvedValue(null)
      const result = await handleGet(vault, audit, 'a', { namespace: 'my-app/dev/backend', key: 'X' })
      expect(result.content[0]!.text).toContain('not found')
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({ reason: 'not_found', result: 'allowed' }),
      )
    })

    it('logs denial on Access denied error', async () => {
      vi.mocked(vault.get).mockRejectedValue(new Error('Access denied: agent "x" cannot read'))
      const result = await handleGet(vault, audit, 'x', { namespace: 'my-app/dev/frontend', key: 'K' })
      expect(result.isError).toBe(true)
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({ tool: 'vault_get', result: 'denied' }),
      )
    })
  })

  // ---------------------------------------------------------------------------
  // handleSet
  // ---------------------------------------------------------------------------

  describe('handleSet', () => {
    it('writes with metadata', async () => {
      await handleSet(vault, audit, 'a', {
        namespace: 'my-app/dev/backend',
        key: 'NEW',
        value: 'v',
        metadata: { description: 'test' },
      })
      expect(vault.set).toHaveBeenCalledWith('a', 'my-app/dev/backend', 'NEW', 'v', { description: 'test' })
    })

    it('passes agent param through to vault.set', async () => {
      await handleSet(vault, audit, null, {
        namespace: 'my-app/dev/backend',
        key: 'K',
        value: 'v',
        agent: 'subagent-x',
      })
      expect(vault.set).toHaveBeenCalledWith('subagent-x', 'my-app/dev/backend', 'K', 'v', undefined)
    })
  })

  // ---------------------------------------------------------------------------
  // Tool-level ACL
  // ---------------------------------------------------------------------------

  describe('tool-level ACL', () => {
    it('denies when isToolAllowed is false, logs denial', async () => {
      const restrictedVault = createMockVault(false)
      const result = await handleSet(restrictedVault, audit, 'auditor', {
        namespace: 'my-app/dev/shared',
        key: 'K',
        value: 'v',
      })
      expect(result.isError).toBe(true)
      expect(restrictedVault.set).not.toHaveBeenCalled()
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({ tool: 'vault_set', result: 'denied', agent: 'auditor' }),
      )
    })

    it('checks effective agent (resolved from param + default)', async () => {
      await handleList(vault, audit, 'default-bob', {
        namespace: 'my-app/dev/backend',
        agent: 'auditor',
      })
      expect(vault.isToolAllowed).toHaveBeenCalledWith('auditor', 'vault_list')
    })
  })

  // ---------------------------------------------------------------------------
  // Other handlers
  // ---------------------------------------------------------------------------

  describe('handleDelete', () => {
    it('deletes via vault', async () => {
      await handleDelete(vault, audit, 'a', { namespace: 'my-app/dev/backend', key: 'OLD' })
      expect(vault.delete).toHaveBeenCalledWith('a', 'my-app/dev/backend', 'OLD')
    })
  })

  describe('handleList', () => {
    it('returns keys', async () => {
      const result = await handleList(vault, audit, 'a', { namespace: 'my-app/dev/backend' })
      expect(result.content[0]!.text).toContain('KEY_A')
    })

    it('returns empty message when no keys', async () => {
      vi.mocked(vault.list).mockResolvedValue([])
      const result = await handleList(vault, audit, 'a', { namespace: 'my-app/dev/backend' })
      expect(result.content[0]!.text).toContain('No secrets')
    })
  })

  describe('handleExists', () => {
    it('returns exists=true', async () => {
      const result = await handleExists(vault, audit, 'a', { namespace: 'my-app/dev/backend', key: 'K' })
      expect(result.content[0]!.text).toContain('exists')
    })

    it('returns exists=false', async () => {
      vi.mocked(vault.exists).mockResolvedValue(false)
      const result = await handleExists(vault, audit, 'a', { namespace: 'my-app/dev/backend', key: 'K' })
      expect(result.content[0]!.text).toContain('does not exist')
    })
  })

  describe('handleCreateProject', () => {
    it('creates project and logs create permission', async () => {
      const result = await handleCreateProject(vault, audit, 'a', { name: 'ecommerce' })
      expect(result.content[0]!.text).toContain('created')
      expect(vault.createProject).toHaveBeenCalledWith('a', 'ecommerce')
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          tool: 'vault_create_project',
          namespace: 'ecommerce/*',
          permission: 'create',
        }),
      )
    })
  })
})
