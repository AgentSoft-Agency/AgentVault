import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import type { Vault } from '../core/vault.js'
import { handleGet, handleSet, handleDelete, handleList, handleExists, handleCreateProject } from './tools.js'

export function createMcpServer(vault: Vault, agentId: string, version: string): McpServer {
  const server = new McpServer(
    { name: 'agent-vault', version },
    {
      instructions: [
        'Secure vault for managing secrets (API keys, tokens, credentials).',
        'Namespace format: {project}/{env}/{domain}/{key} — e.g. "ecommerce/dev/backend/STRIPE_KEY".',
        'Use vault_get/vault_set/vault_list for secret CRUD. Use vault_create_project to bootstrap a new project.',
        'Access is scoped by your agent identity, domain, and env.',
      ].join(' '),
    },
  )

  // Tool-level ACL — skip registration for tools the agent cannot use.
  // Agents not listed in the ACL `tools` map get every tool (backward-compatible).
  const allow = (tool: string): boolean => vault.isToolAllowed(agentId, tool)

  if (allow('vault_get')) {
    server.registerTool(
      'vault_get',
      {
        description: 'Read a secret by namespace and key',
        inputSchema: {
          namespace: z.string().describe('Namespace path {project}/{env}/{domain}, e.g. "ecommerce/dev/backend"'),
          key: z.string().describe('Secret key name'),
        },
      },
      async (params) => handleGet(vault, agentId, params),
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
        },
      },
      async (params) => {
        const metadata = (params.description || params.tags)
          ? { description: params.description, tags: params.tags, createdBy: agentId }
          : { createdBy: agentId }
        return handleSet(vault, agentId, {
          namespace: params.namespace,
          key: params.key,
          value: params.value,
          metadata,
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
        },
      },
      async (params) => handleDelete(vault, agentId, params),
    )
  }

  if (allow('vault_list')) {
    server.registerTool(
      'vault_list',
      {
        description: 'List secret keys in a namespace (values are not returned)',
        inputSchema: {
          namespace: z.string().describe('Namespace path to list'),
        },
      },
      async (params) => handleList(vault, agentId, params),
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
        },
      },
      async (params) => handleExists(vault, agentId, params),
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
        },
      },
      async (params) => handleCreateProject(vault, agentId, params),
    )
  }

  return server
}
