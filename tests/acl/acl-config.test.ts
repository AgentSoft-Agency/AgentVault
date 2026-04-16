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

  it('throws on missing access rules', () => {
    const yaml = `
domains:
  backend:
    - mid-backend-developer
`
    expect(() => parseAclConfig(yaml)).toThrow()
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
})
