import { describe, it, expect } from 'vitest'
import { resolveAgentflowAssignment } from '../../src/detection/agentflow-conventions.js'
import type { DetectedAgent } from '../../src/detection/scanner.js'

function agent(overrides: Partial<DetectedAgent> & Pick<DetectedAgent, 'name'>): DetectedAgent {
  return {
    sourcePath: '/fake/' + overrides.name,
    source: 'agentflow',
    ...overrides,
  }
}

describe('resolveAgentflowAssignment', () => {
  describe('explicit name map', () => {
    it.each([
      ['ux-ui-designer', 'shared', 'shared-reader'],
      ['software-architect', 'shared', 'shared-reader'],
      ['data-architect', 'shared', 'shared-reader'],
      ['project-manager', 'shared', 'shared-reader'],
      ['business-analyst', 'shared', 'shared-reader'],
      ['auditor', 'shared', 'auditor'],
    ])('%s → [%s, %s]', (name, domain, role) => {
      expect(resolveAgentflowAssignment(agent({ name }))).toEqual({ domain, role })
    })
  })

  describe('devops namespace', () => {
    it.each([
      ['devops-executor', 'devops', 'devops'],
      ['devops-planner', 'devops', 'devops'],
      ['devops-anything', 'devops', 'devops'],
    ])('%s → [devops, devops]', (name, domain, role) => {
      expect(resolveAgentflowAssignment(agent({ name }))).toEqual({ domain, role })
    })
  })

  describe('qa namespace', () => {
    it('qa-planner uses planner role', () => {
      expect(resolveAgentflowAssignment(agent({ name: 'qa-planner' }))).toEqual({
        domain: 'qa',
        role: 'planner',
      })
    })

    it.each(['qa-e2e-browser', 'qa-e2e-mobile', 'qa-api', 'qa-unit-integration'])(
      '%s uses tester role',
      (name) => {
        expect(resolveAgentflowAssignment(agent({ name }))).toEqual({
          domain: 'qa',
          role: 'tester',
        })
      },
    )
  })

  describe('backend/frontend/mobile conventions', () => {
    it.each([
      ['backend-executor', 'backend', 'worker'],
      ['backend-planner', 'backend', 'planner'],
      ['backend-tester', 'backend', 'tester'],
      ['frontend-executor', 'frontend', 'worker'],
      ['frontend-planner', 'frontend', 'planner'],
      ['frontend-tester', 'frontend', 'tester'],
      ['mobile-executor', 'mobile', 'worker'],
      ['mobile-planner', 'mobile', 'planner'],
      ['mobile-tester', 'mobile', 'tester'],
    ])('%s → [%s, %s]', (name, domain, role) => {
      expect(resolveAgentflowAssignment(agent({ name }))).toEqual({ domain, role })
    })

    it('falls through to worker role for unknown backend/* names', () => {
      expect(resolveAgentflowAssignment(agent({ name: 'backend-reviewer' }))).toEqual({
        domain: 'backend',
        role: 'worker',
      })
    })
  })

  describe('frontmatter overrides', () => {
    it('vault_domain + vault_role together bypass convention entirely', () => {
      const result = resolveAgentflowAssignment(
        agent({ name: 'backend-executor', vaultDomain: 'qa', vaultRole: 'auditor' }),
      )
      expect(result).toEqual({ domain: 'qa', role: 'auditor' })
    })

    it('vault_domain only — fills in role from name convention', () => {
      const result = resolveAgentflowAssignment(
        agent({ name: 'backend-executor', vaultDomain: 'shared' }),
      )
      expect(result).toEqual({ domain: 'shared', role: 'worker' })
    })

    it('vault_role only — fills in domain from name convention', () => {
      const result = resolveAgentflowAssignment(
        agent({ name: 'backend-executor', vaultRole: 'planner' }),
      )
      expect(result).toEqual({ domain: 'backend', role: 'planner' })
    })

    it('partial override on unknown name returns null (needs manual decision)', () => {
      const result = resolveAgentflowAssignment(
        agent({ name: 'totally-unknown', vaultDomain: 'backend' }),
      )
      expect(result).toBeNull()
    })
  })

  describe('auditor pattern rules', () => {
    it.each([
      ['audit-code-quality-backend', 'shared', 'auditor'],
      ['audit-security', 'shared', 'auditor'],
      ['senior-auditor', 'shared', 'auditor'],
    ])('%s → [%s, %s]', (name, domain, role) => {
      expect(resolveAgentflowAssignment(agent({ name }))).toEqual({ domain, role })
    })
  })

  describe('architect/analyst sub-agent prefixes', () => {
    it.each([
      ['ba-researcher', 'shared', 'shared-reader'],
      ['ba-knowledge-miner', 'shared', 'shared-reader'],
      ['da-validator', 'shared', 'shared-reader'],
      ['sa-diagram-drafter', 'shared', 'shared-reader'],
      ['sa-api-drafter', 'shared', 'shared-reader'],
    ])('%s → [%s, %s]', (name, domain, role) => {
      expect(resolveAgentflowAssignment(agent({ name }))).toEqual({ domain, role })
    })
  })

  describe('qa-orchestrator and siblings', () => {
    it('qa-orchestrator maps to qa tester', () => {
      expect(resolveAgentflowAssignment(agent({ name: 'qa-orchestrator' }))).toEqual({
        domain: 'qa',
        role: 'tester',
      })
    })
  })

  describe('unknown names', () => {
    it('returns null for a name that matches no rule', () => {
      expect(resolveAgentflowAssignment(agent({ name: 'mystery-agent' }))).toBeNull()
    })
  })
})
