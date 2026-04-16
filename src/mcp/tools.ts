import type { Vault } from '../core/vault.js'
import type { SecretMetadata, ToolResult } from '../types.js'

export async function handleGet(
  vault: Vault,
  agentId: string,
  params: { namespace: string; key: string },
): Promise<ToolResult> {
  try {
    const secret = await vault.get(agentId, params.namespace, params.key)
    if (!secret) {
      return { content: [{ type: 'text', text: `Secret "${params.key}" not found in ${params.namespace}` }] }
    }
    const parts = [`Value: ${secret.value}`]
    if (secret.metadata) {
      parts.push(`Metadata: ${JSON.stringify(secret.metadata)}`)
    }
    return { content: [{ type: 'text', text: parts.join('\n') }] }
  } catch (err) {
    return {
      isError: true,
      content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
    }
  }
}

export async function handleSet(
  vault: Vault,
  agentId: string,
  params: { namespace: string; key: string; value: string; metadata?: SecretMetadata },
): Promise<ToolResult> {
  try {
    await vault.set(agentId, params.namespace, params.key, params.value, params.metadata)
    return { content: [{ type: 'text', text: `Secret "${params.key}" saved to ${params.namespace}` }] }
  } catch (err) {
    return {
      isError: true,
      content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
    }
  }
}

export async function handleDelete(
  vault: Vault,
  agentId: string,
  params: { namespace: string; key: string },
): Promise<ToolResult> {
  try {
    await vault.delete(agentId, params.namespace, params.key)
    return { content: [{ type: 'text', text: `Deleted "${params.key}" from ${params.namespace}` }] }
  } catch (err) {
    return {
      isError: true,
      content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
    }
  }
}

export async function handleList(
  vault: Vault,
  agentId: string,
  params: { namespace: string },
): Promise<ToolResult> {
  try {
    const keys = await vault.list(agentId, params.namespace)
    if (keys.length === 0) {
      return { content: [{ type: 'text', text: `No secrets found in ${params.namespace}` }] }
    }
    const text = `Secrets in ${params.namespace} (${keys.length}):\n${keys.map(k => `  - ${k}`).join('\n')}`
    return { content: [{ type: 'text', text }] }
  } catch (err) {
    return {
      isError: true,
      content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
    }
  }
}

export async function handleExists(
  vault: Vault,
  agentId: string,
  params: { namespace: string; key: string },
): Promise<ToolResult> {
  try {
    const found = await vault.exists(agentId, params.namespace, params.key)
    const text = found
      ? `Secret "${params.key}" exists in ${params.namespace}`
      : `Secret "${params.key}" does not exist in ${params.namespace}`
    return { content: [{ type: 'text', text }] }
  } catch (err) {
    return {
      isError: true,
      content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
    }
  }
}

export async function handleCreateProject(
  vault: Vault,
  agentId: string,
  params: { name: string },
): Promise<ToolResult> {
  try {
    await vault.createProject(agentId, params.name)
    return {
      content: [
        { type: 'text', text: `Project "${params.name}" created — folder tree provisioned across all configured environments.` },
      ],
    }
  } catch (err) {
    return {
      isError: true,
      content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
    }
  }
}
