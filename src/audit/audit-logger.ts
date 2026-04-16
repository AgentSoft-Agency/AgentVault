import { appendFile } from 'node:fs/promises'
import type { AuditEvent } from '../types.js'

/**
 * Append-only audit trail. Each invocation of a vault_* tool emits one event,
 * serialized as a single JSON line. Intentionally minimal: no rotation, no
 * structured rich logging — it exists so you can `jq` the file later to trace
 * who claimed to do what in an in-session multi-agent workflow.
 *
 * When `path` is null the logger becomes a no-op. Useful for test isolation
 * and when the user doesn't want a persistent file.
 */
export class AuditLogger {
  private readonly path: string | null

  constructor(path: string | null) {
    this.path = path
  }

  async log(event: Omit<AuditEvent, 'ts'>): Promise<void> {
    if (!this.path) return
    const full: AuditEvent = { ts: new Date().toISOString(), ...event }
    try {
      await appendFile(this.path, JSON.stringify(full) + '\n', 'utf-8')
    } catch {
      // Audit failures must never block a secret operation. Swallow silently;
      // operators can detect this via filesystem-level checks (disk full, perms).
    }
  }
}
