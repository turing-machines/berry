import {existsSync, realpathSync} from 'node:fs'
import {resolve} from 'node:path'
import {SecretVault} from '../adapters/secrets/vault.ts'

export function stateSecrets(state: string): SecretVault {
  return new SecretVault((existsSync(state) ? realpathSync(state) : resolve(state)) + '.secrets')
}
