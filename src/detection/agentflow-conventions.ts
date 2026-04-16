import type { DetectedAgent } from './scanner.js'

/**
 * Suggested (domain, role) assignment for an agentflow agent, derived from its name.
 * Callers use this only for agents with `source: 'agentflow'`; user agents always
 * need interactive selection.
 *
 * Resolution order inside one agent:
 *   1. Frontmatter override (vault_domain / vault_role) wins over convention.
 *   2. Name-based convention is consulted for the missing half.
 *   3. If neither resolves, returns null so the caller can prompt or skip.
 */
export interface Assignment {
  domain: string
  role: string
}

/**
 * Name-pattern rules. Checked in order — first match wins.
 * Patterns are lowercase substrings compared against the agent's name.
 */
interface NameRule {
  match: (name: string) => boolean
  domain: string
  role: string
}

// Explicit name-based mappings for cross-cutting and special roles.
// These take precedence over pattern rules below.
const NAME_MAP: Record<string, Assignment> = {
  'ux-ui-designer': { domain: 'shared', role: 'shared-reader' },
  'software-architect': { domain: 'shared', role: 'shared-reader' },
  'data-architect': { domain: 'shared', role: 'shared-reader' },
  'project-manager': { domain: 'shared', role: 'shared-reader' },
  'business-analyst': { domain: 'shared', role: 'shared-reader' },
  auditor: { domain: 'shared', role: 'auditor' },
}

// Pattern rules, evaluated after NAME_MAP misses.
const NAME_RULES: NameRule[] = [
  // Auditors — any agent whose name starts with "audit-" or ends with "-auditor".
  { match: (n) => n.startsWith('audit-') || n.endsWith('-auditor'), domain: 'shared', role: 'auditor' },

  // Architect/analyst sub-agents: ba-* (business-analyst), da-* (data-architect),
  // sa-* (software-architect), ux-* (ux-ui-designer) → shared-reader.
  // They read across domains but don't write.
  {
    match: (n) => /^(ba|da|sa|ux)-/.test(n),
    domain: 'shared',
    role: 'shared-reader',
  },

  // Devops — both planner and executor get the `devops` role (cross-env perms).
  { match: (n) => n.startsWith('devops-'), domain: 'devops', role: 'devops' },

  // QA planner → planner role in qa domain.
  { match: (n) => n === 'qa-planner', domain: 'qa', role: 'planner' },

  // QA testers (qa-e2e-*, qa-api, qa-unit-integration, qa-orchestrator) → tester role.
  { match: (n) => n.startsWith('qa-'), domain: 'qa', role: 'tester' },

  // Standard {domain}-{kind} pattern for backend/frontend/mobile.
  { match: (n) => n.startsWith('backend-planner'), domain: 'backend', role: 'planner' },
  { match: (n) => n.startsWith('backend-executor'), domain: 'backend', role: 'worker' },
  { match: (n) => n.startsWith('backend-tester'), domain: 'backend', role: 'tester' },
  { match: (n) => n.startsWith('backend-'), domain: 'backend', role: 'worker' },

  { match: (n) => n.startsWith('frontend-planner'), domain: 'frontend', role: 'planner' },
  { match: (n) => n.startsWith('frontend-executor'), domain: 'frontend', role: 'worker' },
  { match: (n) => n.startsWith('frontend-tester'), domain: 'frontend', role: 'tester' },
  { match: (n) => n.startsWith('frontend-'), domain: 'frontend', role: 'worker' },

  { match: (n) => n.startsWith('mobile-planner'), domain: 'mobile', role: 'planner' },
  { match: (n) => n.startsWith('mobile-executor'), domain: 'mobile', role: 'worker' },
  { match: (n) => n.startsWith('mobile-tester'), domain: 'mobile', role: 'tester' },
  { match: (n) => n.startsWith('mobile-'), domain: 'mobile', role: 'worker' },
]

const VALID_ROLES = new Set([
  'worker',
  'planner',
  'tester',
  'devops',
  'shared-reader',
  'auditor',
  'custom',
])

/**
 * Resolve a (domain, role) assignment for an agentflow agent.
 * Returns null if the agent name doesn't match any rule and no frontmatter
 * override is present — callers should treat null as "needs manual decision".
 */
export function resolveAgentflowAssignment(agent: DetectedAgent): Assignment | null {
  // Frontmatter override wins.
  if (agent.vaultDomain && agent.vaultRole) {
    return { domain: agent.vaultDomain, role: agent.vaultRole }
  }

  // Name-based resolution (either full override or supplement for missing half).
  const fromName = resolveByName(agent.name)

  if (agent.vaultDomain && !agent.vaultRole) {
    return fromName ? { domain: agent.vaultDomain, role: fromName.role } : null
  }
  if (agent.vaultRole && !agent.vaultDomain) {
    return fromName ? { domain: fromName.domain, role: agent.vaultRole } : null
  }

  return fromName
}

function resolveByName(name: string): Assignment | null {
  const exact = NAME_MAP[name]
  if (exact) return exact

  for (const rule of NAME_RULES) {
    if (rule.match(name)) return { domain: rule.domain, role: rule.role }
  }
  return null
}

export function isKnownRole(role: string): boolean {
  return VALID_ROLES.has(role)
}
