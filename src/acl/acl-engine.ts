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

  check(agentId: string, namespace: string, permission: Permission): boolean {
    const domain = this.getDomain(agentId)
    if (!domain) return false

    // Check overrides first (most specific)
    for (const override of this.config.overrides) {
      if (override.agent !== agentId) continue
      if (this.matchNamespace(override.namespace, namespace, agentId, domain)) {
        if (override.permissions.includes(permission)) return true
      }
    }

    // Check access rules
    for (const rule of this.config.access) {
      if (this.matchNamespace(rule.namespace, namespace, agentId, domain)) {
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
  ): boolean {
    // Extract project from actual namespace (first segment)
    const actualParts = actual.split('/')
    const project = actualParts[0]

    // Resolve template variables
    let resolved = pattern
      .replace('{self}', agentId)
      .replace('{domain}', domain)

    // {project} matches any project name in the first segment
    if (resolved.includes('{project}')) {
      resolved = resolved.replace('{project}', project)
    }

    // Wildcard: {project}/* matches any namespace under that project
    if (resolved.endsWith('/*')) {
      const prefix = resolved.slice(0, -2)
      return actual.startsWith(prefix + '/') || actual === prefix
    }

    // Check for prefix match (namespace/key should match namespace pattern)
    if (actual === resolved || actual.startsWith(resolved + '/')) {
      return true
    }

    return false
  }
}
