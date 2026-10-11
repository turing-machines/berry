import type {OAuthImportFormat} from '../mcp/authorization.ts'
import {hasKeys, isObject} from '../../utils/object.ts'

// Public client and scopes observed in official CLI v1.1.26's authorization
// request. The export omits its issuer/client; this explicit profile supplies
// them, never a guessed endpoint from the credential or an agent argument.
export const higgsfieldCLI = Object.freeze({clientId: 'sRGCQJvvJkPrrtRj', scopes: ['email', 'profile', 'offline_access', 'user:org:read']})
export const higgsfieldCredentialImport: OAuthImportFormat = {
  label: 'Import Higgsfield CLI credentials',
  description: 'Paste the JSON from the official Higgsfield CLI credentials.json. Berry takes over token refresh in Secrets. Stop using that copied credential in the CLI. Account and workspace access still require provider verification.',
  decode(value) {
    const record: unknown = JSON.parse(value)
    if (!isObject(record) || !hasKeys(record, ['access_token', 'auth_version', 'expires_at', 'refresh_token', 'scope', 'token_type'])
      || record.auth_version !== 2 || typeof record.access_token !== 'string' || typeof record.refresh_token !== 'string'
      || typeof record.token_type !== 'string' || record.token_type.toLowerCase() !== 'bearer' || typeof record.scope !== 'string'
      || typeof record.expires_at !== 'number' || !Number.isSafeInteger(record.expires_at) || record.expires_at <= 0
      || !Number.isSafeInteger(record.expires_at * 1000)) throw new Error('Unsupported Higgsfield CLI credential export')
    return {tokens: {access_token: record.access_token, refresh_token: record.refresh_token, token_type: record.token_type, scope: record.scope},
      expiresAt: record.expires_at * 1000}
  },
}
