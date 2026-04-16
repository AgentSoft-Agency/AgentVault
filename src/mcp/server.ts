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
        'Use vault_get to read secrets, vault_set to write, vault_list to discover.',
        'Access is scoped by your agent identity and domain namespace.',
      ].join(' '),
    },
  )

  server.registerTool(
    'vault_get',
    {
      description: 'Read a secret by namespace and key',
      inputSchema: {
        namespace: z.string().describe('Namespace path (e.g., "my-app/backend" or "global/agent/my-agent")'),
        key: z.string().describe('Secret key name'),
      },
    },
    async (params) => handleGet(vault, agentId, params),
  )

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

  server.registerTool(
    'vault_create_project',
    {
      description:
        'Bootstrap a new agent-vault project — creates folder tree ' +
        '/{name}/{backend,frontend,mobile,devops,qa,shared} across all configured environments. ' +
        'Requires "create" permission (typically granted only to devops agents).',
      inputSchema: {
        name: z.string().describe('Project name (used as top-level folder, e.g. "ecommerce")'),
      },
    },
    async (params) => handleCreateProject(vault, agentId, params),
  )

  return server
}
