import type { AclConfig, Permission } from '../types.js'

export class AclEngine {
  private agentToDomain: Map<string, string>
  private config: AclConfig

  constructor(config: AclConfig) {
    this.config = config
    this.agentToDomain = new Map()
    for (const [domain, agents] of Object.entries(config.domains)) {
      for (const agent of agents) {
        this.agentToDomain.set(agent, domain)
      }
    }
  }

  getDomain(agentId: string): string | null {
    return this.agentToDomain.get(agentId) ?? null
  }

  /**
   * Tool-level ACL check.
   *
   * Returns `null` if the agent has no tool restriction — caller should allow every tool
   * (backward-compatible default). Returns the configured allow-list otherwise.
   *
   * Intended to be consumed once at MCP server startup to filter `registerTool` calls.
   */
  getAllowedTools(agentId: string): string[] | null {
    if (!this.config.tools) return null
    const list = this.config.tools[agentId]
    return list !== undefined ? [...list] : null
  }

  isToolAllowed(agentId: string, toolName: string): boolean {
    const allowed = this.getAllowedTools(agentId)
    return allowed === null || allowed.includes(toolName)
  }

  check(agentId: string, namespace: string, permission: Permission, agentEnv?: string): boolean {
    const domain = this.getDomain(agentId)
    if (!domain) return false

    // Check overrides first (most specific)
    for (const override of this.config.overrides) {
      if (override.agent !== agentId) continue
      if (this.matchNamespace(override.namespace, namespace, agentId, domain, agentEnv)) {
        if (override.permissions.includes(permission)) return true
      }
    }

    // Check access rules
    for (const rule of this.config.access) {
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
    // Extract project from actual namespace (first segment)
    const actualParts = actual.split('/')
    const project = actualParts[0]

    // Resolve template variables.
    // {self}, {domain}, {env} are agent-scoped — resolved from the agent's session context.
    // {project} is request-scoped — resolved from the actual namespace being requested.
    let resolved = pattern
      .replace('{self}', agentId)
      .replace('{domain}', domain)

    // {env} resolves to the agent's pinned env. If the agent has no pinned env,
    // leave the template literal (fails closed — no real path contains "{env}").
    if (agentEnv !== undefined) {
      resolved = resolved.replace('{env}', agentEnv)
    }

    if (resolved.includes('{project}')) {
      resolved = resolved.replace('{project}', project)
    }

    // Wildcard: trailing /* matches any path under that prefix.
    if (resolved.endsWith('/*')) {
      const prefix = resolved.slice(0, -2)
      return actual.startsWith(prefix + '/') || actual === prefix
    }

    // Exact or prefix match (namespace matches namespace/more-segments).
    if (actual === resolved || actual.startsWith(resolved + '/')) {
      return true
    }

    return false
  }
}
