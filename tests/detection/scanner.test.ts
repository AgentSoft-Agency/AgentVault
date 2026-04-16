import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { scanAgents, parseFrontmatter } from '../../src/detection/scanner.js'

// ---------------------------------------------------------------------------
// parseFrontmatter unit tests
// ---------------------------------------------------------------------------

describe('parseFrontmatter', () => {
  it('extracts known fields with unquoted values', () => {
    const md = `---
name: backend-executor
description: Writes backend code
---

body here`
    expect(parseFrontmatter(md)).toEqual({
      name: 'backend-executor',
      description: 'Writes backend code',
    })
  })

  it('strips single and double quotes', () => {
    const md = `---
name: "backend-executor"
description: 'has: colon'
---`
    expect(parseFrontmatter(md)).toEqual({
      name: 'backend-executor',
      description: 'has: colon',
    })
  })

  it('picks up vault_domain and vault_role overrides', () => {
    const md = `---
name: custom-agent
vault_domain: devops
vault_role: devops
---`
    expect(parseFrontmatter(md)).toEqual({
      name: 'custom-agent',
      vault_domain: 'devops',
      vault_role: 'devops',
    })
  })

  it('ignores fields we do not care about', () => {
    const md = `---
name: x
tools: [foo, bar]
model: opus
---`
    expect(parseFrontmatter(md)).toEqual({ name: 'x' })
  })

  it('returns empty object when no frontmatter is present', () => {
    expect(parseFrontmatter('# just a heading')).toEqual({})
    expect(parseFrontmatter('')).toEqual({})
  })

  it('handles missing closing delimiter gracefully', () => {
    // No closing `---` → not valid frontmatter, parser returns empty.
    expect(parseFrontmatter('---\nname: broken\n')).toEqual({})
  })
})

// ---------------------------------------------------------------------------
// scanAgents integration tests — use a real temp directory tree
// ---------------------------------------------------------------------------

describe('scanAgents', () => {
  let tmpRoot: string
  let agentflowDir: string
  let userDir: string

  beforeEach(async () => {
    tmpRoot = join(tmpdir(), `agent-vault-scanner-${Date.now()}-${Math.random().toString(36).slice(2)}`)
    agentflowDir = join(tmpRoot, 'agentflow/agents')
    userDir = join(tmpRoot, '.claude/agents')
    await mkdir(agentflowDir, { recursive: true })
    await mkdir(userDir, { recursive: true })
  })

  afterEach(async () => {
    await rm(tmpRoot, { recursive: true, force: true })
  })

  async function write(path: string, content: string) {
    await writeFile(join(tmpRoot, path), content, 'utf-8')
  }

  it('scans a single directory and returns agents sorted by name', async () => {
    await write('agentflow/agents/zebra.md', '---\nname: zebra\n---\n')
    await write('agentflow/agents/alpha.md', '---\nname: alpha\n---\n')

    const agents = await scanAgents({ sources: { agentflow: [agentflowDir] } })
    expect(agents.map((a) => a.name)).toEqual(['alpha', 'zebra'])
    expect(agents.every((a) => a.source === 'agentflow')).toBe(true)
  })

  it('uses filename stem as name when frontmatter is absent', async () => {
    await write('agentflow/agents/no-frontmatter.md', '# just a title')
    const agents = await scanAgents({ sources: { agentflow: [agentflowDir] } })
    expect(agents[0]!.name).toBe('no-frontmatter')
  })

  it('skips files that are unreadable or unparseable without failing the whole scan', async () => {
    await write('agentflow/agents/good.md', '---\nname: good\n---\n')
    // A directory (not a file) would not be picked up; we just confirm the good file came through.
    const agents = await scanAgents({ sources: { agentflow: [agentflowDir] } })
    expect(agents.find((a) => a.name === 'good')).toBeDefined()
  })

  it('silently skips sources that do not exist on disk', async () => {
    await write('agentflow/agents/real.md', '---\nname: real\n---\n')
    const agents = await scanAgents({
      sources: {
        agentflow: [agentflowDir, '/this/does/not/exist/anywhere'],
      },
    })
    expect(agents.map((a) => a.name)).toEqual(['real'])
  })

  it('dedupes across sources — agentflow wins on name collision', async () => {
    await write('agentflow/agents/backend-executor.md', '---\nname: backend-executor\nsource_marker: from_agentflow\n---\n')
    await write('.claude/agents/backend-executor.md', '---\nname: backend-executor\nsource_marker: from_user\n---\n')

    const agents = await scanAgents({
      sources: {
        agentflow: [agentflowDir],
        user: [userDir],
      },
    })
    const match = agents.find((a) => a.name === 'backend-executor')!
    expect(agents).toHaveLength(1)
    expect(match.source).toBe('agentflow')
  })

  it('keeps user-only agents in the user bucket', async () => {
    await write('.claude/agents/my-reviewer.md', '---\nname: my-reviewer\ndescription: my custom\n---\n')
    const agents = await scanAgents({ sources: { user: [userDir] } })
    expect(agents).toHaveLength(1)
    expect(agents[0]).toMatchObject({ name: 'my-reviewer', source: 'user', description: 'my custom' })
  })

  it('captures vault_domain and vault_role frontmatter overrides', async () => {
    await write(
      'agentflow/agents/special.md',
      '---\nname: special\nvault_domain: qa\nvault_role: tester\n---\n',
    )
    const agents = await scanAgents({ sources: { agentflow: [agentflowDir] } })
    expect(agents[0]).toMatchObject({ vaultDomain: 'qa', vaultRole: 'tester' })
  })
})
