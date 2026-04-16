import { describe, it, expect, beforeEach } from 'vitest'
import { AclEngine } from '../../src/acl/acl-engine.js'
import type { AclConfig } from '../../src/types.js'

const config: AclConfig = {
  domains: {
    backend: ['senior-backend-developer', 'mid-backend-developer', 'junior-backend-developer'],
    frontend: ['senior-frontend-developer'],
    devops: ['devops-engineer'],
    shared: ['business-analyst', 'auditor'],
  },
  access: [
    { namespace: 'global/agent/{self}', permissions: ['read', 'write', 'delete', 'list'] },
    { namespace: '{project}/shared', permissions: ['read', 'list'] },
    { namespace: '{project}/{domain}', permissions: ['read', 'write', 'delete', 'list'] },
  ],
  overrides: [
    { agent: 'devops-engineer', namespace: '{project}/*', permissions: ['read', 'list'] },
  ],
}

describe('AclEngine', () => {
  let acl: AclEngine

  beforeEach(() => {
    acl = new AclEngine(config)
  })

  describe('global/agent/{self}', () => {
    it('allows agent to read own global space', () => {
      expect(acl.check('mid-backend-developer', 'global/agent/mid-backend-developer', 'read')).toBe(true)
    })

    it('allows agent to write own global space', () => {
      expect(acl.check('mid-backend-developer', 'global/agent/mid-backend-developer', 'write')).toBe(true)
    })

    it('denies agent from accessing another agent global space', () => {
      expect(acl.check('mid-backend-developer', 'global/agent/devops-engineer', 'read')).toBe(false)
    })
  })

  describe('{project}/shared', () => {
    it('allows any agent to read shared', () => {
      expect(acl.check('senior-frontend-developer', 'my-app/shared', 'read')).toBe(true)
    })

    it('allows any agent to list shared', () => {
      expect(acl.check('devops-engineer', 'my-app/shared', 'list')).toBe(true)
    })

    it('denies write to shared by default', () => {
      expect(acl.check('mid-backend-developer', 'my-app/shared', 'write')).toBe(false)
    })
  })

  describe('{project}/{domain}', () => {
    it('allows backend agent to write to backend domain', () => {
      expect(acl.check('mid-backend-developer', 'my-app/backend', 'write')).toBe(true)
    })

    it('allows backend agent to read backend domain', () => {
      expect(acl.check('senior-backend-developer', 'my-app/backend', 'read')).toBe(true)
    })

    it('denies backend agent from writing to frontend domain', () => {
      expect(acl.check('mid-backend-developer', 'my-app/frontend', 'write')).toBe(false)
    })

    it('allows shared-domain agent to write shared namespace', () => {
      expect(acl.check('business-analyst', 'my-app/shared', 'write')).toBe(true)
    })
  })

  describe('overrides', () => {
    it('allows devops to read cross-domain via wildcard override', () => {
      expect(acl.check('devops-engineer', 'my-app/backend', 'read')).toBe(true)
    })

    it('allows devops to list cross-domain via wildcard override', () => {
      expect(acl.check('devops-engineer', 'my-app/frontend', 'list')).toBe(true)
    })

    it('denies devops from writing cross-domain (override only grants read/list)', () => {
      expect(acl.check('devops-engineer', 'my-app/frontend', 'write')).toBe(false)
    })
  })

  describe('unknown agents', () => {
    it('denies access for unknown agent', () => {
      expect(acl.check('unknown-agent', 'my-app/backend', 'read')).toBe(false)
    })

    it('denies global space for unknown agent', () => {
      expect(acl.check('unknown-agent', 'global/agent/unknown-agent', 'read')).toBe(false)
    })
  })

  describe('getDomain', () => {
    it('returns domain for known agent', () => {
      expect(acl.getDomain('mid-backend-developer')).toBe('backend')
    })

    it('returns null for unknown agent', () => {
      expect(acl.getDomain('unknown-agent')).toBeNull()
    })
  })

  describe('tool-level ACL (getAllowedTools / isToolAllowed)', () => {
    it('returns null when no tools section is configured (backward-compat)', () => {
      const noToolsAcl = new AclEngine(config) // base config has no `tools` field
      expect(noToolsAcl.getAllowedTools('mid-backend-developer')).toBeNull()
      expect(noToolsAcl.isToolAllowed('mid-backend-developer', 'vault_set')).toBe(true)
      expect(noToolsAcl.isToolAllowed('mid-backend-developer', 'vault_anything')).toBe(true)
    })

    it('returns configured list and restricts to it when agent is listed', () => {
      const restrictedAcl = new AclEngine({
        ...config,
        tools: {
          auditor: ['vault_list', 'vault_exists'],
        },
      })
      expect(restrictedAcl.getAllowedTools('auditor')).toEqual(['vault_list', 'vault_exists'])
      expect(restrictedAcl.isToolAllowed('auditor', 'vault_list')).toBe(true)
      expect(restrictedAcl.isToolAllowed('auditor', 'vault_exists')).toBe(true)
      expect(restrictedAcl.isToolAllowed('auditor', 'vault_get')).toBe(false)
      expect(restrictedAcl.isToolAllowed('auditor', 'vault_set')).toBe(false)
    })

    it('leaves unlisted agents unrestricted even when tools is configured', () => {
      const partialAcl = new AclEngine({
        ...config,
        tools: {
          auditor: ['vault_list'],
        },
      })
      // "devops-engineer" is not in the tools map → null → all tools allowed.
      expect(partialAcl.getAllowedTools('devops-engineer')).toBeNull()
      expect(partialAcl.isToolAllowed('devops-engineer', 'vault_create_project')).toBe(true)
      expect(partialAcl.isToolAllowed('devops-engineer', 'vault_set')).toBe(true)
    })

    it('returns an independent copy of the allow-list (callers cannot mutate config)', () => {
      const acl = new AclEngine({
        ...config,
        tools: { auditor: ['vault_list'] },
      })
      const list = acl.getAllowedTools('auditor')!
      list.push('vault_set')
      // Re-read should still be the original
      expect(acl.getAllowedTools('auditor')).toEqual(['vault_list'])
    })
  })
})
