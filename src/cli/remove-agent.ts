import {
  loadContext,
  saveAcl,
  saveConfig,
  getAdminAccessToken,
  deleteIdentity,
  removeIdentityFromWorkspace,
  removeAgentFromAcl,
} from './admin-ops.js'

interface Args {
  name?: string
  keepIdentity?: boolean
}

function parseArgs(argv: string[]): Args {
  const args: Args = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (!a) continue
    if (a === '--keep-identity') {
      args.keepIdentity = true
    } else if (!a.startsWith('--') && !args.name) {
      args.name = a
    }
  }
  return args
}

export async function runRemoveAgent(argv: string[]): Promise<void> {
  const args = parseArgs(argv)

  if (!args.name) {
    console.error('Usage: agent-vault remove-agent <name> [--keep-identity]')
    console.error('  --keep-identity  strip from ACL + config but leave the Infisical identity intact')
    process.exit(1)
  }

  const ctx = await loadContext()

  const identity = ctx.config.adapter.agentIdentities[args.name]
  if (!identity) {
    console.error(
      `Agent "${args.name}" is not registered in vault-config.yaml. Nothing to remove.`,
    )
    process.exit(1)
  }

  const baseUrl = ctx.config.adapter.connection.siteUrl
  if (!baseUrl) {
    console.error('vault-config.yaml is missing adapter.connection.siteUrl.')
    process.exit(1)
  }

  console.log(`\nAuthenticating as admin identity...`)
  const token = await getAdminAccessToken(ctx.config)
  console.log('  OK')

  // Remove from existing workspaces first — otherwise the identity is deleted
  // but workspace membership records may linger.
  const projectNames = Object.keys(ctx.state.workspaces)
  if (projectNames.length > 0) {
    console.log(`\nRemoving from ${projectNames.length} workspace(s)...`)
    for (const project of projectNames) {
      const workspaceId = ctx.state.workspaces[project]!
      process.stdout.write(`  ${project} (${workspaceId}) ... `)
      try {
        await removeIdentityFromWorkspace(baseUrl, token, workspaceId, identity.identityId)
        console.log('OK')
      } catch (err) {
        console.log(`FAILED: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
  }

  // Delete the Infisical identity (unless --keep-identity).
  if (!args.keepIdentity) {
    console.log(`\nDeleting Infisical identity ${identity.identityId}...`)
    try {
      await deleteIdentity(baseUrl, token, identity.identityId)
      console.log('  OK')
    } catch (err) {
      console.log(`  FAILED: ${err instanceof Error ? err.message : String(err)}`)
      console.log('  Continuing — ACL/config will be updated regardless.')
    }
  } else {
    console.log(`\nKeeping Infisical identity ${identity.identityId} (--keep-identity).`)
  }

  // Strip from config + ACL.
  delete ctx.config.adapter.agentIdentities[args.name]
  removeAgentFromAcl(ctx, args.name)

  await saveConfig(ctx)
  await saveAcl(ctx)

  console.log('')
  console.log(`Removed agent "${args.name}".`)
  console.log(`  Updated: ${ctx.configPath}`)
  console.log(`  Updated: ${ctx.aclPath}`)
}
