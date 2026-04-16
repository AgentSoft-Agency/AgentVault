import type { Secret, SecretMetadata, AdapterConfig } from '../types.js'

export interface AuthToken {
  [key: string]: unknown
}

/**
 * Backend-agnostic vault adapter.
 *
 * Methods take routing primitives as explicit parameters:
 *   - workspaceIdentifier: backend-specific ID (Infisical workspace UUID, HashiVault namespace, etc.)
 *   - environment: env slug (dev/qa/prod)
 *   - folderPath: hierarchy path within the env (e.g. "/backend", "/backend/stripe")
 *   - secretName: leaf key name
 *
 * Vault resolves the agent-vault namespace ({project}/{env}/{domain}/{key}) into these
 * primitives before calling the adapter, so adapters never need to know about agent-vault
 * namespace conventions — only their backend's object model.
 */
export interface VaultAdapter {
  initialize(config: AdapterConfig): Promise<void>
  healthCheck(): Promise<boolean>

  // ----- Authentication -----

  authenticate(agentId: string): Promise<AuthToken>
  /** Authenticate as the configured adminIdentity. Required for project/workspace bootstrap. */
  authenticateAdmin(): Promise<AuthToken>

  // ----- Secret CRUD (uses agent token) -----

  get(
    token: AuthToken,
    workspaceIdentifier: string,
    environment: string,
    folderPath: string,
    secretName: string,
  ): Promise<Secret | null>

  set(
    token: AuthToken,
    workspaceIdentifier: string,
    environment: string,
    folderPath: string,
    secretName: string,
    value: string,
    metadata?: SecretMetadata,
  ): Promise<void>

  delete(
    token: AuthToken,
    workspaceIdentifier: string,
    environment: string,
    folderPath: string,
    secretName: string,
  ): Promise<void>

  list(
    token: AuthToken,
    workspaceIdentifier: string,
    environment: string,
    folderPath: string,
  ): Promise<string[]>

  exists(
    token: AuthToken,
    workspaceIdentifier: string,
    environment: string,
    folderPath: string,
    secretName: string,
  ): Promise<boolean>

  // ----- Admin ops (uses admin token) -----

  /**
   * Bootstrap a new agent-vault project:
   *   1. Create a backend workspace identified by `name`
   *   2. Create each listed environment inside it
   *   3. Grant all configured identities (agents + admin) membership
   *   4. Create the standard domain folder structure per env
   *
   * Returns the workspace identifier, which Vault persists in state so subsequent
   * get/set/etc calls can route to this workspace.
   */
  createProject(
    token: AuthToken,
    name: string,
    environments: string[],
  ): Promise<string>
}
