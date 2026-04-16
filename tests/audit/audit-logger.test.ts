import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AuditLogger } from '../../src/audit/audit-logger.js'

describe('AuditLogger', () => {
  let logPath: string

  beforeEach(() => {
    logPath = join(tmpdir(), `audit-test-${Date.now()}-${Math.random().toString(36).slice(2)}.jsonl`)
  })

  afterEach(async () => {
    await rm(logPath, { force: true })
  })

  it('is a no-op when path is null', async () => {
    const logger = new AuditLogger(null)
    await logger.log({
      sessionAgent: 'x',
      claimedAgent: 'x',
      tool: 'vault_get',
      result: 'allowed',
    })
    // No file is written — nothing to assert other than no throw.
  })

  it('appends a single JSONL record with timestamp injected', async () => {
    const logger = new AuditLogger(logPath)
    await logger.log({
      sessionAgent: 'devops-engineer',
      claimedAgent: 'backend-executor',
      tool: 'vault_get',
      namespace: 'ecommerce/dev/backend',
      key: 'DB_URL',
      permission: 'read',
      result: 'allowed',
    })

    const content = await readFile(logPath, 'utf-8')
    const lines = content.trim().split('\n')
    expect(lines).toHaveLength(1)

    const record = JSON.parse(lines[0]!)
    expect(record).toMatchObject({
      sessionAgent: 'devops-engineer',
      claimedAgent: 'backend-executor',
      tool: 'vault_get',
      namespace: 'ecommerce/dev/backend',
      key: 'DB_URL',
      permission: 'read',
      result: 'allowed',
    })
    expect(record.ts).toMatch(/^\d{4}-\d{2}-\d{2}T/)
  })

  it('appends multiple records as separate lines', async () => {
    const logger = new AuditLogger(logPath)
    await logger.log({ sessionAgent: 'a', claimedAgent: 'a', tool: 'vault_get', result: 'allowed' })
    await logger.log({ sessionAgent: 'a', claimedAgent: 'b', tool: 'vault_set', result: 'denied', reason: 'tool' })
    await logger.log({ sessionAgent: 'a', claimedAgent: 'a', tool: 'vault_list', result: 'error', reason: 'network' })

    const lines = (await readFile(logPath, 'utf-8')).trim().split('\n')
    expect(lines).toHaveLength(3)
    expect(JSON.parse(lines[0]!).tool).toBe('vault_get')
    expect(JSON.parse(lines[1]!).result).toBe('denied')
    expect(JSON.parse(lines[2]!).reason).toBe('network')
  })

  it('swallows write errors silently so audit never blocks vault operations', async () => {
    // Point the logger at a path that can't be created (nested under a file, not a dir).
    const impossiblePath = join(logPath, 'cannot', 'exist.jsonl')
    const logger = new AuditLogger(impossiblePath)
    // Must not throw.
    await expect(
      logger.log({ sessionAgent: 'x', claimedAgent: 'x', tool: 'vault_get', result: 'allowed' }),
    ).resolves.toBeUndefined()
  })
})
