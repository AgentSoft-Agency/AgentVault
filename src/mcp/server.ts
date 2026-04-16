import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import type { Vault } from '../core/vault.js'
import type { AuditLogger } from '../audit/audit-logger.js'
import { handleGet, handleSet, handleDelete, handleList, handleExists, handleCreateProject } from './tools.js'

/**
 * v0.7.0 model: identity is provided by the `agent` parameter on every call,
 * with an optional session-level fallback from `VAULT_DEFAULT_AGENT`.
 *
 *   - If `defaultAgent` is set: we can filter `tools/list` to only the tools
 *     that identity can use (matching v0.6.0 UX for dedicated-agent sessions).
 *     `agent` param stays optional on calls.
 *   - If `defaultAgent` is null: we register all tools (can't pre-filter without
 *     knowing who's calling). `agent` param is effectively required — handlers
 *     reject calls that don't provide it.
 */
export function createMcpServer(
  vault: Vault,
  defaultAgent: string | null,
  version: string,
  audit: AuditLogger,
): McpServer {
  const agentSchema = defaultAgent
    ? z
        .string()
        .optional()
        .describe(
          `Optional. The agent identity this call runs as. Overrides the server default ("${defaultAgent}"). ` +
            'Each agent has their own ACL for namespace access and tool availability.',
        )
    : z
        .string()
        .describe(
          'Required. The agent identity this call runs as. Determines ACL access. ' +
            'No server default is configured — every call must declare an identity.',
        )

  const server = new McpServer(
    { name: 'agent-vault', version },
    {
      instructions: [
        'Secure vault for managing secrets. Namespace format: {project}/{env}/{domain}/{key}.',
        defaultAgent
          ? `Default agent identity: "${defaultAgent}". Override per call with \`agent: "<name>"\` when dispatching.`
          : 'Every call must pass `agent: "<name>"` — no session default is set.',
        'Agent ACL controls both namespace access and which tools you can invoke.',
      ].join(' '),
    },
  )

  // When we know the default, we can pre-filter the registered tool set so the
  // MCP client's tools/list reflects what's actually callable. Without a default
  // we have no identity at registration time — all tools are registered and the
  // runtime check in handlers does the enforcement.
  const allow = (tool: string): boolean =>
    defaultAgent === null ? true : vault.isToolAllowed(defaultAgent, tool)

  if (allow('vault_get')) {
    server.registerTool(
      'vault_get',
      {
        description: 'Read a secret by namespace and key',
        inputSchema: {
          namespace: z.string().describe('Namespace path {project}/{env}/{domain}, e.g. "ecommerce/dev/backend"'),
          key: z.string().describe('Secret key name'),
          agent: agentSchema,
        },
      },
      async (params) => handleGet(vault, audit, defaultAgent, params),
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
          agent: agentSchema,
        },
      },
      async (params) => {
        const metadata = (params.description || params.tags)
          ? { description: params.description, tags: params.tags, createdBy: params.agent ?? defaultAgent ?? '(unknown)' }
          : { createdBy: params.agent ?? defaultAgent ?? '(unknown)' }
        return handleSet(vault, audit, defaultAgent, {
          namespace: params.namespace,
          key: params.key,
          value: params.value,
          metadata,
          agent: params.agent,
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
          agent: agentSchema,
        },
      },
      async (params) => handleDelete(vault, audit, defaultAgent, params),
    )
  }

  if (allow('vault_list')) {
    server.registerTool(
      'vault_list',
      {
        description: 'List secret keys in a namespace (values are not returned)',
        inputSchema: {
          namespace: z.string().describe('Namespace path to list'),
          agent: agentSchema,
        },
      },
      async (params) => handleList(vault, audit, defaultAgent, params),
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
          agent: agentSchema,
        },
      },
      async (params) => handleExists(vault, audit, defaultAgent, params),
    )
  }

  if (allow('vault_create_project')) {
    server.registerTool(
      'vault_create_project',
      {
        description:
          'Bootstrap a new agent-vault project — creates a new Infisical workspace with ' +
          'all configured environments, grants all agent identities membership, and creates ' +
          'the standard domain folder tree per env. Requires the "create" permission.',
        inputSchema: {
          name: z.string().describe('Project name (used as top-level folder, e.g. "ecommerce")'),
          agent: agentSchema,
        },
      },
      async (params) => handleCreateProject(vault, audit, defaultAgent, params),
    )
  }

  return server
}
