import {
  loadContext,
  saveAcl,
  saveConfig,
  getAdminAccessToken,
  createAgentIdentity,
  addIdentityToWorkspace,
  addAgentToAcl,
} from './admin-ops.js'
import { BUILTIN_ROLES } from '../acl/roles.js'

const VALID_DOMAINS = ['backend', 'frontend', 'mobile', 'devops', 'qa', 'shared']

interface Args {
  name?: string
  domain?: string
  role?: string
}

function parseArgs(argv: string[]): Args {
  const args: Args = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (!a) continue
    if (a === '--domain' && argv[i + 1]) {
      args.domain = argv[i + 1]
      i++
    } else if (a === '--role' && argv[i + 1]) {
      args.role = argv[i + 1]
      i++
    } else if (!a.startsWith('--') && !args.name) {
      args.name = a
    }
  }
  return args
}

export async function runAddAgent(argv: string[]): Promise<void> {
  const args = parseArgs(argv)

  if (!args.name || !args.domain || !args.role) {
    console.error('Usage: agent-vault add-agent <name> --domain <domain> --role <role>')
    console.error(`  domains: ${VALID_DOMAINS.join(', ')}`)
    console.error(`  roles (built-in): ${Object.keys(BUILTIN_ROLES).join(', ')}`)
    console.error('  Custom roles defined in vault-acl.yaml are also accepted.')
    process.exit(1)
  }

  if (!VALID_DOMAINS.includes(args.domain)) {
    console.error(`Invalid domain "${args.domain}". Valid: ${VALID_DOMAINS.join(', ')}`)
    process.exit(1)
  }

  const ctx = await loadContext()

  // Validate role exists (either built-in or custom).
  const effectiveRoles = { ...BUILTIN_ROLES, ...(ctx.acl.roles ?? {}) }
  if (!effectiveRoles[args.role]) {
    console.error(
      `Unknown role "${args.role}". ` +
        `Available: ${Object.keys(effectiveRoles).join(', ')}. ` +
        `Define custom roles in vault-acl.yaml under the \`roles:\` section.`,
    )
    process.exit(1)
  }

  // Check if agent is already registered.
  if (ctx.config.adapter.agentIdentities[args.name]) {
    console.error(
      `Agent "${args.name}" already registered (has entry in vault-config.yaml). ` +
        `Use \`agent-vault rotate ${args.name}\` to refresh credentials, or ` +
        `\`agent-vault remove-agent ${args.name}\` first if you want to re-provision.`,
    )
    process.exit(1)
  }

  const baseUrl = ctx.config.adapter.connection.siteUrl
  const organizationId = ctx.config.adapter.connection.organizationId
  if (!baseUrl || !organizationId) {
    console.error('vault-config.yaml is missing adapter.connection.siteUrl or organizationId.')
    process.exit(1)
  }

  console.log(`\nAuthenticating as admin identity...`)
  const token = await getAdminAccessToken(ctx.config)
  console.log(`  OK`)

  const identityName = `vault-${args.name}`
  console.log(`\nProvisioning ${identityName} in Infisical...`)
  const identity = await createAgentIdentity(baseUrl, token, identityName, organizationId)
  console.log(`  OK (identityId=${identity.identityId})`)

  // Update config + ACL.
  ctx.config.adapter.agentIdentities[args.name] = identity
  addAgentToAcl(ctx, args.name, args.domain, args.role)

  await saveConfig(ctx)
  await saveAcl(ctx)
  console.log(`\nUpdated ${ctx.configPath}`)
  console.log(`Updated ${ctx.aclPath}`)

  // Add to existing workspaces so the new agent can immediately access their
  // own domain/env in every project that's already been created.
  const projectNames = Object.keys(ctx.state.workspaces)
  if (projectNames.length > 0) {
    console.log(`\nAdding to ${projectNames.length} existing workspace(s)...`)
    for (const project of projectNames) {
      const workspaceId = ctx.state.workspaces[project]!
      process.stdout.write(`  ${project} (${workspaceId}) ... `)
      try {
        await addIdentityToWorkspace(baseUrl, token, workspaceId, identity.identityId)
        console.log('OK')
      } catch (err) {
        console.log(`FAILED: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
  }

  console.log('')
  console.log(`Added agent "${args.name}" with domain=${args.domain}, role=${args.role}.`)
}
