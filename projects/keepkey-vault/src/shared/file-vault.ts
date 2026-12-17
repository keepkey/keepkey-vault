export const FILE_VAULT_LIMIT = 64 * 1024 * 1024
export type FileVaultAction = 'encrypt' | 'decrypt'
export type FileVaultResult = 'saved' | 'cancelled' | 'disabled' | 'device' | 'busy' | 'invalid' | 'exists' | 'failed'
