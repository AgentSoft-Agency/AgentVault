import { describe, it, expect } from 'vitest'
import { parseAclConfig } from '../../src/acl/acl-config.js'

const VALID_YAML = `
domains:
  backend:
    - senior-backend-developer
    - mid-backend-developer
  devops:
    - devops-engineer

access:
  - namespace: "global/agent/{self}"
    permissions: [read, write, delete, list]
  - namespace: "{project}/shared"
    permissions: [read, list]
  - namespace: "{project}/{domain}"
    permissions: [read, write, delete, list]

overrides:
  - agent: devops-engineer
    namespace: "{project}/*"
    permissions: [read, list]
`

describe('parseAclConfig', () => {
  it('parses valid YAML into AclConfig', () => {
    const config = parseAclConfig(VALID_YAML)

    expect(config.domains).toEqual({
      backend: ['senior-backend-developer', 'mid-backend-developer'],
      devops: ['devops-engineer'],
    })
    expect(config.access).toHaveLength(3)
    expect(config.access[0]).toEqual({
      namespace: 'global/agent/{self}',
      permissions: ['read', 'write', 'delete', 'list'],
    })
    expect(config.overrides).toHaveLength(1)
    expect(config.overrides[0]).toEqual({
      agent: 'devops-engineer',
      namespace: '{project}/*',
      permissions: ['read', 'list'],
    })
  })

  it('defaults overrides to empty array when omitted', () => {
    const yaml = `
domains:
  backend:
    - mid-backend-developer
access:
  - namespace: "{project}/{domain}"
    permissions: [read]
`
    const config = parseAclConfig(yaml)
    expect(config.overrides).toEqual([])
  })

  it('throws on missing domains', () => {
    const yaml = `
access:
  - namespace: "global/agent/{self}"
    permissions: [read]
`
    expect(() => parseAclConfig(yaml)).toThrow()
  })

  it('accepts missing access rules (v0.4.0: roles can provide them)', () => {
    const yaml = `
domains:
  backend:
    - mid-backend-developer
`
    const config = parseAclConfig(yaml)
    expect(config.access).toEqual([])
  })

  it('throws on invalid permission value', () => {
    const yaml = `
domains:
  backend:
    - mid-backend-developer
access:
  - namespace: "{project}/{domain}"
    permissions: [read, fly]
`
    expect(() => parseAclConfig(yaml)).toThrow()
  })

  describe('tools section', () => {
    it('parses a valid tools map', () => {
      const yaml = `
domains:
  shared:
    - auditor
access:
  - namespace: "{project}/shared"
    permissions: [read, list]
tools:
  auditor:
    - vault_list
    - vault_exists
`
      const config = parseAclConfig(yaml)
      expect(config.tools).toEqual({ auditor: ['vault_list', 'vault_exists'] })
    })

    it('leaves tools undefined when omitted', () => {
      const config = parseAclConfig(VALID_YAML)
      expect(config.tools).toBeUndefined()
    })

    it('throws when tools is not an object', () => {
      const yaml = `
domains:
  shared:
    - auditor
access:
  - namespace: "{project}/shared"
    permissions: [read]
tools:
  - vault_list
`
      expect(() => parseAclConfig(yaml)).toThrow(/tools/)
    })

    it('throws when an agent tool list contains non-strings', () => {
      const yaml = `
domains:
  shared:
    - auditor
access:
  - namespace: "{project}/shared"
    permissions: [read]
tools:
  auditor:
    - vault_list
    - 42
`
      expect(() => parseAclConfig(yaml)).toThrow(/auditor/)
    })
  })

  // -------------------------------------------------------------------------
  // Roles + agent_roles (v0.4.0)
  // -------------------------------------------------------------------------

  describe('roles and agent_roles', () => {
    it('parses custom roles and agent_roles mapping', () => {
      const yaml = `
domains:
  backend:
    - backend-executor

roles:
  reviewer:
    access:
      - { namespace: "{project}/*", permissions: [read, list] }
    tools: [vault_get, vault_list]
  release-captain:
    overrides:
      - { namespace: "{project}/prod/*", permissions: [read, write, list] }
    tools: null

agent_roles:
  backend-executor: reviewer
`
      const config = parseAclConfig(yaml)
      expect(config.roles).toBeDefined()
      expect(config.roles!.reviewer.access).toEqual([
        { namespace: '{project}/*', permissions: ['read', 'list'] },
      ])
      expect(config.roles!.reviewer.tools).toEqual(['vault_get', 'vault_list'])
      expect(config.roles!['release-captain'].tools).toBeNull()
      expect(config.agentRoles).toEqual({ 'backend-executor': 'reviewer' })
    })

    it('accepts an empty access list (role-only config)', () => {
      const yaml = `
domains:
  backend:
    - backend-executor
access: []
agent_roles:
  backend-executor: worker
`
      const config = parseAclConfig(yaml)
      expect(config.access).toEqual([])
      expect(config.agentRoles).toEqual({ 'backend-executor': 'worker' })
    })

    it('accepts config with no access section at all (roles provide all rules)', () => {
      const yaml = `
domains:
  backend:
    - backend-executor
agent_roles:
  backend-executor: worker
`
      const config = parseAclConfig(yaml)
      expect(config.access).toEqual([])
    })

    it('throws when roles is not an object', () => {
      const yaml = `
domains:
  backend:
    - backend-executor
access: []
roles:
  - not-an-object
`
      expect(() => parseAclConfig(yaml)).toThrow(/roles/)
    })

    it('throws when role.tools is not an array or null', () => {
      const yaml = `
domains:
  backend:
    - backend-executor
access: []
roles:
  bad:
    tools: "not-an-array"
`
      expect(() => parseAclConfig(yaml)).toThrow(/tools/)
    })

    it('throws when agent_roles value is not a string', () => {
      const yaml = `
domains:
  backend:
    - backend-executor
access: []
agent_roles:
  backend-executor: 42
`
      expect(() => parseAclConfig(yaml)).toThrow(/agent_roles/)
    })
  })
})
