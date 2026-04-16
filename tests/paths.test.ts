import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir, homedir } from 'node:os'
import { join } from 'node:path'
import {
  defaultConfigDir,
  defaultConfigPath,
  resolveConfigPath,
  setupTargetDir,
} from '../src/paths.js'

// ---------------------------------------------------------------------------
// Helpers — each test controls its own env sandbox
// ---------------------------------------------------------------------------

const ORIG_ENV = {
  VAULT_CONFIG_PATH: process.env.VAULT_CONFIG_PATH,
  XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
}

function clearEnv() {
  delete process.env.VAULT_CONFIG_PATH
  delete process.env.XDG_CONFIG_HOME
}

function restoreEnv() {
  if (ORIG_ENV.VAULT_CONFIG_PATH === undefined) delete process.env.VAULT_CONFIG_PATH
  else process.env.VAULT_CONFIG_PATH = ORIG_ENV.VAULT_CONFIG_PATH
  if (ORIG_ENV.XDG_CONFIG_HOME === undefined) delete process.env.XDG_CONFIG_HOME
  else process.env.XDG_CONFIG_HOME = ORIG_ENV.XDG_CONFIG_HOME
}

describe('defaultConfigDir', () => {
  beforeEach(() => clearEnv())
  afterEach(() => restoreEnv())

  it('returns ~/.config/agent-vault when XDG_CONFIG_HOME is not set', () => {
    expect(defaultConfigDir()).toBe(join(homedir(), '.config', 'agent-vault'))
  })

  it('honors XDG_CONFIG_HOME when set', () => {
    process.env.XDG_CONFIG_HOME = '/custom/xdg'
    expect(defaultConfigDir()).toBe('/custom/xdg/agent-vault')
  })
})

describe('defaultConfigPath', () => {
  beforeEach(() => clearEnv())
  afterEach(() => restoreEnv())

  it('returns the config.yaml inside the default dir', () => {
    expect(defaultConfigPath()).toBe(join(homedir(), '.config', 'agent-vault', 'vault-config.yaml'))
  })
})

// ---------------------------------------------------------------------------
// resolveConfigPath — exercises full precedence order
// ---------------------------------------------------------------------------

describe('resolveConfigPath', () => {
  let tmpCwd: string
  let tmpXdg: string

  beforeEach(async () => {
    clearEnv()
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`
    tmpCwd = join(tmpdir(), `av-cwd-${suffix}`)
    tmpXdg = join(tmpdir(), `av-xdg-${suffix}`)
    await mkdir(tmpCwd, { recursive: true })
    await mkdir(tmpXdg, { recursive: true })
  })

  afterEach(async () => {
    restoreEnv()
    await rm(tmpCwd, { recursive: true, force: true })
    await rm(tmpXdg, { recursive: true, force: true })
  })

  it('wins with VAULT_CONFIG_PATH when set, regardless of other files', async () => {
    const explicit = join(tmpCwd, 'custom.yaml')
    process.env.VAULT_CONFIG_PATH = explicit
    // Even if a project-local one exists, explicit wins
    await writeFile(join(tmpCwd, 'vault-config.yaml'), 'x', 'utf-8')
    expect(await resolveConfigPath(tmpCwd)).toBe(explicit)
  })

  it('prefers ./vault-config.yaml (project-scoped backward compat) over user-scoped', async () => {
    const projectLocal = join(tmpCwd, 'vault-config.yaml')
    await writeFile(projectLocal, 'x', 'utf-8')
    // Point XDG at a dir with a config too to make the contrast explicit
    process.env.XDG_CONFIG_HOME = tmpXdg
    await mkdir(join(tmpXdg, 'agent-vault'), { recursive: true })
    await writeFile(join(tmpXdg, 'agent-vault', 'vault-config.yaml'), 'x', 'utf-8')

    expect(await resolveConfigPath(tmpCwd)).toBe(projectLocal)
  })

  it('falls back to user-scoped default when no project-local exists', async () => {
    process.env.XDG_CONFIG_HOME = tmpXdg
    const userScoped = join(tmpXdg, 'agent-vault', 'vault-config.yaml')
    await mkdir(join(tmpXdg, 'agent-vault'), { recursive: true })
    await writeFile(userScoped, 'x', 'utf-8')

    expect(await resolveConfigPath(tmpCwd)).toBe(userScoped)
  })

  it('throws with helpful message when no config exists anywhere', async () => {
    // All three sources absent. XDG set but no file under it.
    process.env.XDG_CONFIG_HOME = tmpXdg
    await expect(resolveConfigPath(tmpCwd)).rejects.toThrow(/No vault-config.yaml found/)
  })
})

// ---------------------------------------------------------------------------
// setupTargetDir
// ---------------------------------------------------------------------------

describe('setupTargetDir', () => {
  beforeEach(() => clearEnv())
  afterEach(() => restoreEnv())

  it('returns cwd when projectScope is true', () => {
    expect(setupTargetDir('/some/cwd', true)).toBe('/some/cwd')
  })

  it('returns parent of VAULT_CONFIG_PATH when set', () => {
    process.env.VAULT_CONFIG_PATH = '/custom/dir/vault-config.yaml'
    expect(setupTargetDir('/some/cwd', false)).toBe('/custom/dir')
  })

  it('returns default user-scoped dir otherwise', () => {
    process.env.XDG_CONFIG_HOME = '/xdg'
    expect(setupTargetDir('/some/cwd', false)).toBe('/xdg/agent-vault')
  })
})
