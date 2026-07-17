#!/usr/bin/env node
import { access } from 'node:fs/promises';
import { parseKek, rewrapKeys } from '../adapters/store-shred/index.ts';

// The KEK rotation — the master turns, the vault stays kilobytes:
// rewrap every key in
// a vault directory under a new named master — bare legacy keys and
// retiring-KEK keys alike. No journal or blob ciphertext is touched:
// the KEK only ever encrypted keys. A compromised master is answered
// in seconds, not in a re-encryption campaign.
//
//   node cmd/vault.ts rotate <keysdir> --to <id>=<hex64> [--from <id>=<hex64>]...
//
// Mint a KEK: openssl rand -hex 32. Serve with SHRED_KEK=<id>=<hex64>;
// keep the retiring one readable during rollout via SHRED_KEK_RETIRED.
const usage = 'usage: node cmd/vault.ts rotate <keysdir> --to <id>=<hex64> [--from <id>=<hex64>]...';
const [verb, dir] = process.argv.slice(2);
if (verb !== 'rotate' || !dir) {
    console.error(usage);
    process.exit(1);
}
try {
    await access(dir);
} catch {
    console.error(`vault: no key directory at ${dir} — nothing wears an envelope that does not exist`);
    process.exit(1);
}

let to;
const from = [];
try {
    const args = process.argv.slice(4);
    for (let i = 0; i < args.length; i += 2) {
        const value = args[i + 1];
        if (value === undefined) throw new Error(usage);
        if (args[i] === '--to') to = parseKek(value);
        else if (args[i] === '--from') from.push(parseKek(value));
        else throw new Error(usage);
    }
    if (to === undefined) throw new Error(usage);
} catch (e: any) {
    console.error(String(e.message ?? e));
    process.exit(1);
}

try {
    const swept = await rewrapKeys(dir, { to, from });
    console.log(
        `vault: ${swept.rewrapped} key(s) rewrapped under "${to.id}", ${swept.current} already current` +
            (swept.skipped ? `, ${swept.skipped} skipped (not shred keys)` : ''),
    );
} catch (e: any) {
    console.error(`vault: rotate failed, the vault is unchanged past the named key: ${String(e.message ?? e)}`);
    process.exit(1);
}
