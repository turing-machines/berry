import { join } from "node:path"
import type { KeyCustody, SecretStore } from "../world/secrets.ts"
import { SealedFileSecrets } from "../adapters/secrets/sealed-file.ts"
import { KeyFileCustody } from "../adapters/secrets/key-file-custody.ts"
import { HashiCorpVaultSecrets } from "../adapters/secrets/hashicorp-vault.ts"
import { OnePasswordConnectSecrets } from "../adapters/secrets/onepassword-connect.ts"

/** The vendors a composition may name, as the catalog names a model's: where the machine's secrets rest. */
export const SECRET_VENDORS = ["sealed-file", "hashicorp-vault", "1password-connect"] as const

type Read = Readonly<{ get(name: string): string | undefined }>

const required = (environment: Read, name: string, vendor: string): string => {
  const value = environment.get(name)
  if (value === undefined || value === "") throw new Error(`BERRY_SECRETS=${vendor} needs ${name}`)
  return value
}

/** The store the composition's secrets rest in, chosen by name (`BERRY_SECRETS`, the sealed file by default) and
 * composed explicitly: a vendor's adapter reads its own variables, the sealed store its directory beside the record
 * and its key custody. A custody the host composes (the platform keychain on Desktop, the Cloud's on a hosted machine)
 * takes precedence over the key file; a store a host passes whole takes precedence over any name. */
export function composedSecretStore(environment: Read, directory: string, context: string, composed: Readonly<{ store?: SecretStore; custody?: KeyCustody }> = {}): SecretStore {
  if (composed.store !== undefined) return composed.store
  const vendor = environment.get("BERRY_SECRETS") ?? "sealed-file"
  switch (vendor) {
    case "sealed-file": {
      const custodyName = environment.get("BERRY_SECRETS_CUSTODY") ?? (composed.custody === undefined ? "key-file" : composed.custody.kind)
      if (composed.custody !== undefined && custodyName !== composed.custody.kind) throw new Error(`BERRY_SECRETS_CUSTODY=${custodyName}, but the host composed the ${composed.custody.kind} custody`)
      if (composed.custody === undefined && custodyName !== "key-file") throw new Error(`BERRY_SECRETS_CUSTODY=${custodyName} is composed by its host (Desktop or the Cloud); a standalone runtime keeps the key-file custody`)
      const custody = composed.custody ?? new KeyFileCustody(environment.get("BERRY_SECRETS_KEY_FILE") ?? join(directory, "secrets.key"))
      return new SealedFileSecrets(join(directory, "secrets"), custody, context)
    }
    case "hashicorp-vault": {
      const namespace = environment.get("BERRY_SECRETS_VAULT_NAMESPACE")
      return new HashiCorpVaultSecrets({ address: required(environment, "BERRY_SECRETS_VAULT_ADDR", vendor), token: required(environment, "BERRY_SECRETS_VAULT_TOKEN", vendor),
        mount: environment.get("BERRY_SECRETS_VAULT_MOUNT") ?? "secret", prefix: environment.get("BERRY_SECRETS_VAULT_PREFIX") ?? `berry/${context}/`, ...(namespace === undefined ? {} : { namespace }) })
    }
    case "1password-connect":
      return new OnePasswordConnectSecrets({ url: required(environment, "BERRY_SECRETS_OP_URL", vendor), token: required(environment, "BERRY_SECRETS_OP_TOKEN", vendor),
        vault: required(environment, "BERRY_SECRETS_OP_VAULT", vendor), prefix: environment.get("BERRY_SECRETS_OP_PREFIX") ?? `berry-${context}-` })
    default:
      // The plaintext secrets file this variable once named is gone: a value rests sealed, or in a vendor's vault.
      throw new Error(`BERRY_SECRETS names where the machine's secrets rest: ${SECRET_VENDORS.join(", ")}; not ${JSON.stringify(vendor)}. A plaintext secrets file is no longer read: put each secret with \`npm run secret -- put NAME --use <where>\``)
  }
}
