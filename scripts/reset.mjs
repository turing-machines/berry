// npm run reset -- <email> — zero the machine, keep the account.
//
// Wipes everything the machine OWNS — the journal (episodes, bindings,
// parked agents), the blob plane, the scheduler's standing intents,
// the task plane's log, the machine's own /tmp scratch — and touches
// the identity database only to READ: the email must name an existing
// account there, or the reset refuses (the guard against zeroing the
// wrong deployment). The account itself is never written.
//
// Honest limit, named: files the MODEL wrote into the world through
// the computer (reports, logs, artifacts on the host) are the world's
// and not enumerable from here — the journal that knew about them is
// exactly what this script erases.
//
// Env resolution mirrors scripts/dev.mjs: a real .env wins, dev
// defaults fill only what is absent.
import { readFileSync, readdirSync, rmSync } from 'node:fs';
import net from 'node:net';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(ROOT, 'package.json'));

function dotenv() {
    try {
        const parsed = {};
        for (const line of readFileSync(join(ROOT, '.env'), 'utf8').split('\n')) {
            const cut = line.indexOf('=');
            if (line.trim().startsWith('#') || cut <= 0) continue;
            parsed[line.slice(0, cut).trim()] = line
                .slice(cut + 1)
                .trim()
                .replace(/^["']|["']$/g, '');
        }
        return parsed;
    } catch {
        return {};
    }
}

const fromEnvFile = dotenv();
const knob = name => process.env[name] ?? fromEnvFile[name];
const API_PORT = knob('PORT') ?? '9420';
const STORE = knob('STORE') ?? 'postgres://ratchet:ratchet_dev@localhost:5434/ratchet';
const SCHEDULE = knob('SCHEDULE') ?? join(ROOT, 'intents.jsonl');
const TASKS = knob('TASKS') ?? join(ROOT, 'tasks.jsonl');
const AUTH_DB = knob('AUTH_DB') ?? 'postgres://ratchet:ratchet_dev@localhost:5434/ratchet_auth';

const email = process.argv[2];
if (!email || !email.includes('@')) {
    console.error('usage: npm run reset -- <account email>   (wipes the machine; the account stays)');
    process.exit(1);
}

function portOpen(host, port, timeoutMs = 700) {
    return new Promise(resolveOpen => {
        const socket = net.connect({ host, port });
        const done = answer => {
            socket.destroy();
            resolveOpen(answer);
        };
        socket.once('connect', () => done(true));
        socket.once('error', () => done(false));
        socket.setTimeout(timeoutMs, () => done(false));
    });
}

// A running machine parks agents back to the journal on shutdown —
// wiping under it would resurrect what was just erased. Refuse.
if (await portOpen('127.0.0.1', Number(API_PORT))) {
    console.error(`the machine answers on :${API_PORT} — stop it first (a live machine re-parks its agents over a wiped journal)`);
    process.exit(1);
}

// The guard: the email must name an account in the identity database.
// Read-only — the reset never writes a byte of identity.
const pg = require('pg');
{
    const auth = new pg.Pool({ connectionString: AUTH_DB });
    let found;
    try {
        const { rows } = await auth.query('SELECT email FROM "user" WHERE email = $1', [email]);
        found = rows.length > 0;
    } catch (e) {
        console.error(`cannot read the identity database at ${AUTH_DB} — ${String(e.message ?? e)}`);
        console.error('is postgres up? (npm run dev starts the dev compose)');
        process.exit(1);
    } finally {
        await auth.end();
    }
    if (!found) {
        console.error(`no account "${email}" in the identity database — refusing to wipe (the wrong-deployment guard)`);
        process.exit(1);
    }
}
console.log(`account ${email} found — it stays; wiping the machine:`);

// The journal + the blob plane — by store kind, the same fork the
// runners make (a postgres URL or a JSONL path).
if (STORE.startsWith('postgres://') || STORE.startsWith('postgresql://')) {
    const pool = new pg.Pool({ connectionString: STORE });
    try {
        // tolerate a store never opened: no tables is already clean
        await pool.query('TRUNCATE ratchet_journal RESTART IDENTITY').catch(() => {});
        await pool.query('TRUNCATE ratchet_blobs').catch(() => {});
        await pool.query('UPDATE ratchet_fence SET epoch = 0 WHERE id = 1').catch(() => {});
        console.log(`  journal + blobs truncated, fence rewound (${STORE.replace(/\/\/[^@]*@/, '//')})`);
    } finally {
        await pool.end();
    }
} else {
    rmSync(STORE, { force: true });
    rmSync(`${STORE}.blobs`, { recursive: true, force: true });
    console.log(`  journal + blobs removed (${STORE})`);
}

// The operator planes' little logs: standing intents and tasks.
for (const [name, file] of [
    ['intents', SCHEDULE],
    ['tasks', TASKS],
]) {
    rmSync(file, { force: true });
    console.log(`  ${name} removed (${file})`);
}

// The machine's own /tmp scratch (attach staging, test journals) —
// its prefixes, nothing else's.
const scratch = readdirSync('/tmp').filter(name => name.startsWith('ratchet-')).map(name => join('/tmp', name));
for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
console.log(`  /tmp scratch removed (${scratch.length} dir(s))`);

console.log('done — the next boot is episode zero. Files the model wrote elsewhere on the host are the world\'s and were not touched.');
