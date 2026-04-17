# Changelog

All notable changes to this project will be documented in this file. See [standard-version](https://github.com/conventional-changelog/standard-version) for commit guidelines.

## 0.8.0 (2026-04-17)


### ⚠ BREAKING CHANGES

* per-call agent identity; VAULT_DEFAULT_AGENT optional fallback
* user-scoped config by default (XDG Base Directory Spec)
* one agent-vault project now maps 1:1 to one Infisical
workspace. `adapter.connection.projectId` is replaced by `organizationId`;
initial workspace is no longer provisioned by setup — devops creates one
on-demand via the MCP tool `vault_create_project`.

Why: user needs a single MCP instance to manage many projects (each an
isolated Infisical workspace), and the MCP itself must be able to bootstrap
them from zero. Setup only provisions org-level identities; workspaces,
environments, folder trees, and identity memberships are all created at
runtime by the admin identity.

What changed:
- AdapterConfig drops projectId, adds organizationId.
- AgentIdentity gains identityId (needed to grant workspace membership).
- New VaultState type + StateStore persist project→workspaceId mapping
  in a runtime-mutable vault-state.json (config stays immutable).
- VaultAdapter port is backend-agnostic: CRUD methods take explicit
  (workspaceId, env, folderPath, secretName) primitives. createProject
  returns the new workspaceId.
- Vault parses {project}/{env}/{domain}/{key} → resolves workspaceId
  via StateStore → routes to adapter. Drops global/* namespace entirely.
- InfisicalAdapter.createProject creates workspace, envs, identity
  memberships, and folder trees in one orchestrated flow.
- Setup wizard asks only for siteUrl, admin JWT, orgId, default envs.
  No workspace prompt, no initial project. Writes empty vault-state.json.
- MCP tool descriptions updated to reflect the 4-segment namespace.

Co-Authored-By: Claude Opus 4.7 (1M context) <noreply@anthropic.com>
* namespace format changed from {project}/{domain}/{key} to
{project}/{env}/{domain}/{key}. v0.1.0 configs and ACLs are incompatible —
re-run `agent-vault setup` to migrate.

Why: a single MCP instance should serve multiple agent-vault projects, and
domain agents need env isolation (dev/qa/prod) instead of one flat namespace.

What changed:
- ACL engine gains {env} template, resolved from the agent's pinned env.
- Infisical adapter parses env from namespace path and maps to native
  Infisical environments (not folders) for proper isolation.
- New MCP tool `vault_create_project` bootstraps folder trees across all
  configured envs, gated by a new `create` permission.
- Separate workspace-admin identity (adminIdentity in config) used for
  project creation — per-agent identities lack folder-create permission.
- Setup wizard prompts for env list + default env, makes initial project
  optional, and provisions a dedicated vault-admin identity.
- VAULT_PROJECT and VAULT_ENV are now optional; namespaces are fully
  qualified by the caller.
- Adapter tests updated for 4-segment semantics and new createProject flow.

Co-Authored-By: Claude Opus 4.7 (1M context) <noreply@anthropic.com>

### Features

* 4-segment namespace with env dimension and vault_create_project 20f46b9
* ACL config parser with validation 007f1dd
* ACL engine with domain resolution, wildcard overrides fbb82f2
* **acl:** add role templates (built-in + user-defined) 6e6678b
* advisory as_agent identity for in-session multi-agent workflows 0949971
* CLI entry point with MCP server and command routing e286bf9
* **cli:** lifecycle commands — add-agent, remove-agent, roles list/show 15647a3
* credential rotation CLI command c4eca7d
* default ACL config and Docker Compose for Infisical 96fe5a8
* define core types and VaultAdapter port interface 31b0828
* **detection:** scan agent .md files and map agentflow by convention b02fb89
* health check CLI command 23a2c1c
* Infisical adapter with Universal Auth and CRUD 84f94f3
* interactive setup command for Infisical provisioning 62146a0
* MCP server factory with Zod-validated tool registration 6d19cea
* MCP tool handlers for vault CRUD operations af96879
* per-call agent identity; VAULT_DEFAULT_AGENT optional fallback 180f28d
* public exports for @agentsoft/agent-vault 8cb1eba
* scaffold @agentsoft/agent-vault package 6395444
* **setup:** agent detection + interactive selection + role-based config 91abd90
* **setup:** env-var fallbacks for non-interactive connection config d8c53b1
* tool-level ACL + fix clientSecret response shape f80a4aa
* user-scoped config by default (XDG Base Directory Spec) a0d93eb
* Vault orchestrator with ACL-enforced CRUD 6b602e4
* workspace-per-project model with on-demand MCP project creation d2a500d


### Bug Fixes

* **acl:** vault_exists requires list permission, not read 744edec
* **cli:** health/rotate use the shared config resolver + v0.7.0 setup doc 8a7a9b4
