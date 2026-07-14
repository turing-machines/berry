import { ENV_NAME } from '../../core/secret/index.ts';

// The environment keyring — 12-factor provisioning with the prefix AS
// the declaration: `RATCHET_SECRET_<NAME>=<value>` in the operator's
// environment provisions the secret <NAME>, and nothing else is
// needed — no allowlist beside it, no mapping table (a list kept apart
// from the values is the part everyone forgets). Names are resolved at open and
// frozen (the port's sync-names law); values are read from the live
// environment at the point of use.
const PREFIX = 'RATCHET_SECRET_';

export function envSecrets(env = process.env) {
    const names = Object.keys(env)
        .filter(key => key.startsWith(PREFIX))
        .map(key => key.slice(PREFIX.length))
        .filter(name => ENV_NAME.test(name));
    return Object.freeze({
        names: Object.freeze(names),
        get: async (name: any) => (names.includes(name) ? env[PREFIX + name] : undefined),
    });
}
