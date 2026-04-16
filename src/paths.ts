import { homedir } from 'node:os'
import { resolve, join } from 'node:path'
import { access } from 'node:fs/promises'

/**
 * Path resolution for agent-vault config + state files.
 *
 * Design: Infisical identities and workspaces are organization-level, so the
 * vault's credentials + roster + ACL belong together at a user-scoped location
 * shared across every project directory that wants vault access. The XDG Base
 * Directory Spec (https://specifications.freedesktop.org/basedir-spec/) gives us
 * a portable convention: `$XDG_CONFIG_HOME/agent-vault` or `~/.config/agent-vault`.
 *
 * For backward compatibility with v0.1.0–v0.5.0 users who already have a
 * `vault-config.yaml` sitting next to their project, we detect and prefer that
 * location before falling back to the user-scoped default. Explicit wins:
 * `VAULT_CONFIG_PATH` overrides both.
 */

/**
 * The user-scoped default config directory. Honors XDG_CONFIG_HOME; falls back
 * to ~/.config/agent-vault on Unix-like systems.
 */
export function defaultConfigDir(): string {
  const xdg = process.env.XDG_CONFIG_HOME
  if (xdg) return join(xdg, 'agent-vault')
  return join(homedir(), '.config', 'agent-vault')
}

/** Default user-scoped path for vault-config.yaml. */
export function defaultConfigPath(): string {
  return join(defaultConfigDir(), 'vault-config.yaml')
}

/**
 * Resolve the active vault-config.yaml for read operations.
 *
 * Order:
 *   1. `VAULT_CONFIG_PATH` env var (explicit override — always wins)
 *   2. `./vault-config.yaml` in the current directory (backward compat — v0.5.0
 *      and older default; users who set up there keep working)
 *   3. `~/.config/agent-vault/vault-config.yaml` (v0.6.0 default)
 *
 * Throws with a clear diagnostic if none of the three exist — so users running
 * a tool against an unconfigured vault get a helpful pointer rather than a
 * generic ENOENT.
 */
export async function resolveConfigPath(cwd: string = process.cwd()): Promise<string> {
  if (process.env.VAULT_CONFIG_PATH) {
    return resolve(process.env.VAULT_CONFIG_PATH)
  }

  const projectLocal = resolve(cwd, 'vault-config.yaml')
  if (await exists(projectLocal)) return projectLocal

  const userScoped = defaultConfigPath()
  if (await exists(userScoped)) return userScoped

  throw new Error(
    `No vault-config.yaml found. Looked in:\n` +
      `  1. VAULT_CONFIG_PATH env (unset)\n` +
      `  2. ${projectLocal}\n` +
      `  3. ${userScoped}\n` +
      `Run \`agent-vault setup\` to create one.`,
  )
}

/**
 * Determine the target directory for `setup` to write files into.
 *   - `--project-scope` flag → current working directory (v0.5.0 behavior)
 *   - `VAULT_CONFIG_PATH` env set → its parent directory
 *   - otherwise → defaultConfigDir() (user-scoped)
 */
export function setupTargetDir(cwd: string = process.cwd(), projectScope = false): string {
  if (projectScope) return resolve(cwd)
  if (process.env.VAULT_CONFIG_PATH) {
    const explicit = resolve(process.env.VAULT_CONFIG_PATH)
    // Use the parent dir (VAULT_CONFIG_PATH points to a file).
    return resolve(explicit, '..')
  }
  return defaultConfigDir()
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}
