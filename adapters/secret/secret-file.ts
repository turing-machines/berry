import { mkdirSync, readdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createCipheriv, createDecipheriv, scryptSync, randomBytes } from 'node:crypto';
import { ENV_NAME } from '../../core/secret/index.ts';

// The vault keyring — named secrets encrypted at rest. One
// file per NAME (`<NAME>.enc` = ivHex:tagHex:ctHex), AES-256-GCM
// under a key scrypt-derived from the operator's passphrase over a
// per-vault random salt (`.salt`) — a weak passphrase is costly to
// brute-force against a stolen directory. The NAME rides in the GCM
// additional-authenticated-data: renaming `A.enc` to `B.enc` to make
// a tool receive another secret under a different name FAILS to
// decrypt — tamper-evident, never silently wrong.
//
// names() lists the directory (never decrypts); get() decrypts at the
// POINT OF USE, so plaintext residence is the one exec that asked.
// put/forget/rotate are OFF-PORT — the operator's CLI (cmd/secret.ts)
// provisions; the runtime only resolves (the port's read-only law).
export class FileSecrets {
    #dir;
    #key;

    constructor({ dir, passphrase }: any) {
        if (typeof passphrase !== 'string' || passphrase.length === 0) {
            throw new Error('secret-file: a non-empty passphrase is required (KEYRING_KEY)');
        }
        this.#dir = dir;
        mkdirSync(dir, { recursive: true });
        const saltFile = join(dir, '.salt');
        const salt = existsSync(saltFile)
            ? Buffer.from(readFileSync(saltFile, 'utf8').trim(), 'hex')
            : (() => {
                  const fresh = randomBytes(16);
                  writeFileSync(saltFile, fresh.toString('hex'), { mode: 0o600 });
                  return fresh;
              })();
        this.#key = scryptSync(passphrase, salt, 32);
    }

    // The port's sync-names law is honored by the medium itself: the
    // directory listing IS the name list, no decryption spent.
    get names() {
        return Object.freeze(
            readdirSync(this.#dir)
                .filter(file => file.endsWith('.enc'))
                .map(file => file.slice(0, -4))
                .filter(name => ENV_NAME.test(name)),
        );
    }

    async get(name: any) {
        const file = join(this.#dir, `${name}.enc`);
        if (!ENV_NAME.test(name) || !existsSync(file)) return undefined;
        const parts = readFileSync(file, 'utf8').split(':');
        if (parts.length !== 3) throw new Error(`secret-file: corrupt envelope for ${name}`);
        const [iv, tag, ciphertext] = parts as [string, string, string];
        const decipher = createDecipheriv('aes-256-gcm', this.#key, Buffer.from(iv, 'hex'));
        decipher.setAAD(Buffer.from(name, 'utf8')); // the name is bound in — a renamed envelope refuses
        decipher.setAuthTag(Buffer.from(tag, 'hex'));
        return Buffer.concat([decipher.update(Buffer.from(ciphertext, 'hex')), decipher.final()]).toString('utf8');
    }

    // — OFF-PORT: the operator's provisioning, never the runtime's. —

    put(name: any, value: any) {
        if (!ENV_NAME.test(name)) throw new Error(`secret-file: "${name}" — names are UPPER_SNAKE ([A-Z][A-Z0-9_]*)`);
        const iv = randomBytes(12);
        const cipher = createCipheriv('aes-256-gcm', this.#key, iv);
        cipher.setAAD(Buffer.from(name, 'utf8'));
        const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
        writeFileSync(join(this.#dir, `${name}.enc`), `${iv.toString('hex')}:${cipher.getAuthTag().toString('hex')}:${ciphertext.toString('hex')}`, {
            mode: 0o600,
        });
    }

    forget(name: any) {
        rmSync(join(this.#dir, `${name}.enc`), { force: true });
    }
}
