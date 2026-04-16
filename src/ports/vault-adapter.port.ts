import type { Secret, SecretMetadata, AdapterConfig } from '../types.js'

export interface AuthToken {
  [key: string]: unknown
}

export interface VaultAdapter {
  initialize(config: AdapterConfig): Promise<void>
  healthCheck(): Promise<boolean>
  authenticate(agentId: string): Promise<AuthToken>
  // Authenticate as the workspace-admin identity configured in AdapterConfig.adminIdentity.
  // Used for privileged ops (project creation) that per-agent identities can't perform.
  authenticateAdmin(): Promise<AuthToken>
  get(token: AuthToken, path: string): Promise<Secret | null>
  set(token: AuthToken, path: string, value: string, metadata?: SecretMetadata): Promise<void>
  delete(token: AuthToken, path: string): Promise<void>
  list(token: AuthToken, namespace: string): Promise<string[]>
  exists(token: AuthToken, path: string): Promise<boolean>
  // Bootstrap a new agent-vault project: create the folder tree
  // /{project}/{backend,frontend,mobile,devops,qa,shared} in every listed environment.
  createProject(token: AuthToken, projectName: string, environments: string[]): Promise<void>
}
