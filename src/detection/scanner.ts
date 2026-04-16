import { readFile } from 'node:fs/promises'
import { readdir } from 'node:fs/promises'
import { resolve, join } from 'node:path'

/**
 * One detected agent, regardless of source.
 */
export interface DetectedAgent {
  /** Agent name (from frontmatter `name` field or filename stem if absent). */
  name: string
  /** Absolute path to the source .md file. */
  sourcePath: string
  /** Category used by the setup wizard to decide auto-register vs prompt. */
  source: 'agentflow' | 'user'
  /** Optional frontmatter fields used for vault overrides. */
  description?: string
  vaultDomain?: string
  vaultRole?: string
}

export interface ScanOptions {
  /** Directories to scan. Missing directories are silently skipped. */
  sources: {
    agentflow?: string[]
    user?: string[]
  }
}

/**
 * Scan configured directories for agent .md files and return a deduplicated list.
 *
 * Dedup key: agent name. If the same agent name appears in both agentflow and user
 * sources, the agentflow entry wins — agentflow is the system-of-record for the
 * team's canonical agent roster.
 */
export async function scanAgents(options: ScanOptions): Promise<DetectedAgent[]> {
  const byName = new Map<string, DetectedAgent>()

  // User sources first so agentflow can overwrite on name collision.
  for (const dir of options.sources.user ?? []) {
    for (const agent of await scanDirectory(dir, 'user')) {
      if (!byName.has(agent.name)) byName.set(agent.name, agent)
    }
  }
  for (const dir of options.sources.agentflow ?? []) {
    for (const agent of await scanDirectory(dir, 'agentflow')) {
      // agentflow wins on collision — always overwrite.
      byName.set(agent.name, agent)
    }
  }

  return Array.from(byName.values()).sort((a, b) => a.name.localeCompare(b.name))
}

async function scanDirectory(
  dir: string,
  source: DetectedAgent['source'],
): Promise<DetectedAgent[]> {
  let entries: string[]
  try {
    const items = await readdir(dir, { withFileTypes: true })
    entries = items.filter((d) => d.isFile() && d.name.endsWith('.md')).map((d) => d.name)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw err
  }

  const agents: DetectedAgent[] = []
  for (const filename of entries) {
    const sourcePath = resolve(join(dir, filename))
    try {
      const content = await readFile(sourcePath, 'utf-8')
      const parsed = parseFrontmatter(content)
      const stem = filename.replace(/\.md$/, '')
      agents.push({
        name: parsed.name ?? stem,
        sourcePath,
        source,
        description: parsed.description,
        vaultDomain: parsed.vault_domain,
        vaultRole: parsed.vault_role,
      })
    } catch {
      // Unreadable file — skip silently. A detect CLI could surface these as warnings.
    }
  }
  return agents
}

/**
 * Minimal YAML frontmatter extraction — handles the subset we care about:
 *   - `key: value` on a single line
 *   - unquoted or single/double-quoted values
 *   - no nesting, no lists, no multi-line strings
 *
 * Using a real YAML parser here would work too, but the field set is small and
 * bringing `yaml` in as a dep on a hot path (setup + detect scan thousands of files
 * in some layouts) is overkill.
 */
interface ParsedFrontmatter {
  name?: string
  description?: string
  vault_domain?: string
  vault_role?: string
}

export function parseFrontmatter(content: string): ParsedFrontmatter {
  const match = content.match(/^---\s*\n([\s\S]*?)\n---\s*(\n|$)/)
  if (!match) return {}

  const result: ParsedFrontmatter = {}
  const lines = match[1]!.split('\n')
  const wanted = new Set(['name', 'description', 'vault_domain', 'vault_role'])

  for (const line of lines) {
    const kv = line.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(.*)$/)
    if (!kv) continue
    const key = kv[1]!
    if (!wanted.has(key)) continue
    let value = kv[2]!.trim()
    // Strip matching wrapping quotes.
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1)
    }
    if (value.length > 0) {
      result[key as keyof ParsedFrontmatter] = value
    }
  }
  return result
}

/**
 * Resolve the default scan sources given the current working directory and home dir.
 * Accepts overrides via the `--scan` flag or by passing explicit arrays.
 */
export function defaultScanSources(cwd: string, home: string): ScanOptions['sources'] {
  return {
    agentflow: [join(cwd, 'agentflow/agents')],
    user: [join(cwd, '.claude/agents'), join(home, '.claude/agents')],
  }
}
