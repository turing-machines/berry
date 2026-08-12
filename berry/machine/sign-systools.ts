import type { JsonValue } from "../core/json.ts"
import { fault } from "../core/fault.ts"
import { verifySignature } from "../core/sign.ts"
import type { Signers } from "../ports/signer.ts"
import { IDENTITY_SIGNER } from "../ports/signer.ts"
import { SYS_SIGN } from "./systool-table.ts"
import type { SystoolHandler } from "./systools.ts"
import { requirePin } from "./systools.ts"

/**
 * The sys_sign handler (§15): wired to the composition signers and
 * granted only when composition supplies them (§19.6). Signing crosses
 * no external boundary — recovery recomputes through this same handler
 * instead of recording `indeterminate`, and interruption cancels
 * cleanly. Settlement verifies the signature BEFORE commit: an
 * unverifiable signature is unrepresentable in a committed result.
 */
export const signSystools = (signers: Signers): Readonly<{ [tool: string]: SystoolHandler }> => ({
  [SYS_SIGN]: async ({ message }) => {
    const input = message.input as Readonly<{ [key: string]: JsonValue }>
    const name = typeof input["signer"] === "string" ? input["signer"] : IDENTITY_SIGNER
    const signer = signers[name]
    if (signer === undefined) {
      throw fault("signer_unknown", {
        observed: name,
        granted: Object.keys(signers).sort(),
        mend: "name a granted signer, or omit signer to use the machine's identity key",
      })
    }
    const over = requirePin(message.targets, "block")
    const value = signer.sign(over)
    // §15 sys_sign law 4: `over` must equal the pin, and the one pure
    // reader must answer true, or nothing commits — a defective signer
    // settles the call as its fault, never as a signature.
    if (value.over !== over || value.key !== signer.key || !verifySignature(value)) {
      throw fault("signature_unverifiable", { over, signer: name })
    }
    return { field: "signature", value: { alg: value.alg, key: value.key, over: value.over, sig: value.sig } }
  },
})
