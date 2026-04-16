import type { AclConfig, AclOverride, Permission, RoleDefinition } from '../types.js'
import { BUILTIN_ROLES } from './roles.js'

export class AclEngine {
  private agentToDomain: Map<string, string>
  /** Materialized, agent-scoped overrides — user overrides + role-derived overrides. */
  private overrides: AclOverride[]
  /** Materialized tool allow-list per agent — role.tools merged over config.tools. */
  private tools: Record<string, string[]>
  /** Agent-to-role mapping, exposed for introspection tools like `roles show`. */
  private agentRoles: Record<string, string>
  /** Effective role table (built-ins merged with user-defined). */
  private roles: Record<string, RoleDefinition>
  private access: AclConfig['access']

  constructor(config: AclConfig) {
    this.agentToDomain = new Map()
    for (const [domain, agents] of Object.entries(config.domains)) {
      for (const agent of agents) {
        this.agentToDomain.set(agent, domain)
      }
    }

    // 1. Merge built-in roles with user-defined — user wins on name collision.
    this.roles = { ...BUILTIN_ROLES, ...(config.roles ?? {}) }
    this.agentRoles = { ...(config.agentRoles ?? {}) }

    // 2. Start with user-provided access/overrides/tools.
    this.access = config.access
    this.overrides = [...config.overrides]
    this.tools = { ...(config.tools ?? {}) }

    // 3. Materialize each role assignment into per-agent overrides + tool allow-list.
    for (const [agentId, roleName] of Object.entries(this.agentRoles)) {
      const role = this.roles[roleName]
      if (!role) {
        throw new Error(
          `Agent "${agentId}" assigned unknown role "${roleName}". ` +
            `Available: ${Object.keys(this.roles).join(', ')}`,
        )
      }

      for (const rule of role.access ?? []) {
        this.overrides.push({ agent: agentId, namespace: rule.namespace, permissions: rule.permissions })
      }
      for (const rule of role.overrides ?? []) {
        this.overrides.push({ agent: agentId, namespace: rule.namespace, permissions: rule.permissions })
      }
      if (role.tools !== undefined && role.tools !== null) {
        // Role tool allow-list replaces any existing entry for the agent — last writer wins.
        this.tools[agentId] = [...role.tools]
      }
    }
  }

  getDomain(agentId: string): string | null {
    return this.agentToDomain.get(agentId) ?? null
  }

  /** Returns the role name for an agent, or null if none assigned. */
  getRole(agentId: string): string | null {
    return this.agentRoles[agentId] ?? null
  }

  /** Introspection — returns the resolved role definition (built-in or custom). */
  getRoleDefinition(name: string): RoleDefinition | null {
    return this.roles[name] ?? null
  }

  /** Introspection — all known role names, built-in + custom. */
  listRoles(): string[] {
    return Object.keys(this.roles)
  }

  /**
   * Tool-level ACL check.
   *
   * Returns `null` if the agent has no tool restriction — caller should allow every tool
   * (backward-compatible default). Returns the configured allow-list otherwise.
   */
  getAllowedTools(agentId: string): string[] | null {
    const list = this.tools[agentId]
    return list !== undefined ? [...list] : null
  }

  isToolAllowed(agentId: string, toolName: string): boolean {
    const allowed = this.getAllowedTools(agentId)
    return allowed === null || allowed.includes(toolName)
  }

  check(agentId: string, namespace: string, permission: Permission, agentEnv?: string): boolean {
    const domain = this.getDomain(agentId)
    if (!domain) return false

    // Check overrides first (most specific — includes role-derived entries).
    for (const override of this.overrides) {
      if (override.agent !== agentId) continue
      if (this.matchNamespace(override.namespace, namespace, agentId, domain, agentEnv)) {
        if (override.permissions.includes(permission)) return true
      }
    }

    // Global access rules apply to every agent who matches the pattern after template sub.
    for (const rule of this.access) {
      if (this.matchNamespace(rule.namespace, namespace, agentId, domain, agentEnv)) {
        if (rule.permissions.includes(permission)) return true
      }
    }

    return false
  }

  private matchNamespace(
    pattern: string,
    actual: string,
    agentId: string,
    domain: string,
    agentEnv?: string,
  ): boolean {
    const actualParts = actual.split('/')
    const project = actualParts[0]

    // Agent-scoped templates resolve from session context; {project} is request-scoped.
    let resolved = pattern.replace('{self}', agentId).replace('{domain}', domain)

    if (agentEnv !== undefined) {
      resolved = resolved.replace('{env}', agentEnv)
    }

    if (resolved.includes('{project}')) {
      resolved = resolved.replace('{project}', project)
    }

    if (resolved.endsWith('/*')) {
      const prefix = resolved.slice(0, -2)
      return actual.startsWith(prefix + '/') || actual === prefix
    }

    if (actual === resolved || actual.startsWith(resolved + '/')) {
      return true
    }

    return false
  }
}
