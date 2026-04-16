import { parse } from 'yaml'
import type { AclConfig, Permission, RoleDefinition } from '../types.js'

const VALID_PERMISSIONS: Permission[] = ['read', 'write', 'delete', 'list', 'create']

interface RawRule {
  namespace: string
  permissions: string[]
}

interface RawOverride extends RawRule {
  agent: string
}

interface RawRoleDefinition {
  access?: RawRule[]
  overrides?: RawRule[]
  tools?: string[] | null
}

function validatePermissions(perms: string[], label: string): Permission[] {
  for (const p of perms) {
    if (!VALID_PERMISSIONS.includes(p as Permission)) {
      throw new Error(`Invalid permission "${p}" in ${label}. Valid: ${VALID_PERMISSIONS.join(', ')}`)
    }
  }
  return perms as Permission[]
}

function parseRuleArray(arr: unknown, label: string): { namespace: string; permissions: Permission[] }[] {
  if (!Array.isArray(arr)) {
    throw new Error(`${label} must be an array`)
  }
  return arr.map((rule, i) => {
    const r = rule as RawRule
    if (!r.namespace || !Array.isArray(r.permissions)) {
      throw new Error(`${label}[${i}] must have "namespace" and "permissions"`)
    }
    return {
      namespace: r.namespace,
      permissions: validatePermissions(r.permissions, `${label}[${i}]`),
    }
  })
}

export function parseAclConfig(yamlContent: string): AclConfig {
  const raw = parse(yamlContent)

  if (!raw?.domains || typeof raw.domains !== 'object') {
    throw new Error('ACL config must have a "domains" map')
  }

  const domains: Record<string, string[]> = {}
  for (const [domain, agents] of Object.entries(raw.domains)) {
    if (!Array.isArray(agents)) {
      throw new Error(`Domain "${domain}" must map to an array of agent names`)
    }
    domains[domain] = agents as string[]
  }

  // `access` is now optional — role definitions can provide all access rules.
  // When present, must be an array (can be empty).
  const access = raw.access === undefined ? [] : parseRuleArray(raw.access, 'access')

  const overrides = (raw.overrides ?? []).map((o: RawOverride, i: number) => {
    if (!o.agent || !o.namespace || !Array.isArray(o.permissions)) {
      throw new Error(`Override ${i} must have "agent", "namespace", and "permissions"`)
    }
    return {
      agent: o.agent,
      namespace: o.namespace,
      permissions: validatePermissions(o.permissions, `override ${i}`),
    }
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

  // --- Roles (v0.4.0) ---
  let roles: Record<string, RoleDefinition> | undefined
  if (raw.roles !== undefined) {
    if (typeof raw.roles !== 'object' || Array.isArray(raw.roles)) {
      throw new Error('"roles" must be a map of role name → role definition')
    }
    roles = {}
    for (const [roleName, rawRole] of Object.entries(raw.roles as Record<string, RawRoleDefinition>)) {
      const def: RoleDefinition = {}
      if (rawRole.access !== undefined) def.access = parseRuleArray(rawRole.access, `roles["${roleName}"].access`)
      if (rawRole.overrides !== undefined) def.overrides = parseRuleArray(rawRole.overrides, `roles["${roleName}"].overrides`)
      if (rawRole.tools !== undefined) {
        if (rawRole.tools === null) {
          def.tools = null
        } else if (Array.isArray(rawRole.tools) && rawRole.tools.every((t) => typeof t === 'string')) {
          def.tools = rawRole.tools as string[]
        } else {
          throw new Error(`roles["${roleName}"].tools must be an array of strings or null`)
        }
      }
      roles[roleName] = def
    }
  }

  // agent_roles (YAML uses snake_case) → agentRoles (internal camelCase)
  let agentRoles: Record<string, string> | undefined
  const rawAgentRoles = raw.agent_roles ?? raw.agentRoles
  if (rawAgentRoles !== undefined) {
    if (typeof rawAgentRoles !== 'object' || Array.isArray(rawAgentRoles)) {
      throw new Error('"agent_roles" must be a map of agent name → role name')
    }
    agentRoles = {}
    for (const [agent, roleName] of Object.entries(rawAgentRoles as Record<string, unknown>)) {
      if (typeof roleName !== 'string') {
        throw new Error(`agent_roles["${agent}"] must be a role name string`)
      }
      agentRoles[agent] = roleName
    }
  }

  const result: AclConfig = { domains, access, overrides }
  if (tools !== undefined) result.tools = tools
  if (roles !== undefined) result.roles = roles
  if (agentRoles !== undefined) result.agentRoles = agentRoles
  return result
}
