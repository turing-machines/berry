import { layered } from '../../core/secret/index.ts';
import { envSecrets } from './secret-env.ts';
import { FileSecrets } from './secret-file.ts';

// The keyring adapter — ONE home for the port's media and the
// composition every root mounts (the model/ precedent: the wire
// dialect has one home; an adapter never imports a sibling, so the
// media live here as files, not as sibling folders). The operator's
// two media:
//
//   RATCHET_SECRET_<NAME>=<value>   the environment (12-factor; the
//                                   prefix IS the provisioning)
//   KEYRING=<dir> + KEYRING_KEY=<passphrase>
//                                   the encrypted vault (secret-file;
//                                   cmd/secret.ts provisions it)
//
// Layered vault-over-env: a vaulted name shadows an env name — the
// deliberate medium wins. Null when NOTHING is provisioned, so a
// keyringless machine mounts no broker at all and the computer's
// surface says so honestly.
export function openSecrets(env = process.env) {
    const fromEnv = envSecrets(env);
    const vault =
        typeof env.KEYRING_KEY === 'string' && env.KEYRING_KEY !== ''
            ? new FileSecrets({ dir: env.KEYRING ?? 'keyring', passphrase: env.KEYRING_KEY })
            : null;
    const ring = layered(vault, fromEnv);
    return ring.names.length > 0 || vault !== null ? ring : null;
}

export { layered } from '../../core/secret/index.ts';
export { envSecrets } from './secret-env.ts';
export { FileSecrets } from './secret-file.ts';
export { openVaults } from './vaults.ts';
