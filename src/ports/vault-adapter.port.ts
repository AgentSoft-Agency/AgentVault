import type { Secret, SecretMetadata, AdapterConfig } from '../types.js'

export interface AuthToken {
  [key: string]: unknown
}

export interface VaultAdapter {
  initialize(config: AdapterConfig): Promise<void>
  healthCheck(): Promise<boolean>
  authenticate(agentId: string): Promise<AuthToken>
  get(token: AuthToken, path: string): Promise<Secret | null>
  set(token: AuthToken, path: string, value: string, metadata?: SecretMetadata): Promise<void>
  delete(token: AuthToken, path: string): Promise<void>
  list(token: AuthToken, namespace: string): Promise<string[]>
  exists(token: AuthToken, path: string): Promise<boolean>
}
