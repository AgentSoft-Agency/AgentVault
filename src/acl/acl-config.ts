import { parse } from 'yaml'
import type { AclConfig, Permission } from '../types.js'

const VALID_PERMISSIONS: Permission[] = ['read', 'write', 'delete', 'list', 'create']

export function parseAclConfig(yamlContent: string): AclConfig {
  const raw = parse(yamlContent)

  if (!raw?.domains || typeof raw.domains !== 'object') {
    throw new Error('ACL config must have a "domains" map')
  }
  if (!Array.isArray(raw?.access) || raw.access.length === 0) {
    throw new Error('ACL config must have at least one "access" rule')
  }

  const domains: Record<string, string[]> = {}
  for (const [domain, agents] of Object.entries(raw.domains)) {
    if (!Array.isArray(agents)) {
      throw new Error(`Domain "${domain}" must map to an array of agent names`)
    }
    domains[domain] = agents as string[]
  }

  const access = raw.access.map((rule: { namespace: string; permissions: string[] }, i: number) => {
    if (!rule.namespace || !Array.isArray(rule.permissions)) {
      throw new Error(`Access rule ${i} must have "namespace" and "permissions"`)
    }
    for (const p of rule.permissions) {
      if (!VALID_PERMISSIONS.includes(p as Permission)) {
        throw new Error(`Invalid permission "${p}" in access rule ${i}. Valid: ${VALID_PERMISSIONS.join(', ')}`)
      }
    }
    return { namespace: rule.namespace, permissions: rule.permissions as Permission[] }
  })

  const overrides = (raw.overrides ?? []).map((o: { agent: string; namespace: string; permissions: string[] }, i: number) => {
    if (!o.agent || !o.namespace || !Array.isArray(o.permissions)) {
      throw new Error(`Override ${i} must have "agent", "namespace", and "permissions"`)
    }
    for (const p of o.permissions) {
      if (!VALID_PERMISSIONS.includes(p as Permission)) {
        throw new Error(`Invalid permission "${p}" in override ${i}`)
      }
    }
    return { agent: o.agent, namespace: o.namespace, permissions: o.permissions as Permission[] }
  })

  let tools: Record<string, string[]> | undefined
  if (raw.tools !== undefined) {
    if (typeof raw.tools !== 'object' || Array.isArray(raw.tools)) {
      throw new Error('"tools" must be a map of agent name → array of tool names')
    }
    tools = {}
    for (const [agent, allowed] of Object.entries(raw.tools)) {
      if (!Array.isArray(allowed) || !allowed.every((t) => typeof t === 'string')) {
        throw new Error(`tools["${agent}"] must be an array of tool-name strings`)
      }
      tools[agent] = allowed as string[]
    }
  }

  return tools !== undefined
    ? { domains, access, overrides, tools }
    : { domains, access, overrides }
}
