import { BUILTIN_ROLES, isBuiltinRole } from '../acl/roles.js'
import { loadContext } from './admin-ops.js'
import type { RoleDefinition } from '../types.js'

/**
 * `agent-vault roles list` — enumerate built-in and custom roles.
 * `agent-vault roles show <name>` — dump a role's full definition.
 *
 * Both are read-only; load vault-acl.yaml if present to surface user-defined
 * roles, but fall back to built-ins only if no config exists.
 */
export async function runRoles(argv: string[]): Promise<void> {
  const subcommand = argv[0]
  if (subcommand === 'list') {
    await listRoles()
  } else if (subcommand === 'show') {
    const name = argv[1]
    if (!name) {
      console.error('Usage: agent-vault roles show <name>')
      process.exit(1)
    }
    await showRole(name)
  } else {
    console.error('Usage: agent-vault roles list | agent-vault roles show <name>')
    process.exit(1)
  }
}

async function loadEffectiveRoles(): Promise<{ builtIn: Record<string, RoleDefinition>; custom: Record<string, RoleDefinition> }> {
  try {
    const ctx = await loadContext()
    const custom: Record<string, RoleDefinition> = {}
    if (ctx.acl.roles) {
      for (const [name, def] of Object.entries(ctx.acl.roles)) {
        custom[name] = def
      }
    }
    return { builtIn: BUILTIN_ROLES, custom }
  } catch {
    // No config loaded — fine for `roles list` to just show built-ins.
    return { builtIn: BUILTIN_ROLES, custom: {} }
  }
}

async function listRoles(): Promise<void> {
  const { builtIn, custom } = await loadEffectiveRoles()

  console.log('')
  console.log('Built-in roles:')
  for (const [name, def] of Object.entries(builtIn)) {
    const override = isBuiltinRole(name) && custom[name] ? ' (OVERRIDDEN by vault-acl.yaml)' : ''
    console.log(`  ${pad(name, 16)} ${summarize(def)}${override}`)
  }

  const customNames = Object.keys(custom).filter((n) => !isBuiltinRole(n))
  if (customNames.length > 0) {
    console.log('')
    console.log('Custom roles (from vault-acl.yaml):')
    for (const name of customNames) {
      console.log(`  ${pad(name, 16)} ${summarize(custom[name]!)}`)
    }
  }
  console.log('')
}

async function showRole(name: string): Promise<void> {
  const { builtIn, custom } = await loadEffectiveRoles()

  // Custom wins over built-in — same resolution order as AclEngine.
  const def = custom[name] ?? builtIn[name]
  if (!def) {
    console.error(`Unknown role "${name}". Available: ${[...Object.keys(builtIn), ...Object.keys(custom)].join(', ')}`)
    process.exit(1)
  }

  const origin = custom[name]
    ? isBuiltinRole(name)
      ? 'custom (overrides built-in)'
      : 'custom'
    : 'built-in'

  console.log('')
  console.log(`Role: ${name} (${origin})`)
  console.log('')

  if (def.access && def.access.length > 0) {
    console.log('Access rules:')
    for (const rule of def.access) {
      console.log(`  ${pad(rule.namespace, 32)} [${rule.permissions.join(', ')}]`)
    }
    console.log('')
  } else {
    console.log('Access rules: (none)')
    console.log('')
  }

  if (def.overrides && def.overrides.length > 0) {
    console.log('Overrides:')
    for (const rule of def.overrides) {
      console.log(`  ${pad(rule.namespace, 32)} [${rule.permissions.join(', ')}]`)
    }
    console.log('')
  } else {
    console.log('Overrides: (none)')
    console.log('')
  }

  if (def.tools === null || def.tools === undefined) {
    console.log('Tools: unrestricted (all tools allowed)')
  } else {
    console.log(`Tools: ${def.tools.join(', ')}`)
  }
  console.log('')
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function pad(s: string, n: number): string {
  return s.length >= n ? s : s + ' '.repeat(n - s.length)
}

function summarize(def: RoleDefinition): string {
  const parts: string[] = []
  const accessCount = def.access?.length ?? 0
  const overrideCount = def.overrides?.length ?? 0
  if (accessCount > 0) parts.push(`${accessCount} access rule${accessCount === 1 ? '' : 's'}`)
  if (overrideCount > 0) parts.push(`${overrideCount} override${overrideCount === 1 ? '' : 's'}`)
  if (def.tools === null || def.tools === undefined) parts.push('all tools')
  else parts.push(`${def.tools.length} tools`)
  return parts.length > 0 ? `(${parts.join(', ')})` : ''
}
