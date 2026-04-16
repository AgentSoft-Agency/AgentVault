import type { Vault } from '../core/vault.js'
import type { AuditLogger } from '../audit/audit-logger.js'
import type { SecretMetadata, ToolResult } from '../types.js'

/**
 * Shared pre-flight: tool-level ACL check against the claimed identity + session identity.
 * Returns null when allowed; returns a denial ToolResult (and logs to audit) when blocked.
 */
async function checkToolAcl(
  vault: Vault,
  audit: AuditLogger,
  sessionAgent: string,
  claimedAgent: string,
  toolName: string,
  namespace?: string,
  key?: string,
): Promise<ToolResult | null> {
  if (!vault.isToolAllowed(sessionAgent, toolName, claimedAgent)) {
    const reason = `Tool "${toolName}" not permitted for ${claimedAgent === sessionAgent ? `agent "${sessionAgent}"` : `claimed identity "${claimedAgent}" (session: "${sessionAgent}")`}`
    await audit.log({
      sessionAgent,
      claimedAgent,
      tool: toolName,
      namespace,
      key,
      result: 'denied',
      reason,
    })
    return {
      isError: true,
      content: [{ type: 'text', text: `Access denied: ${reason}` }],
    }
  }
  return null
}

function asAgentOrSelf(sessionAgent: string, claimed?: string): string {
  return claimed && claimed.length > 0 ? claimed : sessionAgent
}

export async function handleGet(
  vault: Vault,
  audit: AuditLogger,
  agentId: string,
  params: { namespace: string; key: string; as_agent?: string },
): Promise<ToolResult> {
  const claimed = asAgentOrSelf(agentId, params.as_agent)
  const toolAclDenial = await checkToolAcl(vault, audit, agentId, claimed, 'vault_get', params.namespace, params.key)
  if (toolAclDenial) return toolAclDenial

  try {
    const secret = await vault.get(agentId, params.namespace, params.key, claimed)
    if (!secret) {
      await audit.log({ sessionAgent: agentId, claimedAgent: claimed, tool: 'vault_get', namespace: params.namespace, key: params.key, permission: 'read', result: 'allowed', reason: 'not_found' })
      return { content: [{ type: 'text', text: `Secret "${params.key}" not found in ${params.namespace}` }] }
    }
    const parts = [`Value: ${secret.value}`]
    if (secret.metadata) parts.push(`Metadata: ${JSON.stringify(secret.metadata)}`)
    await audit.log({ sessionAgent: agentId, claimedAgent: claimed, tool: 'vault_get', namespace: params.namespace, key: params.key, permission: 'read', result: 'allowed' })
    return { content: [{ type: 'text', text: parts.join('\n') }] }
  } catch (err) {
    return denialFromError(audit, agentId, claimed, 'vault_get', 'read', err, params.namespace, params.key)
  }
}

export async function handleSet(
  vault: Vault,
  audit: AuditLogger,
  agentId: string,
  params: { namespace: string; key: string; value: string; metadata?: SecretMetadata; as_agent?: string },
): Promise<ToolResult> {
  const claimed = asAgentOrSelf(agentId, params.as_agent)
  const toolAclDenial = await checkToolAcl(vault, audit, agentId, claimed, 'vault_set', params.namespace, params.key)
  if (toolAclDenial) return toolAclDenial

  try {
    await vault.set(agentId, params.namespace, params.key, params.value, params.metadata, claimed)
    await audit.log({ sessionAgent: agentId, claimedAgent: claimed, tool: 'vault_set', namespace: params.namespace, key: params.key, permission: 'write', result: 'allowed' })
    return { content: [{ type: 'text', text: `Secret "${params.key}" saved to ${params.namespace}` }] }
  } catch (err) {
    return denialFromError(audit, agentId, claimed, 'vault_set', 'write', err, params.namespace, params.key)
  }
}

export async function handleDelete(
  vault: Vault,
  audit: AuditLogger,
  agentId: string,
  params: { namespace: string; key: string; as_agent?: string },
): Promise<ToolResult> {
  const claimed = asAgentOrSelf(agentId, params.as_agent)
  const toolAclDenial = await checkToolAcl(vault, audit, agentId, claimed, 'vault_delete', params.namespace, params.key)
  if (toolAclDenial) return toolAclDenial

  try {
    await vault.delete(agentId, params.namespace, params.key, claimed)
    await audit.log({ sessionAgent: agentId, claimedAgent: claimed, tool: 'vault_delete', namespace: params.namespace, key: params.key, permission: 'delete', result: 'allowed' })
    return { content: [{ type: 'text', text: `Deleted "${params.key}" from ${params.namespace}` }] }
  } catch (err) {
    return denialFromError(audit, agentId, claimed, 'vault_delete', 'delete', err, params.namespace, params.key)
  }
}

export async function handleList(
  vault: Vault,
  audit: AuditLogger,
  agentId: string,
  params: { namespace: string; as_agent?: string },
): Promise<ToolResult> {
  const claimed = asAgentOrSelf(agentId, params.as_agent)
  const toolAclDenial = await checkToolAcl(vault, audit, agentId, claimed, 'vault_list', params.namespace)
  if (toolAclDenial) return toolAclDenial

  try {
    const keys = await vault.list(agentId, params.namespace, claimed)
    await audit.log({ sessionAgent: agentId, claimedAgent: claimed, tool: 'vault_list', namespace: params.namespace, permission: 'list', result: 'allowed' })
    if (keys.length === 0) {
      return { content: [{ type: 'text', text: `No secrets found in ${params.namespace}` }] }
    }
    const text = `Secrets in ${params.namespace} (${keys.length}):\n${keys.map((k) => `  - ${k}`).join('\n')}`
    return { content: [{ type: 'text', text }] }
  } catch (err) {
    return denialFromError(audit, agentId, claimed, 'vault_list', 'list', err, params.namespace)
  }
}

export async function handleExists(
  vault: Vault,
  audit: AuditLogger,
  agentId: string,
  params: { namespace: string; key: string; as_agent?: string },
): Promise<ToolResult> {
  const claimed = asAgentOrSelf(agentId, params.as_agent)
  const toolAclDenial = await checkToolAcl(vault, audit, agentId, claimed, 'vault_exists', params.namespace, params.key)
  if (toolAclDenial) return toolAclDenial

  try {
    const found = await vault.exists(agentId, params.namespace, params.key, claimed)
    await audit.log({ sessionAgent: agentId, claimedAgent: claimed, tool: 'vault_exists', namespace: params.namespace, key: params.key, permission: 'list', result: 'allowed' })
    const text = found
      ? `Secret "${params.key}" exists in ${params.namespace}`
      : `Secret "${params.key}" does not exist in ${params.namespace}`
    return { content: [{ type: 'text', text }] }
  } catch (err) {
    return denialFromError(audit, agentId, claimed, 'vault_exists', 'list', err, params.namespace, params.key)
  }
}

export async function handleCreateProject(
  vault: Vault,
  audit: AuditLogger,
  agentId: string,
  params: { name: string; as_agent?: string },
): Promise<ToolResult> {
  const claimed = asAgentOrSelf(agentId, params.as_agent)
  const toolAclDenial = await checkToolAcl(vault, audit, agentId, claimed, 'vault_create_project', `${params.name}/*`)
  if (toolAclDenial) return toolAclDenial

  try {
    await vault.createProject(agentId, params.name, claimed)
    await audit.log({ sessionAgent: agentId, claimedAgent: claimed, tool: 'vault_create_project', namespace: `${params.name}/*`, permission: 'create', result: 'allowed' })
    return {
      content: [
        { type: 'text', text: `Project "${params.name}" created — folder tree provisioned across all configured environments.` },
      ],
    }
  } catch (err) {
    return denialFromError(audit, agentId, claimed, 'vault_create_project', 'create', err, `${params.name}/*`)
  }
}

// ---------------------------------------------------------------------------
// Error handling helper — distinguishes ACL denials from adapter/infra errors
// ---------------------------------------------------------------------------

async function denialFromError(
  audit: AuditLogger,
  sessionAgent: string,
  claimedAgent: string,
  tool: string,
  permission: 'read' | 'write' | 'delete' | 'list' | 'create',
  err: unknown,
  namespace?: string,
  key?: string,
): Promise<ToolResult> {
  const msg = err instanceof Error ? err.message : String(err)
  const isAclDenial = msg.startsWith('Access denied:')
  await audit.log({
    sessionAgent,
    claimedAgent,
    tool,
    namespace,
    key,
    permission,
    result: isAclDenial ? 'denied' : 'error',
    reason: msg,
  })
  return {
    isError: true,
    content: [{ type: 'text', text: msg }],
  }
}
