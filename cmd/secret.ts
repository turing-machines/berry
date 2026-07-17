#!/usr/bin/env node
import { FileSecrets } from '../adapters/secret/index.ts';

// The operator's provisioning CLI for the vault keyring (adapters/
// secret) — the OFF-PORT half of the secrets wall: the runtime
// only ever resolves (core/secret/port.ts); this tool is the one hand
// that writes. The VALUE is read from stdin, never argv — argv is
// ps-visible, and a provisioning that leaks in `ps` would defeat the
// wall it serves.
//
//   node cmd/secret.ts set <NAME>    seal a secret (value on stdin)
//   node cmd/secret.ts list          the provisioned NAMES (never values)
//   node cmd/secret.ts rm <NAME>     forget one
//
// Knobs: KEYRING (the vault directory, default ./keyring) and
// KEYRING_KEY (the passphrase — required; scrypt-derived key, salt
// per vault). Environment secrets (RATCHET_SECRET_<NAME>) need no
// CLI: the prefix is the provisioning.
const usage = 'usage: node cmd/secret.ts set <NAME> (value on stdin) | list | rm <NAME>   — needs KEYRING_KEY';
const [verb = "", name] = process.argv.slice(2);
if (!['set', 'list', 'rm'].includes(verb) || ((verb === 'set' || verb === 'rm') && !name)) {
    console.error(usage);
    process.exit(1);
}
if (!process.env.KEYRING_KEY) {
    console.error('secret: KEYRING_KEY is not set — the vault has no passphrase to open under');
    process.exit(1);
}
const vault = new FileSecrets({ dir: process.env.KEYRING ?? 'keyring', passphrase: process.env.KEYRING_KEY });

if (verb === 'list') {
    const names = vault.names;
    console.log(names.length === 0 ? '(the vault is empty)' : names.join('\n'));
} else if (verb === 'rm') {
    vault.forget(name);
    console.log(`forgotten ${name}`);
} else {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    const value = Buffer.concat(chunks).toString('utf8').replace(/\n$/, '');
    if (value.length === 0) {
        console.error('secret: an empty value — pipe it in, e.g.  echo -n "$KEY" | node cmd/secret.ts set NAME');
        process.exit(1);
    }
    vault.put(name, value);
    console.log(`sealed ${name} (${value.length} chars) — it rides every call's env from the next exec`);
}
