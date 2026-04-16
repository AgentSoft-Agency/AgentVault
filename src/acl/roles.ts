import type { RoleDefinition } from '../types.js'

/**
 * Built-in role templates. Merged with user-defined roles at ACL load time.
 * User-defined roles with the same name override built-ins.
 *
 * Semantics:
 *   - access/overrides templates ({project}, {env}, {domain}, {self}) are resolved
 *     at permission-check time, not at load time. So a single role definition
 *     applies correctly to every agent that wears it, regardless of their domain.
 *   - tools === null means "unrestricted" (all tools allowed). An explicit array
 *     locks the agent to just those tool names.
 */
export const BUILTIN_ROLES: Record<string, RoleDefinition> = {
  /** Standard developer — full CRUD on own (domain, env); read on shared. */
  worker: {
    access: [
      { namespace: '{project}/{env}/{domain}', permissions: ['read', 'write', 'delete', 'list'] },
      { namespace: '{project}/{env}/shared', permissions: ['read', 'list'] },
    ],
    tools: null,
  },

  /**
   * Planner — read-only on own domain + shared. Uses the read-only tool slice
   * (get/list/exists), since a planner reasons about secrets but doesn't manage them.
   */
  planner: {
    access: [
      { namespace: '{project}/{env}/{domain}', permissions: ['read', 'list'] },
      { namespace: '{project}/{env}/shared', permissions: ['read', 'list'] },
    ],
    tools: ['vault_get', 'vault_list', 'vault_exists'],
  },

  /**
   * Tester — same namespace permissions as worker (needs to seed test fixtures),
   * but distinguished by role name so it's easy to grep/audit.
   */
  tester: {
    access: [
      { namespace: '{project}/{env}/{domain}', permissions: ['read', 'write', 'delete', 'list'] },
      { namespace: '{project}/{env}/shared', permissions: ['read', 'list'] },
    ],
    tools: null,
  },

  /**
   * Devops — cross-env, cross-domain access + project creation.
   * Expressed as an override (not access rules) because it spans all projects.
   */
  devops: {
    overrides: [
      { namespace: '{project}/*', permissions: ['read', 'write', 'delete', 'list', 'create'] },
    ],
    tools: null,
  },

  /**
   * Cross-cutting roles that need to read across all domains in their env but
   * should not write (ux-ui-designer, software-architect, data-architect, etc.).
   */
  'shared-reader': {
    access: [
      { namespace: '{project}/{env}/*', permissions: ['read', 'list'] },
    ],
    tools: ['vault_get', 'vault_list', 'vault_exists'],
  },

  /**
   * Auditor — can discover what secrets exist but cannot read their values.
   * Enforced at the tool layer (no vault_get) since the namespace ACL alone
   * can't distinguish "see keys" from "read values".
   */
  auditor: {
    access: [
      { namespace: '{project}/*', permissions: ['list'] },
    ],
    tools: ['vault_list', 'vault_exists'],
  },

  /**
   * Custom — placeholder role with no pre-set permissions. Use when you want
   * to hand-craft ACL entries for a specific agent after setup.
   */
  custom: {
    tools: null,
  },
}

export function isBuiltinRole(name: string): boolean {
  return Object.prototype.hasOwnProperty.call(BUILTIN_ROLES, name)
}
