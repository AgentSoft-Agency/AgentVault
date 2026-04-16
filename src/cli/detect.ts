import { homedir } from 'node:os'
import { scanAgents, defaultScanSources } from '../detection/scanner.js'
import { resolveAgentflowAssignment } from '../detection/agentflow-conventions.js'

/**
 * `agent-vault detect` — scan configured directories and print what was found,
 * including the (domain, role) assignment that setup or add-agent would use
 * automatically for each agentflow agent.
 *
 * Read-only: no Infisical calls, no files written. Safe to run anywhere.
 */
export async function runDetect(args: string[]): Promise<void> {
  // --scan <dir> can be passed multiple times to add additional directories.
  const extraScan: string[] = []
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--scan' && args[i + 1]) {
      extraScan.push(args[i + 1]!)
      i++
    }
  }

  const defaults = defaultScanSources(process.cwd(), homedir())
  const sources = {
    agentflow: defaults.agentflow,
    user: [...(defaults.user ?? []), ...extraScan],
  }

  const agents = await scanAgents({ sources })

  const agentflow = agents.filter((a) => a.source === 'agentflow')
  const user = agents.filter((a) => a.source === 'user')

  console.log('')
  console.log('agent-vault detect')
  console.log('==================')
  console.log('')
  console.log(`Scanned:`)
  for (const dir of sources.agentflow ?? []) console.log(`  agentflow → ${dir}`)
  for (const dir of sources.user ?? []) console.log(`  user      → ${dir}`)
  console.log('')

  if (agentflow.length === 0 && user.length === 0) {
    console.log('No agents found. Nothing to register.')
    return
  }

  if (agentflow.length > 0) {
    console.log(`agentflow agents (auto-registered by convention): ${agentflow.length}`)
    console.log('')
    for (const agent of agentflow) {
      const assignment = resolveAgentflowAssignment(agent)
      const label = assignment
        ? `[${assignment.domain}, ${assignment.role}]`
        : '[ UNMAPPED — convention did not match; needs manual role ]'
      console.log(`  ${pad(agent.name, 30)} ${label}`)
    }
    console.log('')
  }

  if (user.length > 0) {
    console.log(`user agents (require interactive selection): ${user.length}`)
    console.log('')
    for (const agent of user) {
      console.log(`  ${pad(agent.name, 30)} ${agent.description ? `— ${trim(agent.description, 60)}` : ''}`)
    }
    console.log('')
  }

  console.log('To register: `agent-vault setup` (interactive) or `agent-vault add-agent <name> --domain <d> --role <r>`')
}

function pad(s: string, width: number): string {
  return s.length >= width ? s : s + ' '.repeat(width - s.length)
}

function trim(s: string, max: number): string {
  return s.length <= max ? s : s.slice(0, max - 1) + '…'
}
