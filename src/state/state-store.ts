import { readFile, writeFile } from 'node:fs/promises'
import type { VaultState } from '../types.js'

/**
 * Persists runtime state — specifically the project → workspace identifier map.
 * Loaded on MCP startup, mutated when vault_create_project runs, saved after each mutation.
 *
 * Kept separate from vault-config.yaml so that human-managed config stays immutable while
 * agent-created state (new workspaces) can be written without hand-editing the config.
 */
export class StateStore {
  private state: VaultState
  private readonly statePath: string

  constructor(statePath: string, initialState: VaultState = { workspaces: {} }) {
    this.statePath = statePath
    this.state = initialState
  }

  static async load(statePath: string): Promise<StateStore> {
    try {
      const content = await readFile(statePath, 'utf-8')
      const parsed = JSON.parse(content) as VaultState
      // Basic shape guard — treat malformed state as fatal rather than silently resetting.
      if (!parsed || typeof parsed !== 'object' || typeof parsed.workspaces !== 'object') {
        throw new Error(`Invalid vault-state.json at ${statePath}: missing "workspaces" object`)
      }
      return new StateStore(statePath, parsed)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        // First run — empty state, file gets created on first save.
        return new StateStore(statePath)
      }
      throw err
    }
  }

  getWorkspaceId(project: string): string | undefined {
    return this.state.workspaces[project]
  }

  listProjects(): string[] {
    return Object.keys(this.state.workspaces)
  }

  async setWorkspace(project: string, workspaceId: string): Promise<void> {
    this.state.workspaces[project] = workspaceId
    await this.save()
  }

  async save(): Promise<void> {
    await writeFile(this.statePath, JSON.stringify(this.state, null, 2), 'utf-8')
  }

  /** Test helper — exposes internal state for assertions. */
  snapshot(): VaultState {
    return { workspaces: { ...this.state.workspaces } }
  }
}
