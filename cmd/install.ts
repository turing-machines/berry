#!/usr/bin/env node
import { mkdirSync, writeFileSync, existsSync, rmSync, readFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync, spawn } from 'node:child_process';
import { connect } from 'node:net';
import { randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { residence, PLATFORMS, type Host, type Cmd } from './platform.ts';
import { runWizard, autoAnswers, adoptKey, buildPlan, review, parseEnv, SERVICE_IDS, AUTH_PORT, type Ctx, type Io, type Plan, type Found, type ProbeState } from './wizard.ts';

// The installer — the machine takes residence on a host (the native
// twin of infra/deploy: same composition, the host's own supervisor
// instead of compose). This file is the IMPURE half: it gathers the
// host's facts once, drives the wizard (cmd/wizard.ts — the questions,
// the probes' consumers, the composers, all pure), then applies the
// confirmed plan and waits for every service to actually answer.
// Platform names never appear below the registry lookup.
//
//   node cmd/install.ts [install|start|stop|restart|status|uninstall]
//                       [--advanced] [--defaults] [--dry]
//
// `install` on a terminal walks the SIMPLE wizard: one question (the
// API key) — everything else probed and decided, shown on the first
// page and again in the summary. `--advanced` opens every step.
// `--defaults` (or a non-TTY stdin) asks nothing and takes the same
// automatic decisions. Writes happen only after the summary is
// confirmed (interactive) — quitting at any prompt touches NOTHING.
// uninstall removes the SERVICES, never the data: the journal is the
// machine's life (CANON §8/§10), and no verb here deletes a life.
const verb = process.argv.slice(2).find(arg => !arg.startsWith('--')) ?? 'install';
const dry = process.argv.includes('--dry');
const defaults = process.argv.includes('--defaults');
const advanced = process.argv.includes('--advanced');
const VERBS = new Set(['install', 'start', 'stop', 'restart', 'status', 'uninstall']);
if (!VERBS.has(verb)) {
    console.error(`usage: node cmd/install.ts [${[...VERBS].join('|')}] [--advanced] [--defaults] [--dry]`);
    process.exit(1);
}

// The host's facts, gathered ONCE — the contract stays pure and testable.
const host: Host = {
    platform: process.platform,
    home: homedir(),
    uid: userInfo().uid,
    user: userInfo().username,
    node: process.execPath,
    nodeVersion: process.versions.node,
    repo: resolve(dirname(fileURLToPath(import.meta.url)), '..'),
    env: process.env,
};

const platform = residence(host.platform);
if (platform === null) {
    console.error(
        `install: no residence for platform '${host.platform}' yet — supported: ${Object.keys(PLATFORMS).join(', ')}. ` +
            'cmd/platform.ts is where a new one lands (the contract is small: a layout, a render, six command sets).',
    );
    process.exit(1);
}
const layout = platform.layout(host);
// The services whose definitions exist on THIS host — what the verbs act on.
const present = () => SERVICE_IDS.filter(id => existsSync(platform.servicePath(host, id)));

// One runner for every command set: argv verbatim, output inherited
// (the supervisor's own words are the diagnostics), an optional step's
// failure tolerated because the PLATFORM said so, a required step's
// failure fatal with the exact command named — never a silent half-state.
function run(commands: Cmd[]) {
    for (const { argv, optional } of commands) {
        if (dry) {
            console.log(`  $ ${argv.join(' ')}${optional === true ? '   (best-effort)' : ''}`);
            continue;
        }
        const done = spawnSync(argv[0]!, argv.slice(1), { stdio: 'inherit' });
        if (optional !== true && (done.error !== undefined || done.status !== 0)) {
            console.error(`install: \`${argv.join(' ')}\` failed${done.error !== undefined ? ` (${done.error})` : ''}`);
            process.exit(1);
        }
    }
}

// ── the non-install verbs: thin passthroughs to the supervisor ───────
if (verb !== 'install') {
    const ids = present();
    if (ids.length === 0 && verb !== 'uninstall') {
        console.error('install: nothing is installed yet — run `npm run service` first');
        process.exit(1);
    }
    if (verb === 'uninstall') {
        run(platform.uninstall(host, ids.length > 0 ? ids : SERVICE_IDS));
        for (const id of SERVICE_IDS) {
            const path = platform.servicePath(host, id);
            if (dry) console.log(`  remove ${path}`);
            else rmSync(path, { force: true });
        }
        // The archive stays, said out loud: uninstall removes the
        // services, never the journal — deleting a life is the
        // operator's own hand, never a side effect.
        console.log(`uninstalled: the services are gone; the archive stays at ${layout.data}`);
        const prior = existsSync(layout.envFile) ? parseEnv(readFileSync(layout.envFile, 'utf8')) : {};
        if (prior.EMBED_URL?.includes('127.0.0.1:8600') === true)
            console.log(`  the embedder container keeps running — stop it: docker compose -f ${host.repo}/infra/embed/compose.yaml down`);
        if (prior.STORE?.includes('localhost:5434') === true || prior.AUTH_DB !== undefined)
            console.log(`  the postgres container keeps running — stop it: docker compose -f ${host.repo}/infra/pg/compose.yaml down`);
    } else {
        run(platform[verb as 'start' | 'stop' | 'restart' | 'status'](host, ids));
    }
    if (dry) console.log('(dry run — nothing was written, nothing was started)');
    process.exit(0);
}

// ── install: preflight, then the wizard (or its automatic twin) ──────
// The probe first: a supervisor we cannot reach must refuse BEFORE any
// question is asked — a half-installed service is worse than a named
// remedy.
if (!dry) {
    const probed = spawnSync(platform.probe.argv[0]!, platform.probe.argv.slice(1), { encoding: 'utf8' });
    const said = `${probed.stdout ?? ''}${probed.stderr ?? ''}${probed.error ?? ''}`;
    if (probed.error !== undefined || platform.probe.broken.test(said)) {
        console.error(`install: ${platform.probe.remedy}`);
        process.exit(1);
    }
}

const priorRaw = existsSync(layout.envFile) ? readFileSync(layout.envFile, 'utf8') : null;

// Credentials the operator ALREADY holds, found where the model plane
// itself would look (adapters/model searches parent .env files): the
// shell environment first, then the repo's own .env — surfaced to the
// wizard as adoptable defaults, with their provenance named. Found is
// not written: only what the operator confirms lands in the env file.
const inherited: Record<string, Found> = {};
const repoEnv = existsSync(`${host.repo}/.env`) ? parseEnv(readFileSync(`${host.repo}/.env`, 'utf8')) : {};
for (const name of ['OPENROUTER_API_KEY', 'ANTHROPIC_API_KEY', 'MODEL_KEY', 'MODEL_URL', 'MODEL']) {
    if (process.env[name] !== undefined && process.env[name] !== '') inherited[name] = { value: process.env[name], source: 'your shell environment' };
    else if (repoEnv[name] !== undefined && repoEnv[name] !== '') inherited[name] = { value: repoEnv[name], source: `${host.repo}/.env` };
}

// The world probes — how the wizard refuses or reroutes a doomed choice
// at the QUESTION instead of failing mid-apply.
// Each answers alive (the exact thing we would start is already there —
// reuse it), busy (the port is held by something else) or free.
const tcpOpen = (target: string, port: number) =>
    new Promise<boolean>(done => {
        const socket = connect({ host: target, port });
        const settle = (answer: boolean) => {
            socket.destroy();
            done(answer);
        };
        socket.once('connect', () => settle(true));
        socket.once('error', () => settle(false));
        socket.setTimeout(1500, () => settle(false));
    });

let dockerKnown: boolean | null = null;
const ctx: Ctx = {
    host,
    layout,
    residenceName: platform.name,
    prior: priorRaw !== null ? parseEnv(priorRaw) : {},
    priorRaw,
    inherited,
    reconfigure: priorRaw !== null || present().length > 0,
    advanced,
    appExists: existsSync(`${host.repo}/app/package.json`),
    appReady: existsSync(`${host.repo}/app/node_modules`),
    appDist: existsSync(`${host.repo}/app/dist/index.html`),
    hasDocker: () => (dockerKnown ??= spawnSync('docker', ['info'], { stdio: 'ignore' }).status === 0),
    probe: {
        embedder: async (): Promise<ProbeState> => {
            if (!(await tcpOpen('127.0.0.1', 8600))) return 'free';
            try {
                const answer = await fetch('http://127.0.0.1:8600/info', { signal: AbortSignal.timeout(2500) });
                const info: any = await answer.json();
                return answer.ok && typeof info?.model_id === 'string' ? 'alive' : 'busy';
            } catch {
                return 'busy';
            }
        },
        postgres: async (): Promise<ProbeState> => {
            if (!(await tcpOpen('127.0.0.1', 5434))) return 'free';
            try {
                // The bundled compose's own credentials are the identity
                // check: a postgres that accepts them IS ours to reuse.
                const { Client } = await import('pg');
                const client = new Client({ connectionString: 'postgres://ratchet:ratchet_dev@localhost:5434/ratchet', connectionTimeoutMillis: 3000 });
                await client.connect();
                await client.query('SELECT 1');
                await client.end();
                return 'alive';
            } catch {
                return 'busy';
            }
        },
        auth: async (): Promise<ProbeState> => {
            if (!(await tcpOpen('127.0.0.1', Number(AUTH_PORT)))) return 'free';
            try {
                const answer = await fetch(`http://127.0.0.1:${AUTH_PORT}/api/auth/ok`, { signal: AbortSignal.timeout(2000) });
                return answer.ok ? 'alive' : 'busy';
            } catch {
                return 'busy';
            }
        },
        listen: async (where, port, expect): Promise<ProbeState> => {
            const target = where === '0.0.0.0' ? '127.0.0.1' : where;
            if (!(await tcpOpen(target, Number(port)))) return 'free';
            try {
                const answer = await fetch(`http://${target}:${port}/healthz`, { signal: AbortSignal.timeout(2000) });
                // 200 alone is not identity — any dev server that answers
                // every path would answer here too. The
                // signature body is the proof of ours…
                if (answer.ok && (await answer.text()).trim() === expect) return 'alive';
            } catch {
                return 'busy';
            }
            // …with ONE fallback: an occupant of the port our OWN
            // configuration names, while our OWN unit is active, is our
            // pre-signature self about to be replaced by this install —
            // hopping away from it would strand the app at a dead port.
            // The supervisor, not the wire, is the witness (a squatter's
            // port leaves our unit restart-looping, not active).
            const id = expect === 'ratchet-app' ? 'app' : 'machine';
            const configured = id === 'app' ? (ctx.prior.APP_PORT ?? '8080') : (ctx.prior.PORT ?? '9420');
            if (ctx.reconfigure && port === configured) {
                const asked = platform!.status(host, [id])[0];
                if (asked !== undefined && spawnSync(asked.argv[0]!, asked.argv.slice(1), { stdio: 'ignore' }).status === 0) return 'alive';
            }
            return 'busy';
        },
    },
    probed: {},
    mint: () => randomBytes(24).toString('hex'),
    answers: {},
};

const interactive = !defaults && process.stdin.isTTY === true && process.stdout.isTTY === true;
let phase = 'asking'; // for the Ctrl-C letter: what a cancel actually cancelled

// The simple walk and the silent path decide before they speak: the
// probes run once, up front (a second or two — say so). The advanced
// walk probes inside its own questions instead.
if (!ctx.advanced) {
    console.log('checking the world (docker, ports, what already runs)…');
    await autoAnswers(ctx);
    // The desktop shell's key dialog arrives as an env var — adopted
    // through the same door as a wizard paste (wire and model follow
    // the key's shape), never echoed, never a CLI argument.
    if (typeof process.env.RATCHET_SETUP_KEY === 'string' && process.env.RATCHET_SETUP_KEY !== '') adoptKey(ctx, process.env.RATCHET_SETUP_KEY);
}

let answers: Record<string, string> | null;
if (interactive) {
    // The readline io — the wizard's one impure edge. Readline echoes
    // what is typed through its OUTPUT stream, so a mute flag on a thin
    // stdout wrapper is the whole secret-input mechanism — no readline
    // internals to rot under us. Ctrl-C is a quit like any other:
    // while asking, nothing exists to clean up.
    let muted = false;
    const guarded = new Writable({
        write(chunk: any, _enc: any, done: () => void) {
            if (!muted) process.stdout.write(chunk);
            done();
        },
    });
    const rl = createInterface({ input: process.stdin, output: guarded, terminal: true });
    rl.on('SIGINT', () => {
        console.log(phase === 'asking' ? '\ncancelled — nothing was touched' : '\ncancelled mid-apply — rerun `npm run service` to finish (writes so far are in place, nothing else)');
        process.exit(130);
    });
    const io: Io = {
        say: line => console.log(line),
        // A closed stdin (Ctrl-D, a hung-up pipe) is a quit, not a stack
        // trace — the promises readline rejects on EOF, and ':q' is
        // already the wizard's word for "leave having touched nothing".
        ask: async (prompt, secret) => {
            try {
                if (secret === true) {
                    process.stdout.write(prompt); // the prompt shows, the typing does not
                    muted = true;
                    const raw = await rl.question('');
                    muted = false;
                    process.stdout.write('\n'); // the swallowed Enter, restored
                    return raw;
                }
                return await rl.question(prompt);
            } catch {
                muted = false;
                return ':q';
            }
        },
    };
    answers = await runWizard(ctx, io, () => review(ctx, buildPlan(ctx, platform)));
    rl.close();
    if (answers === null) {
        console.log('cancelled — nothing was touched');
        process.exit(0);
    }
} else {
    if (!defaults) console.log('install: stdin is not a terminal — taking the automatic decisions (run on a terminal for the wizard, or pass --defaults to silence this note)');
    answers = ctx.answers;
}

const plan: Plan = buildPlan(ctx, platform);

if (dry) {
    for (const line of review(ctx, plan)) console.log(line);
    console.log('\n(dry run — nothing was written, nothing was started)');
    process.exit(0);
}

// ── apply: exactly the reviewed plan, in the reviewed order ──────────
phase = 'applying';
console.log('');
for (const dir of plan.dirs) mkdirSync(dir, { recursive: true });
for (const file of plan.files) {
    mkdirSync(dirname(file.path), { recursive: true });
    writeFileSync(file.path, file.body, file.mode !== undefined ? { mode: file.mode } : {});
    console.log(`  wrote ${file.path}`);
}
// A service dropped by a reconfigure (accounts turned off, the app
// unserved) must not keep running from its old definition.
for (const id of present()) {
    if (!plan.services.some(service => service.id === id)) {
        run(platform.uninstall(host, [id]));
        rmSync(platform.servicePath(host, id), { force: true });
        console.log(`  removed ${id} (no longer part of the composition)`);
    }
}

// Infra runs streamed AND remembered: the operator watches compose's
// own progress live, while the tail is kept so a failure can be
// DIAGNOSED, not just reported — a bound port, a dead daemon and a
// broken compose file are three different remedies. The probes make
// these rare (a doomed choice is refused at the question); this is the
// backstop for the races they cannot close.
function runStreamed(argv: string[], cwd: string, env?: Record<string, string>): Promise<{ ok: boolean; tail: string }> {
    return new Promise(done => {
        const child = spawn(argv[0]!, argv.slice(1), { cwd, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env } });
        let tail = '';
        const tee = (chunk: Buffer) => {
            process.stderr.write(chunk);
            tail = (tail + chunk.toString()).slice(-4000);
        };
        child.stdout.on('data', tee);
        child.stderr.on('data', tee);
        child.on('error', fault => done({ ok: false, tail: String(fault) }));
        child.on('close', code => done({ ok: code === 0, tail }));
    });
}

for (const { argv, why, cwd, env } of plan.infra) {
    console.log(`  ${why}…`);
    const { ok, tail } = await runStreamed(argv, cwd ?? host.repo, env);
    if (!ok) {
        const remedy = /port is already allocated|address already in use/i.test(tail)
            ? 'the port is held by something OUTSIDE this compose — `docker ps` and `ss -ltnp` name it; stop it, then rerun npm run service (your answers are now the defaults)'
            : /Cannot connect to the Docker daemon|error during connect|docker.+not found|command not found/i.test(tail)
              ? 'docker itself is unreachable — start Docker (Desktop/daemon), then rerun npm run service'
              : 'the output above names the fault — fix it, then rerun npm run service (your answers are now the defaults)';
        console.error(`\ninstall: \`${argv.join(' ')}\` failed — ${remedy}. The machine was NOT started.`);
        process.exit(1);
    }
}
run(plan.commands);

// The proof, not the promise: an installed composition that never
// answers is a failure with a name, not a success message.
for (const { name, url } of plan.health) {
    process.stdout.write(`  waiting for ${name} at ${url} `);
    let alive = false;
    for (let i = 0; i < 40 && !alive; i++) {
        try {
            alive = (await fetch(url, { signal: AbortSignal.timeout(1500) })).ok;
        } catch {
            /* not yet */
        }
        if (!alive) {
            process.stdout.write('.');
            await new Promise(tick => setTimeout(tick, 750));
        }
    }
    console.log('');
    if (!alive) {
        console.error(`install: ${name} did not answer within 30s — it may still be starting, or it refused.`);
        console.error(`  status: node cmd/install.ts status`);
        console.error(`  logs:   ${platform.logsHint(layout, name === 'accounts' ? 'auth' : name === 'the app' ? 'app' : 'machine')}`);
        process.exit(1);
    }
}

console.log(`\nthe machine is installed and answering:`);
if (plan.appUrl !== null) console.log(`  open      ${plan.appUrl}   ← the app (${ctx.answers.auth === 'on' ? 'sign up there, or paste the token' : 'paste the token to speak'})`);
console.log(`  operator  ${layout.envFile}`);
console.log(`  archive   ${layout.data}`);
console.log(`  logs      ${platform.logsHint(layout, 'machine')}`);
if (plan.tokenMinted) {
    console.log(`\n  token (minted once, also in the env file): ${plan.token}`);
}
if ((ctx.answers.wire ?? 'openrouter') !== 'stub' && (ctx.answers.wireKey ?? '') === '') {
    console.log(`\n  the API key is still blank — set it in ${layout.envFile}, then: node cmd/install.ts restart`);
}
