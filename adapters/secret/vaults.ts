import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { extractSecrets, ENV_NAME } from '../../core/secret/index.ts';
import { FileSecrets } from './secret-file.ts';

// The per-principal vaults — the owner axis the keyring port left room
// for (core/secret/port.ts: "shaped so an owner axis can wrap it later
// without changing a caller"). Every principal the server admits gets
// an encrypted vault directory of their own (secret-file envelopes,
// one machine passphrase — the wall holds the key, never the user) and
// a quarantine beside it for credentials that arrived without a name.
//
// Two faces, deliberately separate:
//
//   ring        the PORT face — a live union keyring over every
//               principal's vault, mounted into the computer beside
//               the machine keyring. Names are honest machine state
//               (/machine lists them); values resolve at the exec
//               boundary like any keyring's. Collisions resolve by
//               sorted principal — and the machine vault is layered
//               FIRST in serve, so no member ever shadows the
//               operator's name for everyone (SECURITY.md names what
//               this room-sharing means).
//   the rest    the MANAGER face — world-side provisioning (seal,
//               forget, quarantine, adopt, discard, intake), driven by
//               the server's /vault doors and the wire's intake. It is
//               a wall's control panel, never a machine door: the
//               vault exists precisely because values must not cross
//               M, so a doors-built manager would defeat it (§11).
//
// intake() is the wire's metal detector: the one point where a pasted
// credential is not yet on the eternal journal. A NAME=value paste
// seals directly (re-pasting a name rotates it — the newest value
// wins); a bare paste whose SHAPE names its service (a BotFather
// token, a ghp_) seals under the shape's own name — the name a human
// would write; only a shapeless bare paste quarantines under a minted
// Q<n> until its owner names it; every found value is replaced in the
// line BEFORE the line becomes machine state. Deterministic regex,
// never the model — trust is not self-granted (§11 test 1) — and
// deliberately conservative: what the scent misses still meets the
// sentry (machine/pin.ts).
const QUARANTINE = 'quarantine';
const Q_ID = /^Q([0-9]+)$/;

// A principal's directory name — the wire's principal alphabet is
// [a-z0-9._-] for static tokens and `user:<id>` from the identity
// service; anything outside it flattens to '_' (distinct principals
// collide on slug only when they differ solely by unsafe characters —
// not a shape either channel mints). Dot-only results are refused
// outright: a principal must never walk the path.
function slugOf(principal: any) {
    if (typeof principal !== 'string' || principal.length === 0) throw new Error('vaults: a principal is required');
    const safe = principal.replace(/[^A-Za-z0-9._-]/g, '_');
    if (/^\.+$/.test(safe)) throw new Error(`vaults: "${principal}" cannot name a vault`);
    return safe;
}

const hintOf = (value: any) => `…${value.slice(-4)}`;

export function openVaults({ dir, passphrase, quota = 64 }: any) {
    const held = new Map(); // slug -> { vault, quarantine }
    const open = (principal: any) => {
        const slug = slugOf(principal);
        let entry = held.get(slug);
        if (entry === undefined) {
            entry = {
                vault: new FileSecrets({ dir: join(dir, slug), passphrase }),
                quarantine: new FileSecrets({ dir: join(dir, slug, QUARANTINE), passphrase }),
            };
            held.set(slug, entry);
        }
        return entry;
    };
    // The union walks the directory live (the port's live-names canon):
    // a vault sealed over the door shows its name on the next read.
    const vaults = () =>
        (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : [])
            .filter(found => found.isDirectory())
            .map(found => found.name)
            .sort()
            .map(slug => open(slug).vault);

    // — the MANAGER face: the /vault doors' verbs, principal-scoped —
    const seal = (principal: any, name: any, value: any) => {
        if (!ENV_NAME.test(name ?? '')) throw new Error(`vaults: "${name}" — names are UPPER_SNAKE ([A-Z][A-Z0-9_]*)`);
        if (typeof value !== 'string' || value.length === 0) throw new Error('vaults: an empty value seals nothing');
        // The shelf wall (VAULT_QUOTA): NEW names past it are refused in
        // words; re-sealing a standing name (rotation) always lands. The
        // quarantine deliberately has no wall — a credential in flight is
        // never leaked to the journal because a count said so; its own
        // door (adopt/discard) is the pressure valve. 0 disarms.
        const room = open(principal).vault;
        if (quota > 0 && !room.names.includes(name) && room.names.length >= quota) {
            throw new Error(`vaults: ${room.names.length} names sealed — the VAULT_QUOTA wall; forget one, or reuse a name`);
        }
        room.put(name, value);
    };
    // The quarantine mints monotonic ids over its own directory —
    // Q<n> wears the envelope like any name, so the value rests as
    // encrypted as a sealed one while it waits to be named.
    const quarantine = (principal: any, value: any) => {
        if (typeof value !== 'string' || value.length === 0) throw new Error('vaults: an empty value quarantines nothing');
        const room = open(principal).quarantine;
        const next = room.names.reduce((top: any, name: any) => Math.max(top, Number(Q_ID.exec(name)?.[1] ?? 0)), 0) + 1;
        const id = `Q${next}`;
        room.put(id, value);
        return { id, hint: hintOf(value) };
    };

    return Object.freeze({
        // — the PORT face: what the computer mounts —
        ring: Object.freeze({
            get names() {
                return Object.freeze([...new Set(vaults().flatMap(vault => vault.names))]);
            },
            get: async (name: any) => {
                for (const vault of vaults()) {
                    const value = await vault.get(name);
                    if (value !== undefined) return value;
                }
                return undefined;
            },
        }),

        seal,
        quarantine,
        names: (principal: any) => open(principal).vault.names,
        forget(principal: any, name: any) {
            open(principal).vault.forget(name);
        },
        // Listing decrypts to show the last four characters — this is
        // the manager's own surface, not the port (whose names() never
        // decrypts): an owner deciding what Q3 IS needs the hint.
        async quarantined(principal: any) {
            const room = open(principal).quarantine;
            const listed = [];
            for (const id of [...room.names].sort((a, b) => Number(Q_ID.exec(a)?.[1] ?? 0) - Number(Q_ID.exec(b)?.[1] ?? 0))) {
                const value = await room.get(id);
                if (value !== undefined) listed.push({ id, hint: hintOf(value) });
            }
            return listed;
        },
        async adopt(principal: any, id: any, name: any) {
            const { vault, quarantine: room } = open(principal);
            const value = Q_ID.test(id ?? '') ? await room.get(id) : undefined;
            if (value === undefined) throw new Error(`vaults: nothing quarantined as "${id}"`);
            if (!ENV_NAME.test(name ?? '')) throw new Error(`vaults: "${name}" — names are UPPER_SNAKE ([A-Z][A-Z0-9_]*)`);
            vault.put(name, value);
            room.forget(id);
        },
        discard(principal: any, id: any) {
            if (Q_ID.test(id ?? '')) open(principal).quarantine.forget(id);
        },

        // — the wire's intake: recognition by core, the medium's verbs
        //   here, and the line rewritten before it becomes M —
        intake(principal: any, text: any) {
            const found = extractSecrets(text);
            if (found.length === 0) return { text, sealed: [], quarantined: [] };
            const sealed = [];
            const quarantined = [];
            let redacted = text;
            for (const { name, value } of found) {
                let placeholder;
                if (name !== null) {
                    // Straight past the quota wall, deliberately: intake
                    // is safety, not provisioning comfort — a credential
                    // must never ride to the eternal journal because a
                    // COUNT said the shelf was full (the /vault door is
                    // where VAULT_QUOTA holds).
                    open(principal).vault.put(name, value);
                    sealed.push(name);
                    // SEALED = act. The machine caught a NAMED credential and
                    // provisioned it in one step — no human step remains. The
                    // marker is a DIRECTIVE, not a description: a marker that
                    // merely describes ("tools read $X") leaves the model
                    // dithering over whether the key is really there — it must
                    // say the provisioning is COMPLETE. It reads as the machine's
                    // own voice (it names its own act) so it is not mistaken for
                    // the user pasting a bracket.
                    placeholder = `[sealed to the keyring as ${name} — the machine caught a credential in this line and provisioned it; it rides every call's env now as $${name}. Provisioning is COMPLETE: nothing to confirm and no value to find — use $${name} and proceed.]`;
                } else {
                    const kept = quarantine(principal, value);
                    quarantined.push(kept);
                    // QUARANTINED = wait. A bare value arrived with no name, so
                    // it is held UNNAMED and no call can read it — this is the
                    // ONE intake outcome with a pending human step. The contrast
                    // with the sealed marker is deliberate and sharp: the agent
                    // reads one as "go", the other as "wait for the operator".
                    placeholder = `[credential quarantined as ${kept.id} (${kept.hint}) — it arrived with NO name, so it is held unnamed and no call can read it yet. This one WAITS on a human: its owner names it in the vault (adopt) to seal; do not use it until then.]`;
                }
                redacted = redacted.split(value).join(placeholder);
            }
            return { text: redacted, sealed, quarantined };
        },
    });
}
