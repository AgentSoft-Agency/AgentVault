import type { Vault } from '../core/vault.js'
import type { AuditLogger } from '../audit/audit-logger.js'
import type { SecretMetadata, ToolResult } from '../types.js'

/**
 * Resolves which identity a call runs under.
 *
 * v0.7.0 model: the `agent` param is primary. If absent, the server's
 * `defaultAgent` (from VAULT_DEFAULT_AGENT) is used. If neither is set, the
 * call is rejected — we refuse to guess an identity.
 */
function resolveAgent(
  defaultAgent: string | null,
  param?: string,
): { agent: string } | { error: string } {
  const effective = (param && param.trim().length > 0) ? param.trim() : defaultAgent
  if (!effective) {
    return {
      error:
        'No agent identity for this call. Pass `agent: "<agent-name>"` in the tool arguments, ' +
        'or set VAULT_DEFAULT_AGENT in the MCP server environment to supply a session default.',
    }
  }
  return { agent: effective }
}

async function checkToolAcl(
  vault: Vault,
  audit: AuditLogger,
  defaultAgent: string | null,
  agent: string,
  toolName: string,
  namespace?: string,
  key?: string,
): Promise<ToolResult | null> {
  if (!vault.isToolAllowed(agent, toolName)) {
    const reason = `Tool "${toolName}" not permitted for agent "${agent}"`
    await audit.log({ agent, defaultAgent, tool: toolName, namespace, key, result: 'denied', reason })
    return { isError: true, content: [{ type: 'text', text: `Access denied: ${reason}` }] }
  }
  return null
}

async function denyWithNoAgent(
  audit: AuditLogger,
  defaultAgent: string | null,
  tool: string,
  error: string,
  namespace?: string,
  key?: string,
): Promise<ToolResult> {
  await audit.log({
    agent: '(none)',
    defaultAgent,
    tool,
    namespace,
    key,
    result: 'denied',
    reason: error,
  })
  return { isError: true, content: [{ type: 'text', text: error }] }
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

export async function handleGet(
  vault: Vault,
  audit: AuditLogger,
  defaultAgent: string | null,
  params: { namespace: string; key: string; agent?: string },
): Promise<ToolResult> {
  const resolved = resolveAgent(defaultAgent, params.agent)
  if ('error' in resolved) return denyWithNoAgent(audit, defaultAgent, 'vault_get', resolved.error, params.namespace, params.key)

  const toolDenial = await checkToolAcl(vault, audit, defaultAgent, resolved.agent, 'vault_get', params.namespace, params.key)
  if (toolDenial) return toolDenial

  try {
    const secret = await vault.get(resolved.agent, params.namespace, params.key)
    if (!secret) {
      await audit.log({ agent: resolved.agent, defaultAgent, tool: 'vault_get', namespace: params.namespace, key: params.key, permission: 'read', result: 'allowed', reason: 'not_found' })
      return { content: [{ type: 'text', text: `Secret "${params.key}" not found in ${params.namespace}` }] }
    }
    const parts = [`Value: ${secret.value}`]
    if (secret.metadata) parts.push(`Metadata: ${JSON.stringify(secret.metadata)}`)
    await audit.log({ agent: resolved.agent, defaultAgent, tool: 'vault_get', namespace: params.namespace, key: params.key, permission: 'read', result: 'allowed' })
    return { content: [{ type: 'text', text: parts.join('\n') }] }
  } catch (err) {
    return denialFromError(audit, defaultAgent, resolved.agent, 'vault_get', 'read', err, params.namespace, params.key)
  }
}

export async function handleSet(
  vault: Vault,
  audit: AuditLogger,
  defaultAgent: string | null,
  params: { namespace: string; key: string; value: string; metadata?: SecretMetadata; agent?: string },
): Promise<ToolResult> {
  const resolved = resolveAgent(defaultAgent, params.agent)
  if ('error' in resolved) return denyWithNoAgent(audit, defaultAgent, 'vault_set', resolved.error, params.namespace, params.key)

  const toolDenial = await checkToolAcl(vault, audit, defaultAgent, resolved.agent, 'vault_set', params.namespace, params.key)
  if (toolDenial) return toolDenial

  try {
    await vault.set(resolved.agent, params.namespace, params.key, params.value, params.metadata)
    await audit.log({ agent: resolved.agent, defaultAgent, tool: 'vault_set', namespace: params.namespace, key: params.key, permission: 'write', result: 'allowed' })
    return { content: [{ type: 'text', text: `Secret "${params.key}" saved to ${params.namespace}` }] }
  } catch (err) {
    return denialFromError(audit, defaultAgent, resolved.agent, 'vault_set', 'write', err, params.namespace, params.key)
  }
}

export async function handleDelete(
  vault: Vault,
  audit: AuditLogger,
  defaultAgent: string | null,
  params: { namespace: string; key: string; agent?: string },
): Promise<ToolResult> {
  const resolved = resolveAgent(defaultAgent, params.agent)
  if ('error' in resolved) return denyWithNoAgent(audit, defaultAgent, 'vault_delete', resolved.error, params.namespace, params.key)

  const toolDenial = await checkToolAcl(vault, audit, defaultAgent, resolved.agent, 'vault_delete', params.namespace, params.key)
  if (toolDenial) return toolDenial

  try {
    await vault.delete(resolved.agent, params.namespace, params.key)
    await audit.log({ agent: resolved.agent, defaultAgent, tool: 'vault_delete', namespace: params.namespace, key: params.key, permission: 'delete', result: 'allowed' })
    return { content: [{ type: 'text', text: `Deleted "${params.key}" from ${params.namespace}` }] }
  } catch (err) {
    return denialFromError(audit, defaultAgent, resolved.agent, 'vault_delete', 'delete', err, params.namespace, params.key)
  }
}

export async function handleList(
  vault: Vault,
  audit: AuditLogger,
  defaultAgent: string | null,
  params: { namespace: string; agent?: string },
): Promise<ToolResult> {
  const resolved = resolveAgent(defaultAgent, params.agent)
  if ('error' in resolved) return denyWithNoAgent(audit, defaultAgent, 'vault_list', resolved.error, params.namespace)

  const toolDenial = await checkToolAcl(vault, audit, defaultAgent, resolved.agent, 'vault_list', params.namespace)
  if (toolDenial) return toolDenial

  try {
    const keys = await vault.list(resolved.agent, params.namespace)
    await audit.log({ agent: resolved.agent, defaultAgent, tool: 'vault_list', namespace: params.namespace, permission: 'list', result: 'allowed' })
    if (keys.length === 0) {
      return { content: [{ type: 'text', text: `No secrets found in ${params.namespace}` }] }
    }
    const text = `Secrets in ${params.namespace} (${keys.length}):\n${keys.map((k) => `  - ${k}`).join('\n')}`
    return { content: [{ type: 'text', text }] }
  } catch (err) {
    return denialFromError(audit, defaultAgent, resolved.agent, 'vault_list', 'list', err, params.namespace)
  }
}

export async function handleExists(
  vault: Vault,
  audit: AuditLogger,
  defaultAgent: string | null,
  params: { namespace: string; key: string; agent?: string },
): Promise<ToolResult> {
  const resolved = resolveAgent(defaultAgent, params.agent)
  if ('error' in resolved) return denyWithNoAgent(audit, defaultAgent, 'vault_exists', resolved.error, params.namespace, params.key)

  const toolDenial = await checkToolAcl(vault, audit, defaultAgent, resolved.agent, 'vault_exists', params.namespace, params.key)
  if (toolDenial) return toolDenial

  try {
    const found = await vault.exists(resolved.agent, params.namespace, params.key)
    await audit.log({ agent: resolved.agent, defaultAgent, tool: 'vault_exists', namespace: params.namespace, key: params.key, permission: 'list', result: 'allowed' })
    const text = found
      ? `Secret "${params.key}" exists in ${params.namespace}`
      : `Secret "${params.key}" does not exist in ${params.namespace}`
    return { content: [{ type: 'text', text }] }
  } catch (err) {
    return denialFromError(audit, defaultAgent, resolved.agent, 'vault_exists', 'list', err, params.namespace, params.key)
  }
}

export async function handleCreateProject(
  vault: Vault,
  audit: AuditLogger,
  defaultAgent: string | null,
  params: { name: string; agent?: string },
): Promise<ToolResult> {
  const resolved = resolveAgent(defaultAgent, params.agent)
  if ('error' in resolved) return denyWithNoAgent(audit, defaultAgent, 'vault_create_project', resolved.error, `${params.name}/*`)

  const toolDenial = await checkToolAcl(vault, audit, defaultAgent, resolved.agent, 'vault_create_project', `${params.name}/*`)
  if (toolDenial) return toolDenial

  try {
    await vault.createProject(resolved.agent, params.name)
    await audit.log({ agent: resolved.agent, defaultAgent, tool: 'vault_create_project', namespace: `${params.name}/*`, permission: 'create', result: 'allowed' })
    return {
      content: [
        { type: 'text', text: `Project "${params.name}" created — folder tree provisioned across all configured environments.` },
      ],
    }
  } catch (err) {
    return denialFromError(audit, defaultAgent, resolved.agent, 'vault_create_project', 'create', err, `${params.name}/*`)
  }
}

// ---------------------------------------------------------------------------
// Error helper
// ---------------------------------------------------------------------------

async function denialFromError(
  audit: AuditLogger,
  defaultAgent: string | null,
  agent: string,
  tool: string,
  permission: 'read' | 'write' | 'delete' | 'list' | 'create',
  err: unknown,
  namespace?: string,
  key?: string,
): Promise<ToolResult> {
  const msg = err instanceof Error ? err.message : String(err)
  const isAclDenial = msg.startsWith('Access denied:')
  await audit.log({
    agent,
    defaultAgent,
    tool,
    namespace,
    key,
    permission,
    result: isAclDenial ? 'denied' : 'error',
    reason: msg,
  })
  return { isError: true, content: [{ type: 'text', text: msg }] }
}
