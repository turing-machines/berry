#!/usr/bin/env node
// The load harness — the fleet under synthetic weight, offline (stub
// model, stub embedder: no wire, no spend). Three phases, each a
// number SCALING.md until now only projected:
//
//   provision storm   N first-logins race the fleet — births/s, p95
//   wake storm        the fleet restarts and every account knocks at
//                     once — re-stand p95 off the fleet's own ledger
//   sustained input   world lines against standing machines — answer
//                     rate, INTAKE 429s, pod RSS under pressure
//
//   LOAD_N=500 LOAD_PODS=4 npm run load
//
// Knobs: LOAD_N accounts (default 200), LOAD_PODS (default 4),
// LOAD_STORM concurrent knocks (default 50), LOAD_INPUTS lines per
// machine in phase C (default 5). The report lands on stdout and in
// reports/load-<stamp>.json.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const N = Number(process.env.LOAD_N ?? 200);
const PODS = Number(process.env.LOAD_PODS ?? 4);
const STORM = Number(process.env.LOAD_STORM ?? 50);
const INPUTS = Number(process.env.LOAD_INPUTS ?? 5);

const freePort = () =>
    new Promise(done => {
        const probe = createServer();
        probe.listen(0, () => {
            const port = probe.address().port;
            probe.close(() => done(port));
        });
    });

// the identity stand-in: any tok-<name> names account <name>
const fakeAuth = port =>
    new Promise(done => {
        const server = createServer((req, res) => {
            const held = (req.headers.authorization ?? '').replace(/^Bearer tok-/, '');
            res.writeHead(held === '' ? 401 : 200, { 'content-type': 'application/json' });
            res.end(held === '' ? '{}' : JSON.stringify({ user: { id: held } }));
        });
        server.listen(port, () => done(server));
    });

const quantiles = samples => {
    if (samples.length === 0) return null;
    const sorted = [...samples].sort((a, b) => a - b);
    const at = p => sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
    return { count: sorted.length, p50: at(50), p95: at(95), max: sorted[sorted.length - 1] };
};

// bounded fan-out: STORM knocks in flight, the rest queue
async function storm(items, run) {
    const results = [];
    let next = 0;
    await Promise.all(
        Array.from({ length: Math.min(STORM, items.length) }, async () => {
            while (next < items.length) {
                const item = items[next++];
                results.push(await run(item));
            }
        }),
    );
    return results;
}

async function startFleet(env) {
    const child = spawn(process.execPath, [join(REPO, 'cloud', 'fleet.ts')], {
        cwd: REPO,
        env: { ...process.env, ...env },
        stdio: ['ignore', 'ignore', 'inherit'],
    });
    for (let i = 0; i < 300; i++) {
        try {
            const alive = await fetch(`http://127.0.0.1:${env.PORT}/healthz`);
            if (alive.ok && (await alive.text()) === 'ratchet-fleet') return child;
        } catch {}
        await new Promise(tick => setTimeout(tick, 100));
    }
    child.kill('SIGKILL');
    throw new Error('the fleet never answered /healthz');
}

const stop = child =>
    new Promise(done => {
        child.on('exit', () => done());
        child.kill('SIGTERM');
        setTimeout(() => {
            child.kill('SIGKILL');
            done();
        }, 30_000).unref();
    });

const dir = mkdtempSync(join(tmpdir(), 'berry-load-'));
const accountsFile = join(dir, 'accounts.json');
writeFileSync(accountsFile, '{}');
const authPort = await freePort();
const fleetPort = await freePort();
const auth = await fakeAuth(authPort);
const env = {
    PORT: String(fleetPort),
    AUTH_URL: `http://127.0.0.1:${authPort}`,
    AUTH_CACHE_MS: '60000',
    FLEET_DIR: join(dir, 'fleet'),
    FLEET_MODEL: 'stub',
    FLEET_EMBED_URL: 'stub',
    FLEET_GATEWAY_URL: 'http://127.0.0.1:1/v1', // never dialed: the stub thinks offline
    FLEET_GATEWAY_ACCOUNTS: accountsFile,
    FLEET_PORT_BASE: String(20000 + Math.floor(Math.random() * 20000)),
    FLEET_PODS: String(PODS),
    FLEET_POD_BASE: String(await freePort()),
    FLEET_TOKEN: 'load-ops',
    FLEET_IDLE_S: '3600', // nobody parks mid-measurement
    LOG: '', // the fleet's own exhaust would drown the report
};
const base = `http://127.0.0.1:${fleetPort}`;
const as = name => ({ authorization: `Bearer tok-${name}` });
const names = Array.from({ length: N }, (_, i) => `u${i}`);
const report = { at: new Date().toISOString(), n: N, pods: PODS, storm: STORM };

console.error(`load: ${N} accounts, ${PODS} pods, ${STORM} concurrent knocks — standing the fleet`);
let fleet = await startFleet(env);
try {
    // ── phase A: the provision storm ─────────────────────────────────
    let t0 = Date.now();
    const births = await storm(names, async name => {
        const from = Date.now();
        const res = await fetch(`${base}/whoami`, { headers: as(name) });
        return { ok: res.status === 200, ms: Date.now() - from };
    });
    const provisionWall = Date.now() - t0;
    report.provision = {
        wall_ms: provisionWall,
        births_per_s: Number((N / (provisionWall / 1000)).toFixed(1)),
        failed: births.filter(b => !b.ok).length,
        latency_ms: quantiles(births.map(b => b.ms)),
    };
    console.error(`load: provisioned ${N} in ${provisionWall} ms (${report.provision.births_per_s}/s, p95 ${report.provision.latency_ms.p95} ms)`);

    // ── phase B: the wake storm — restart, then everyone knocks ─────
    await stop(fleet);
    fleet = await startFleet(env);
    t0 = Date.now();
    const wakes = await storm(names, async name => {
        const from = Date.now();
        const res = await fetch(`${base}/whoami`, { headers: as(name) });
        return { ok: res.status === 200, ms: Date.now() - from };
    });
    const wakeWall = Date.now() - t0;
    const eye = await (await fetch(`${base}/fleet`, { headers: { authorization: 'Bearer load-ops' } })).json();
    report.wake = {
        wall_ms: wakeWall,
        failed: wakes.filter(w => !w.ok).length,
        knock_ms: quantiles(wakes.map(w => w.ms)),
        // the fleet's own wake ledger — what the ops eye trends
        wake_ms: eye.wake_ms,
        pods: eye.pods,
    };
    console.error(`load: wake storm over in ${wakeWall} ms (knock p95 ${report.wake.knock_ms.p95} ms, fleet wake p95 ${eye.wake_ms?.p95 ?? '—'} ms)`);

    // ── phase C: sustained input against every standing machine ─────
    t0 = Date.now();
    const spoken = await storm(
        names.flatMap(name => Array.from({ length: INPUTS }, (_, i) => ({ name, i }))),
        async ({ name, i }) => {
            const from = Date.now();
            try {
                const res = await fetch(`${base}/input`, {
                    method: 'POST',
                    headers: { ...as(name), 'content-type': 'application/json' },
                    body: JSON.stringify({ text: `load line ${i}` }),
                });
                return { status: res.status, ms: Date.now() - from };
            } catch {
                return { status: 0, ms: Date.now() - from };
            }
        },
    );
    const inputWall = Date.now() - t0;
    const after = await (await fetch(`${base}/fleet`, { headers: { authorization: 'Bearer load-ops' } })).json();
    report.input = {
        lines: spoken.length,
        wall_ms: inputWall,
        lines_per_s: Number((spoken.length / (inputWall / 1000)).toFixed(1)),
        accepted: spoken.filter(s => s.status === 202).length,
        walled_429: spoken.filter(s => s.status === 429).length,
        failed: spoken.filter(s => s.status !== 202 && s.status !== 429).length,
        latency_ms: quantiles(spoken.map(s => s.ms)),
        standing: after.standing,
        pods: after.pods,
    };
    console.error(`load: ${spoken.length} lines in ${inputWall} ms (${report.input.lines_per_s}/s, ${report.input.walled_429} walled, ${report.input.failed} failed)`);
} finally {
    await stop(fleet);
    auth.close();
}

mkdirSync(join(REPO, 'reports'), { recursive: true });
const out = join(REPO, 'reports', `load-${report.at.replace(/[:.]/g, '-')}.json`);
writeFileSync(out, JSON.stringify(report, null, 2) + '\n');
console.error(`load: report at ${out}`);
console.log(JSON.stringify(report, null, 2));
