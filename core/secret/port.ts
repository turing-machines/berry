// The keyring port — the operator's NAMED secret broker (a wall,
// CANON §11 test 1): one operator, no owner axis — the
// port is shaped so an owner axis can wrap it later without changing
// a caller.
//
// Why a port at all: the journal is forever (§10), and every door
// path lands on it — so a credential the model must SPEAK to use is a
// credential archived for eternity, once per time it is
// spoken. The keyring is the one path a value can take that
// never crosses M: the operator provisions a NAMED secret outside the
// machine, the computer adapter resolves it at the exec boundary and
// injects it into the call's environment, the tool reads $NAME. The
// model sees NAMES (they are honest machine state — /machine lists
// them); it never needs the value in its mouth.
//
// The contract every keyring adapter owes:
//
//   names          readonly string[] — the provisioned NAMES, listable
//                  SYNCHRONOUSLY (the machine views are sync) and never
//                  the values. May be live (a vault provisioned mid-run
//                  shows its new name on the next read) or frozen at
//                  open (an environment does not change under a
//                  process) — the reader never caches it.
//   get(name)      Promise<string | undefined> — the value, resolved
//                  at the POINT OF USE (decrypt-per-get keeps plaintext
//                  residence to the exec that needed it); undefined
//                  means "not provisioned". An empty string is a
//                  DEFINED value (a pass-through is honored, never
//                  skipped), distinct from undefined.
//
// READ-ONLY at this port: the runtime only resolves. Provisioning
// (put/forget) is an adapter's own off-port surface, driven by the
// operator's CLI (cmd/secret.ts) — never by the machine, never by the
// model (trust is never self-granted, §11 test 1).
//
// Names are UPPER_SNAKE ([A-Z][A-Z0-9_]*): they land in a process
// environment, and the environment's own convention is the law here.
// Named ENV_NAME, not NAME_RULE — the registry's names are lowercase
// kebab under its OWN rule (core/registry), and two same-named constants
// of opposite shape would be a legibility trap; the identifier says which
// namespace it walls.
export const ENV_NAME = /^[A-Z][A-Z0-9_]*$/;

// The contract every keyring adapter owes (READ-ONLY at this port; the
// runtime only resolves — provisioning is the operator's off-port CLI).
export interface Keyring {
    /**
     * The provisioned NAMES, listable SYNCHRONOUSLY (the machine views
     * are sync) and never the values. May be live or frozen at open —
     * the reader never caches it.
     */
    readonly names: readonly string[];
    /**
     * The value, resolved at the POINT OF USE; undefined means "not
     * provisioned". An empty string is a DEFINED value, distinct from
     * undefined.
     */
    get(name: string): Promise<string | undefined>;
}
