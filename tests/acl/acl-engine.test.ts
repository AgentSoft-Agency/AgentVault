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

  // -------------------------------------------------------------------------
  // Roles (v0.4.0) — built-in + custom + agent_roles assignment
  // -------------------------------------------------------------------------

  describe('roles', () => {
    const baseConfig: AclConfig = {
      domains: {
        backend: ['backend-executor', 'backend-planner'],
        devops: ['devops-executor'],
        shared: ['project-manager', 'auditor'],
      },
      access: [],
      overrides: [],
    }

    it('materializes built-in worker role into per-agent overrides + no tool restriction', () => {
      const acl = new AclEngine({
        ...baseConfig,
        agentRoles: { 'backend-executor': 'worker' },
      })

      expect(acl.check('backend-executor', 'myapp/dev/backend', 'write', 'dev')).toBe(true)
      expect(acl.check('backend-executor', 'myapp/dev/backend/sub', 'delete', 'dev')).toBe(true)
      expect(acl.check('backend-executor', 'myapp/dev/shared', 'read', 'dev')).toBe(true)
      // Worker cannot write shared
      expect(acl.check('backend-executor', 'myapp/dev/shared', 'write', 'dev')).toBe(false)
      // Worker scoped to own domain — frontend denied
      expect(acl.check('backend-executor', 'myapp/dev/frontend', 'read', 'dev')).toBe(false)

      expect(acl.isToolAllowed('backend-executor', 'vault_set')).toBe(true)
    })

    it('materializes planner role as read-only with tool restriction', () => {
      const acl = new AclEngine({
        ...baseConfig,
        agentRoles: { 'backend-planner': 'planner' },
      })

      expect(acl.check('backend-planner', 'myapp/dev/backend', 'read', 'dev')).toBe(true)
      expect(acl.check('backend-planner', 'myapp/dev/backend', 'write', 'dev')).toBe(false)

      expect(acl.isToolAllowed('backend-planner', 'vault_get')).toBe(true)
      expect(acl.isToolAllowed('backend-planner', 'vault_set')).toBe(false)
      expect(acl.isToolAllowed('backend-planner', 'vault_delete')).toBe(false)
    })

    it('materializes devops role as cross-env/domain override + create', () => {
      const acl = new AclEngine({
        ...baseConfig,
        agentRoles: { 'devops-executor': 'devops' },
      })

      expect(acl.check('devops-executor', 'any-project/prod/backend', 'read', 'dev')).toBe(true)
      expect(acl.check('devops-executor', 'any-project/prod/frontend', 'write', 'dev')).toBe(true)
      expect(acl.check('devops-executor', 'new-proj/*', 'create', 'dev')).toBe(true)
    })

    it('materializes auditor as list-only tool set + list-only namespace perms', () => {
      const acl = new AclEngine({
        ...baseConfig,
        agentRoles: { auditor: 'auditor' },
      })

      expect(acl.check('auditor', 'proj/dev/backend', 'list', 'dev')).toBe(true)
      expect(acl.check('auditor', 'proj/dev/backend', 'read', 'dev')).toBe(false)

      expect(acl.isToolAllowed('auditor', 'vault_list')).toBe(true)
      expect(acl.isToolAllowed('auditor', 'vault_exists')).toBe(true)
      expect(acl.isToolAllowed('auditor', 'vault_get')).toBe(false)
    })

    it('merges user-defined roles with built-ins; user overrides same-named built-in', () => {
      const acl = new AclEngine({
        ...baseConfig,
        roles: {
          // Custom role
          reviewer: {
            access: [{ namespace: '{project}/*', permissions: ['read', 'list'] }],
            tools: ['vault_get', 'vault_list'],
          },
          // Override built-in auditor — narrower
          auditor: {
            access: [{ namespace: '{project}/dev/shared', permissions: ['list'] }],
            tools: ['vault_list'],
          },
        },
        agentRoles: { 'backend-executor': 'reviewer', auditor: 'auditor' },
      })

      // Custom role works
      expect(acl.check('backend-executor', 'ecommerce/prod/mobile', 'read', 'dev')).toBe(true)
      expect(acl.isToolAllowed('backend-executor', 'vault_set')).toBe(false)

      // Built-in auditor is overridden — no longer grants `list` on {project}/*
      expect(acl.check('auditor', 'proj/prod/backend', 'list', 'dev')).toBe(false)
      // But still grants list on the narrower scope
      expect(acl.check('auditor', 'proj/dev/shared', 'list', 'dev')).toBe(true)
    })

    it('throws when an agent is assigned an unknown role', () => {
      expect(
        () =>
          new AclEngine({
            ...baseConfig,
            agentRoles: { 'backend-executor': 'nonexistent-role' },
          }),
      ).toThrow(/unknown role "nonexistent-role"/)
    })

    it('exposes role introspection methods', () => {
      const acl = new AclEngine({
        ...baseConfig,
        roles: { mycustom: { tools: ['vault_get'] } },
        agentRoles: { 'backend-executor': 'worker' },
      })

      expect(acl.listRoles()).toEqual(expect.arrayContaining(['worker', 'auditor', 'mycustom']))
      expect(acl.getRole('backend-executor')).toBe('worker')
      expect(acl.getRole('unassigned-agent')).toBeNull()
      expect(acl.getRoleDefinition('mycustom')).toEqual({ tools: ['vault_get'] })
      expect(acl.getRoleDefinition('does-not-exist')).toBeNull()
    })
  })
})
