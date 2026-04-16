import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import type { Vault } from '../core/vault.js'
import type { AuditLogger } from '../audit/audit-logger.js'
import { handleGet, handleSet, handleDelete, handleList, handleExists, handleCreateProject } from './tools.js'

const asAgentSchema = z
  .string()
  .optional()
  .describe(
    'Optional. Declare a different agent identity for this call — useful when a parent session ' +
      'is dispatching subagents that share the same MCP connection. Advisory only: the claim is ' +
      'logged, and the permission check uses the intersection of session and claimed identities ' +
      '(ceiling), so as_agent can only scope DOWN from your session identity, never up.',
  )

export function createMcpServer(
  vault: Vault,
  agentId: string,
  version: string,
  audit: AuditLogger,
): McpServer {
  const server = new McpServer(
    { name: 'agent-vault', version },
    {
      instructions: [
        'Secure vault for managing secrets (API keys, tokens, credentials).',
        'Namespace format: {project}/{env}/{domain}/{key} — e.g. "ecommerce/dev/backend/STRIPE_KEY".',
        'Use vault_get/vault_set/vault_list for secret CRUD. Use vault_create_project to bootstrap a new project.',
        'Access is scoped by your agent identity, domain, and env.',
        'If dispatching subagents, pass `as_agent: <subagent-name>` so audit logs and ACL checks ' +
          'reflect their identity rather than yours.',
      ].join(' '),
    },
  )

  // Tool-level ACL — skip registration for tools the agent cannot use at session level.
  // (Runtime as_agent claims may narrow further, but never widen beyond what's registered.)
  const allow = (tool: string): boolean => vault.isToolAllowed(agentId, tool)

  if (allow('vault_get')) {
    server.registerTool(
      'vault_get',
      {
        description: 'Read a secret by namespace and key',
        inputSchema: {
          namespace: z.string().describe('Namespace path {project}/{env}/{domain}, e.g. "ecommerce/dev/backend"'),
          key: z.string().describe('Secret key name'),
          as_agent: asAgentSchema,
        },
      },
      async (params) => handleGet(vault, audit, agentId, params),
    )
  }

  if (allow('vault_set')) {
    server.registerTool(
      'vault_set',
      {
        description: 'Write or update a secret',
        inputSchema: {
          namespace: z.string().describe('Namespace path'),
          key: z.string().describe('Secret key name'),
          value: z.string().describe('Secret value'),
          description: z.string().optional().describe('Human-readable description of this secret'),
          tags: z.array(z.string()).optional().describe('Tags for categorization'),
          as_agent: asAgentSchema,
        },
      },
      async (params) => {
        const metadata = (params.description || params.tags)
          ? { description: params.description, tags: params.tags, createdBy: params.as_agent ?? agentId }
          : { createdBy: params.as_agent ?? agentId }
        return handleSet(vault, audit, agentId, {
          namespace: params.namespace,
          key: params.key,
          value: params.value,
          metadata,
          as_agent: params.as_agent,
        })
      },
    )
  }

  if (allow('vault_delete')) {
    server.registerTool(
      'vault_delete',
      {
        description: 'Delete a secret',
        inputSchema: {
          namespace: z.string().describe('Namespace path'),
          key: z.string().describe('Secret key name'),
          as_agent: asAgentSchema,
        },
      },
      async (params) => handleDelete(vault, audit, agentId, params),
    )
  }

  if (allow('vault_list')) {
    server.registerTool(
      'vault_list',
      {
        description: 'List secret keys in a namespace (values are not returned)',
        inputSchema: {
          namespace: z.string().describe('Namespace path to list'),
          as_agent: asAgentSchema,
        },
      },
      async (params) => handleList(vault, audit, agentId, params),
    )
  }

  if (allow('vault_exists')) {
    server.registerTool(
      'vault_exists',
      {
        description: 'Check if a secret exists without reading its value',
        inputSchema: {
          namespace: z.string().describe('Namespace path'),
          key: z.string().describe('Secret key name'),
          as_agent: asAgentSchema,
        },
      },
      async (params) => handleExists(vault, audit, agentId, params),
    )
  }

  if (allow('vault_create_project')) {
    server.registerTool(
      'vault_create_project',
      {
        description:
          'Bootstrap a new agent-vault project — creates a new Infisical workspace with ' +
          'all configured environments (dev/qa/prod), grants all agent identities membership, ' +
          'and creates the standard domain folder tree per env. ' +
          'Requires "create" permission (typically granted only to devops agents).',
        inputSchema: {
          name: z.string().describe('Project name (used as top-level folder, e.g. "ecommerce")'),
          as_agent: asAgentSchema,
        },
      },
      async (params) => handleCreateProject(vault, audit, agentId, params),
    )
  }

  return server
}
