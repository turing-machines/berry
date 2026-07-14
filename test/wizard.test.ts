import test from 'node:test';
import assert from 'node:assert/strict';
import { residence, type Host } from '../cmd/platform.ts';
import { STEPS, runWizard, autoAnswers, composeEnv, buildPlan, review, parseEnv, resolveBind, type Ctx, type Io, type ProbeState } from '../cmd/wizard.ts';

// The wizard is pure by construction (cmd/wizard.ts): steps are data,
// the io is injected, the composers are functions of the ctx — so the
// whole conversation is provable here with a scripted terminal: the
// answers below ARE keystrokes, in the order the prompts appear.
const fakeHost = (platform = 'linux'): Host => ({
    platform,
    home: '/home/op',
    uid: 501,
    user: 'op',
    node: '/usr/bin/node',
    nodeVersion: '24.0.0',
    repo: '/srv/ratchet-machine',
    env: {},
});

const free = async (): Promise<ProbeState> => 'free';

function fakeCtx(overrides: Partial<Ctx> = {}, platform = 'linux'): Ctx {
    const host = fakeHost(platform);
    return {
        host,
        layout: residence(platform)!.layout(host),
        residenceName: residence(platform)!.name,
        prior: {},
        priorRaw: null,
        inherited: {},
        reconfigure: false,
        advanced: true, // most tests walk every step; the simple-walk tests flip this off
        appExists: false,
        appReady: false,
        appDist: false,
        hasDocker: () => true,
        probe: { embedder: free, postgres: free, auth: free, listen: free },
        probed: {},
        mint: () => 'MINTED-TOKEN',
        answers: {},
        ...overrides,
    };
}

function scriptedIo(keystrokes: string[]): Io & { said: string[] } {
    const queue = [...keystrokes];
    const io = {
        said: [] as string[],
        say(line: string) {
            io.said.push(line);
        },
        async ask() {
            assert.ok(queue.length > 0, `the wizard asked more than the script answered (said so far:\n${io.said.slice(-8).join('\n')})`);
            return queue.shift()!;
        },
    };
    return io;
}

const run = (ctx: Ctx, keystrokes: string[]) => runWizard(ctx, scriptedIo(keystrokes), () => ['(plan)']);

// ── the simple walk ───────────────────────────────────────────────────
test('the simple walk: one page, one question, one keystroke — three interactions total', async () => {
    const ctx = fakeCtx({ advanced: false, appExists: true, appReady: true });
    await autoAnswers(ctx);
    const io = scriptedIo(['', 'sk-or-v1-abcdef', '']); // welcome · the key · install
    const answers = await runWizard(ctx, io, () => ['(plan)']);
    assert.notEqual(answers, null);
    assert.equal(answers!.wireKey, 'sk-or-v1-abcdef');
    // docker found → the world was upgraded silently, and the welcome page said so
    assert.equal(answers!.embed, 'docker');
    assert.equal(answers!.store, 'docker');
    assert.equal(answers!.auth, 'on');
    assert.equal(answers!.app, 'on');
    assert.ok(io.said.some(line => line.includes('decided for you')), 'the auto decisions are shown, never silent');
    assert.ok(io.said.some(line => line.includes('step 2/2 · the API key')), 'the odometer says how short the walk is');
});

test('the simple walk reads the key’s shape: sk-ant-* aims the anthropic wire and its model', async () => {
    const ctx = fakeCtx({ advanced: false });
    await autoAnswers(ctx);
    await run(ctx, ['', 'sk-ant-api03-xyz', '']);
    assert.equal(ctx.answers.wire, 'anthropic');
    assert.equal(ctx.answers.model, 'claude-sonnet-4-5', 'the model follows the flipped wire');
    const env = composeEnv(ctx);
    assert.ok(env.includes('ANTHROPIC_API_KEY=sk-ant-api03-xyz'));
    assert.ok(!env.includes('OPENROUTER_API_KEY'), 'the unused wire leaves no key line');
});

test('the simple walk without docker: the lite machine, gracefully — never a refusal', async () => {
    const ctx = fakeCtx({ advanced: false, appExists: true, appReady: true, hasDocker: () => false });
    await autoAnswers(ctx);
    assert.equal(ctx.answers.embed, 'stub');
    assert.equal(ctx.answers.store, 'file');
    assert.equal(ctx.answers.auth, 'off', 'accounts need postgres — off without docker');
    assert.equal(ctx.answers.app, 'on', 'the app needs no docker — still served');
    const plan = buildPlan(ctx, residence('linux')!);
    assert.deepEqual(plan.services.map(service => service.id), ['machine', 'app']);
    assert.ok(plan.infra.every(({ argv }) => !argv.includes('docker')), 'no docker commands in a dockerless plan');
});

test('a 200 without our signature is a squatter, not us — the scan hops over it', async () => {
    // the impostor shape: a dev server on 8080 that answers 200 to
    // /healthz (it answers 200 to everything) must not be adopted as ours
    const ctx = fakeCtx({
        advanced: false,
        appExists: true,
        reconfigure: true, // even a reconfigure must not adopt a stranger
        probe: {
            embedder: free,
            postgres: free,
            auth: free,
            // the squatter 200s every path — but cannot say 'ratchet-app'
            listen: async (_host: string, port: string, expect: string) => (port === '8080' && expect === 'ratchet-app' ? 'busy' : 'free'),
        },
    });
    await autoAnswers(ctx);
    assert.equal(ctx.answers.appPort, '8081', 'the app hops past the impostor');
});

test('autoAnswers degrades around busy ports and scans for free ones', async () => {
    const ctx = fakeCtx({
        advanced: false,
        appExists: true,
        probe: {
            embedder: async () => 'busy',
            postgres: async () => 'busy',
            auth: free,
            listen: async (_host: string, port: string) => (port === '8080' || port === '9420' ? 'busy' : 'free'),
        },
    });
    await autoAnswers(ctx);
    assert.equal(ctx.answers.embed, 'stub', 'a busy 8600 falls back to the stub');
    assert.equal(ctx.answers.store, 'file', 'a foreign 5434 falls back to the file journal');
    assert.equal(ctx.answers.auth, 'off', 'no usable postgres, no accounts');
    assert.equal(ctx.answers.appPort, '8081', 'the app hops off a busy 8080');
    assert.deepEqual(resolveBind(ctx), { host: '127.0.0.1', port: '9421' }, 'the machine hops off a busy 9420');
});

// ── the advanced walk ─────────────────────────────────────────────────
test('the advanced Enter-walk equals autoAnswers when the world offers nothing to upgrade', async () => {
    // welcome, token, bind, wire, key, model, embed, store, auth, computer, keyring, notify, confirm
    const walked = fakeCtx({ hasDocker: () => false });
    const answers = await run(walked, ['', '', '', '', '', '', '', '', '', '', '', '', '']);
    assert.notEqual(answers, null);
    const twin = fakeCtx({ hasDocker: () => false });
    await autoAnswers(twin);
    assert.deepEqual(answers, twin.answers, 'one machine, two roads');
    assert.equal(answers!.token, 'mint');
    assert.equal(answers!.wire, 'openrouter');
    assert.equal(answers!.embed, 'stub');
    assert.equal(answers!.auth, 'off');
});

test('conditional steps skip: the stub wire asks no key and no model id', async () => {
    // welcome, token, bind, wire=4 (stub), embed, store, auth, computer, keyring, notify, confirm
    const ctx = fakeCtx();
    const answers = await run(ctx, ['', '', '', '4', '', '', '', '', '', '', '']);
    assert.equal(answers!.wire, 'stub');
    assert.equal(answers!.wireKey, undefined, 'no key question for the stub');
    assert.equal(answers!.model, undefined, 'no model question for the stub');
    assert.equal(composeEnv(ctx).includes('MODEL=stub'), true);
});

test(':b walks back over answered steps, skipping the invisible ones', async () => {
    // token=custom (option 2 on a fresh host) → its value step → :b lands
    // back on token; mint again → the value step vanishes with its cause
    const ctx = fakeCtx();
    const answers = await run(ctx, ['', '2', ':b', '1', '', '', '', '', '', '', '', '', '', '', '']);
    assert.equal(answers!.token, 'mint', 'the revisited choice wins');
    assert.equal(composeEnv(ctx).includes('RATCHET_TOKENS=MINTED-TOKEN'), true);
});

test(':q quits from any step and returns null', async () => {
    assert.equal(await run(fakeCtx(), ['', ':q']), null);
    assert.equal(await run(fakeCtx(), ['', '', '', '', '', '', '', '', ':q']), null);
});

test('validation refuses and re-asks: ports, model routing', async () => {
    // bind=custom: host Enter, port 'abc' → re-ask → '70000' → re-ask → '8090'
    const ctx = fakeCtx();
    const io = scriptedIo(['', '', '3', '', 'abc', '70000', '8090', '', '', '', '', '', '', '', '', '', '']);
    const answers = await runWizard(ctx, io, () => []);
    assert.equal(answers!.bindPort, '8090');
    assert.equal(io.said.filter(line => line.includes('1..65535')).length, 2, 'each bad port was refused with the rule');
    assert.deepEqual(resolveBind(ctx), { host: '127.0.0.1', port: '8090' });

    // an OpenRouter id without '/' is a routing bug the wizard catches
    const routed = fakeCtx();
    const said = scriptedIo(['', '', '', '1', '', 'gpt-5', 'openai/gpt-5', '', '', '', '', '', '', '']);
    await runWizard(routed, said, () => []);
    assert.equal(routed.answers.model, 'openai/gpt-5');
    assert.ok(said.said.some(line => line.includes('vendor/model')), 'the refusal teaches the routing rule');
});

test('a dockerless host cannot choose docker — the refusal names the remedy', async () => {
    const ctx = fakeCtx({ hasDocker: () => false });
    // embed: '2' (docker) refused → '1' (stub); computer: '2' refused → '3' (off); auth preset off
    const io = scriptedIo(['', '', '', '4', '2', '1', '', '', '2', '3', '', '', '']);
    const answers = await runWizard(ctx, io, () => []);
    assert.equal(answers!.embed, 'stub');
    assert.equal(answers!.computer, 'off');
    assert.equal(io.said.filter(line => line.includes('docker is unreachable')).length, 2);
});

test('a busy port refuses at the QUESTION, an alive service is reused without starting', async () => {
    // busy: something un-embedder-like holds 8600 — the choice is refused
    const busy = fakeCtx({ probe: { embedder: async () => 'busy', postgres: free, auth: free, listen: free } });
    const refused = scriptedIo(['', '', '', '4', '2', '1', '', '', '', '', '', '']);
    await runWizard(busy, refused, () => []);
    assert.equal(busy.answers.embed, 'stub', 'the refused choice fell back');
    assert.ok(refused.said.some(line => line.includes('port 8600 is taken')), 'the refusal names the port and the remedy');

    // alive: an embedder and our postgres already answer — both reused, no compose commands
    const alive = fakeCtx({ probe: { embedder: async () => 'alive', postgres: async () => 'alive', auth: free, listen: free } });
    const answers = await run(alive, ['', '', '', '4', '2', '2', '', '', '', '', '']);
    assert.equal(answers!.embed, 'docker');
    assert.equal(answers!.store, 'docker');
    const plan = buildPlan(alive, residence('linux')!);
    assert.ok(plan.infra.every(({ argv }) => !argv.join(' ').includes('compose')), 'nothing to start — both are alive and reused');
    const text = review(alive, plan).join('\n');
    assert.ok(text.includes('already answering, reused') && text.includes('already running, reused'), 'the summary says reuse out loud');
});

test('the listen port: a foreign occupant refuses; our own machine on a reconfigure passes', async () => {
    const listen = async (_host: string, port: string): Promise<ProbeState> => (port === '9420' ? 'alive' : 'free');
    // fresh install, something answers /healthz on 9420 (a dev instance) → local refused → custom :9999
    const fresh = fakeCtx({ probe: { embedder: free, postgres: free, auth: free, listen } });
    const io = scriptedIo(['', '', '1', '3', '', '9999', '4', '', '', '', '', '', '', '']);
    const answers = await runWizard(fresh, io, () => []);
    assert.equal(answers!.bindPort, '9999');
    assert.ok(io.said.some(line => line.includes('already answers on :9420')));

    // the same aliveness on a RECONFIGURE is the installed machine itself — accepted
    const again = fakeCtx({ reconfigure: true, probe: { embedder: free, postgres: free, auth: free, listen } });
    const kept = await run(again, ['', '', '', '4', '', '', '', '', '', '', '']);
    assert.equal(kept!.bind, 'local');
});

test('a key the operator already holds is the default, with its provenance named', async () => {
    const ctx = fakeCtx({ inherited: { OPENROUTER_API_KEY: { value: 'sk-or-abcdef1234', source: '/srv/ratchet-machine/.env' } } });
    const io = scriptedIo(['', '', '', '', '', '', '', '', '', '', '', '', '']);
    const answers = await runWizard(ctx, io, () => []);
    assert.equal(answers!.wireKey, 'sk-or-abcdef1234', 'Enter adopted the found key');
    assert.ok(io.said.some(line => line.includes('/srv/ratchet-machine/.env') && line.includes('…1234')), 'the source and a recognizable tail are shown');
    assert.ok(composeEnv(ctx).includes('OPENROUTER_API_KEY=sk-or-abcdef1234'));

    // an interrupted install leaves `OPENROUTER_API_KEY=` — the empty
    // placeholder must not shadow the real key the repo's .env holds
    const blanked = fakeCtx({
        prior: { OPENROUTER_API_KEY: '' },
        priorRaw: 'OPENROUTER_API_KEY=',
        reconfigure: true,
        inherited: { OPENROUTER_API_KEY: { value: 'sk-or-real', source: '/srv/ratchet-machine/.env' } },
    });
    const adopted = await run(blanked, ['', '', '', '', '', '', '', '', '', '', '', '', '']);
    assert.equal(adopted!.wireKey, 'sk-or-real', 'the placeholder yields to the found key');

    // the one key the world holds decides the default wire
    const anthropic = fakeCtx({ inherited: { ANTHROPIC_API_KEY: { value: 'sk-ant-xyz', source: 'your shell environment' } } });
    const chosen = await run(anthropic, ['', '', '', '', '', '', '', '', '', '', '', '', '']);
    assert.equal(chosen!.wire, 'anthropic');
    assert.equal(chosen!.wireKey, 'sk-ant-xyz');
    assert.equal(chosen!.model, 'claude-sonnet-4-5');
});

test('win32: the host executor is not offered, docker or nothing — auto picks by docker’s presence', async () => {
    const jailed = fakeCtx({ advanced: false, appExists: true }, 'win32');
    await autoAnswers(jailed);
    assert.equal(jailed.answers.computer, 'docker', 'docker desktop found — the jail is the executor');
    assert.equal(jailed.answers.auth, 'on');
    const env = composeEnv(jailed);
    assert.ok(env.includes('COMPUTER=docker'));

    const bare = fakeCtx({ advanced: false, hasDocker: () => false }, 'win32');
    await autoAnswers(bare);
    assert.equal(bare.answers.computer, 'off', 'no docker on windows — the machine thinks but does not execute, said honestly');
    assert.ok(composeEnv(bare).includes('COMPUTER=off'));

    // the advanced walk never offers 'host' on windows
    const options = STEPS.find(step => step.key === 'computer')!.options!(fakeCtx({}, 'win32'));
    assert.ok(options.every(option => option.value !== 'host'));
});

test('the odometer: steps are numbered over the visible total, and the total shrinks honestly', async () => {
    const ctx = fakeCtx();
    const io = scriptedIo(['', '', '', '4', '', '', '', '', '', '', '']);
    await runWizard(ctx, io, () => []);
    assert.ok(io.said.some(line => line.includes('step 1/12 · the ratchet machine takes residence')), 'the walk opens as 1 of 12');
    assert.ok(io.said.some(line => line.includes('step 4/12 · the model')), 'the model is 4 of 12 while a key is still expected');
    assert.ok(io.said.some(line => line.includes('step 5/10 · the embedder')), 'the stub wire dropped two steps — the total says so');
});

// ── the composers ─────────────────────────────────────────────────────
test('composeEnv: the lite machine — token, planes in the data dir, stub embedder, no COMPUTER line', async () => {
    const ctx = fakeCtx({ hasDocker: () => false });
    await autoAnswers(ctx);
    const env = composeEnv(ctx);
    assert.ok(env.includes('RATCHET_TOKENS=MINTED-TOKEN'));
    assert.ok(env.includes('OPENROUTER_API_KEY='));
    assert.ok(env.includes('MODEL=minimax/minimax-m3'));
    assert.ok(env.includes('EMBED_URL=stub'));
    assert.ok(env.includes('STORE=/home/op/.local/share/ratchet/archive.jsonl'));
    for (const plane of ['SCHEDULE', 'TASKS', 'JUDGE', 'KEYRING', 'LOG=json']) assert.ok(env.includes(plane), `${plane} rides the env file`);
    assert.ok(!env.includes('COMPUTER'), 'host is the adapter default — no line to drift');
    assert.ok(!env.includes('HOST='), 'local bind is the serve default — no line to drift');
    assert.ok(!env.includes('AUTH_'), 'no accounts, no auth knobs');
});

test('composeEnv: the full stack — accounts and the app land as knobs, secrets minted once', async () => {
    const ctx = fakeCtx({ advanced: false, appExists: true, appReady: true });
    await autoAnswers(ctx);
    const env = composeEnv(ctx);
    assert.ok(env.includes('EMBED_URL=http://127.0.0.1:8600/embed'));
    assert.ok(env.includes('STORE=postgres://ratchet:ratchet_dev@localhost:5434/ratchet'));
    assert.ok(env.includes('AUTH_DB=postgres://ratchet:ratchet_dev@localhost:5434/ratchet_auth'));
    assert.ok(env.includes('AUTH_SECRET=MINTED-TOKEN'), 'the secret rides the injected mint');
    assert.ok(env.includes('AUTH_URL=http://127.0.0.1:8788'));
    assert.ok(env.includes('CORS_ORIGINS=*') && env.includes('AUTH_ORIGINS=*'), 'browser origins open; the wall is the session/token');
    assert.ok(env.includes('APP_PORT=8080') && env.includes('APP_DIST=/srv/ratchet-machine/app/dist'));
    assert.equal(composeEnv(ctx), env, 'composing twice mints nothing new');
});

test('composeEnv: choices land as knobs — postgres, docker jail, keyring, lan bind, notify', async () => {
    const ctx = fakeCtx({ hasDocker: () => false });
    await autoAnswers(ctx);
    Object.assign(ctx.answers, {
        bind: 'lan',
        store: 'url',
        storeUrl: 'postgres://u:p@db.example/ratchet',
        computer: 'docker',
        computerImage: 'debian:stable-slim',
        keyring: 'set',
        keyringKey: 'hunter2 two',
        notify: 'https://hooks.example/x',
    });
    const env = composeEnv(ctx);
    assert.ok(env.includes('HOST=0.0.0.0') && env.includes('PORT=9420'));
    assert.ok(env.includes('STORE=postgres://u:p@db.example/ratchet'));
    assert.ok(env.includes('COMPUTER=docker') && env.includes('COMPUTER_IMAGE=debian:stable-slim'));
    assert.ok(env.includes('KEYRING_KEY="hunter2 two"'), 'a value with spaces rides quoted');
    assert.ok(env.includes('NOTIFY_URL=https://hooks.example/x'));
});

test('macOS paths with spaces survive the env file round-trip', async () => {
    const ctx = fakeCtx({ hasDocker: () => false }, 'darwin');
    await autoAnswers(ctx);
    const env = composeEnv(ctx);
    assert.ok(env.includes('STORE="/home/op/Library/Application Support/ratchet/archive.jsonl"'), 'quoted for --env-file');
    assert.equal(parseEnv(env).STORE, '/home/op/Library/Application Support/ratchet/archive.jsonl', 'and parses back verbatim');
});

test('a reconfigure keeps the operator: prior choices are presets, foreign keys survive verbatim', async () => {
    const priorRaw = ['RATCHET_TOKENS=old-token', 'ANTHROPIC_API_KEY=sk-ant-123', 'MODEL=claude-sonnet-4-5', 'EMBED_URL=http://127.0.0.1:8600/embed', 'BURST_BUDGET=4096'].join('\n');
    const ctx = fakeCtx({ prior: parseEnv(priorRaw), priorRaw, reconfigure: true });
    const answers = await run(ctx, ['', '', '', '', '', '', '', '', '', '', '', '', '']);
    assert.equal(answers!.token, 'keep');
    assert.equal(answers!.wire, 'anthropic');
    assert.equal(answers!.model, 'claude-sonnet-4-5');
    assert.equal(answers!.embed, 'docker');
    const env = composeEnv(ctx);
    assert.ok(env.includes('RATCHET_TOKENS=old-token'), 'the kept token is the old token');
    assert.ok(env.includes('ANTHROPIC_API_KEY=sk-ant-123'), 'Enter kept the key');
    assert.ok(env.includes('BURST_BUDGET=4096'), 'a hand-set knob the wizard does not manage survives');
});

// ── the plan ──────────────────────────────────────────────────────────
test('the plan: services in start order, infra only when needed, health per service', async () => {
    const full = fakeCtx({ advanced: false, appExists: true, appReady: false });
    await autoAnswers(full);
    const plan = buildPlan(full, residence('linux')!);
    assert.deepEqual(plan.services.map(service => service.id), ['auth', 'machine', 'app'], 'identity first, then the machine, then the glass');
    const infra = plan.infra.map(({ argv }) => argv.join(' '));
    assert.ok(infra.some(said => said.includes('infra/embed/compose.yaml')));
    assert.ok(infra.some(said => said.includes('infra/pg/compose.yaml')));
    assert.ok(infra.some(said => said.includes('npm install')), 'app deps install when node_modules is absent');
    assert.ok(infra.some(said => said.includes('expo export')), 'the web build is part of the plan');
    assert.deepEqual(
        plan.health.map(({ url }) => url),
        ['http://127.0.0.1:8788/api/auth/ok', 'http://127.0.0.1:9420/healthz', 'http://127.0.0.1:8080/healthz'],
    );
    assert.equal(plan.appUrl, 'http://localhost:8080');
    assert.equal(plan.files.length, 4, 'the env file and three service definitions');
    assert.equal(plan.files[0]!.mode, 0o600, 'credentials never land world-readable');
    assert.equal(plan.token, buildPlan(full, residence('linux')!).token, 'the summary and the apply see ONE minted token');

    const bare = fakeCtx({ hasDocker: () => false });
    await autoAnswers(bare);
    const barePlan = buildPlan(bare, residence('linux')!);
    assert.deepEqual(barePlan.infra, [], 'nothing to start on the lite machine');
    assert.deepEqual(barePlan.services.map(service => service.id), ['machine']);

    // the desktop bundle ships a prebuilt window and no toolchain — the
    // plan reuses the dist, running neither npm nor expo
    const bundled = fakeCtx({ advanced: false, hasDocker: () => false, appExists: true, appReady: false, appDist: true });
    await autoAnswers(bundled);
    const bundledPlan = buildPlan(bundled, residence('linux')!);
    assert.deepEqual(bundledPlan.infra, [], 'a prebuilt window is served as-is');
    assert.deepEqual(bundledPlan.services.map(service => service.id), ['machine', 'app']);
});

test('the review masks every secret and names every action', async () => {
    const ctx = fakeCtx({ hasDocker: () => false });
    await autoAnswers(ctx);
    Object.assign(ctx.answers, { store: 'url', storeUrl: 'postgres://u:SECRET@h/db', keyring: 'set', keyringKey: 'SECRET-PHRASE', wireKey: 'sk-or-SECRET' });
    const plan = buildPlan(ctx, residence('linux')!);
    const text = review(ctx, plan).join('\n');
    assert.ok(!text.includes('SECRET'), 'no secret reaches the summary');
    assert.ok(text.includes(`write  ${ctx.layout.envFile}`) && text.includes('systemctl --user'), 'the writes and the commands are named');
    assert.ok(text.includes('wait for the machine at http://127.0.0.1:9420/healthz'));
});

test('every step carries its teaching surface: a title, and a body or options', () => {
    for (const step of STEPS) {
        assert.ok(step.title.length > 0, `${step.key} has a title`);
        assert.ok(step.info === true || step.options !== undefined || step.body !== undefined || step.key.endsWith('Value') || /Url|Host|Port|Image|Key$/.test(step.key), `${step.key} explains itself or is a follow-up field`);
    }
});
