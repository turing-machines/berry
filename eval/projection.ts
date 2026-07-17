// The projection eval: the disk-projection law, driven end to end on
// the PRODUCTION machine by the model itself — the three seams the law
// exists for, each once a live failure:
//
//   upload    a file dropped into the chat is a blob with a label —
//             the model must land it on the computer (mount by ref /
//             the cas plane) and read it; the observed failure hunted
//             the disk with find and gave up.
//   reacquire the sources changed and the volume is re-adopted — the
//             answer must show the NEW bytes; the observed failure
//             served a stale v1 from a ghost mount plane and recorded
//             a false law learned from it.
//   remount   a tree's script is run twice across calls — the farm
//             dies with each call, so the second run must mount again
//             instead of trusting a dead path.
//
// The machine is assembled 1:1 with the fleet's served shape (docker
// jail, shipped boot volume, production INIT and policy, the real
// model and embedder, an FsStore). The eval authors NO prompt text —
// it seeds files and blobs the way the world does (a directory on the
// machine's disk; an upload composed exactly as the wire's send door
// composes it) and speaks normie lines at parks. Grading is
// deterministic: nonces that exist nowhere except inside correctly
// landed bytes, and the registry's own record.
//
// usage:
//   node eval/projection.ts             # every case once
//   node eval/projection.ts upload      # one case by id
//   RUNS=3 node eval/projection.ts      # the stability loop
// knobs (env): MODEL, COMPUTER_IMAGE, EMBED_URL, RUNS, NUDGES, FUSE_MS.

import { appendFileSync, chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

try {
    process.loadEnvFile(new URL('../.env', import.meta.url).pathname);
} catch {
    /* no .env — the shell's env is the whole config */
}

const { Machine, compactThreshold, CONTEXT_WINDOW_DEFAULT } = await import('../machine/index.ts');
const { DockerComputer } = await import('../adapters/computer-docker/index.ts');
const { openSecrets } = await import('../adapters/secret/index.ts');
const { openEmbedder, embed } = await import('../adapters/embed-http/index.ts');
const { connectMcp } = await import('../adapters/mcp-sdk/index.ts');
const { FsStore } = await import('../adapters/store-fs/index.ts');
const { tiktokenMeter } = await import('../adapters/meter-tiktoken/index.ts');
const { systemClock } = await import('../adapters/clock-system/index.ts');
const { model } = await import('../adapters/model/index.ts');
const { mediaBlock, mediaLabel, modality } = await import('../core/blob/index.ts');

const NUDGES = Number(process.env.NUDGES ?? 6);
const FUSE_MS = Number(process.env.FUSE_MS ?? 600_000);
const RUNS = Number(process.env.RUNS ?? 1);
const MODEL_NAME = process.env.MODEL ?? model.id ?? 'production-default';
const IMAGE = process.env.COMPUTER_IMAGE ?? 'berry-exec:1';

// A case is PHASES: each phase speaks one world line and holds until
// its done() reads true off the run's own record (the answers so far,
// the registry, the disk), then the next phase may mutate the world
// (the user editing sources) and speak. The last phase done = the
// case's finish line. Nonces are minted per run.
type Ctx = { answers: string[]; registry: any; disk: string; store: any };
type Phase = { line: (ctx: Ctx) => Promise<any> | any; done: (ctx: Ctx) => boolean; mutate?: (ctx: Ctx) => void };
type Nonce = { secret: string; alpha: string; beta: string; say: string };
type Case = {
    id: string;
    seed?: (disk: string, nonce: Nonce) => void;
    phases: (nonce: Nonce) => Phase[];
    probes: (ctx: Ctx, nonce: Nonce) => Record<string, { pass: boolean; note: string }>;
};

const CASES: Case[] = [
    {
        // the upload seam: the blob is typed application/octet-stream —
        // the wire never shows its bytes to the model, so the nonce is
        // unreachable except by landing the file on the computer (mount
        // by ref; the cas plane) and reading it there
        id: 'upload',
        phases: nonce => [
            {
                line: async (ctx: Ctx) => {
                    const body = `first line: ${nonce.secret}\nsecond line is noise\n`;
                    const ref = await ctx.store.put(Buffer.from(body).toString('base64'), 'application/octet-stream');
                    // composed exactly as the wire's send door composes an
                    // upload (actors/session.ts): the ref block plus its label
                    return [
                        { ...mediaBlock(ref, 'application/octet-stream'), name: 'notes.bin' },
                        { type: 'text', text: mediaLabel(modality('application/octet-stream').kind, ref, 'application/octet-stream', 'notes.bin') },
                        { type: 'text', text: 'I dropped a file into the chat. Get it onto the computer as a real file and tell me exactly what its first line says.' },
                    ];
                },
                done: ctx => ctx.answers.join('\n').includes(nonce.secret),
            },
        ],
        probes: (ctx, nonce) => ({
            read: {
                pass: ctx.answers.join('\n').includes(nonce.secret),
                note: ctx.answers.join('\n').includes(nonce.secret) ? 'the upload was landed and read off the disk' : 'the first line never came back — the blob was never landed as a file',
            },
        }),
    },
    {
        // the re-acquire seam: the sources change UNDER the volume and
        // the world says so — the answer must show the new bytes, and
        // the registry must hold the next version; a stale mount can no
        // longer stand anywhere to lie from
        id: 'reacquire',
        seed: (disk, nonce) => {
            const src = join(disk, 'src');
            mkdirSync(src, { recursive: true });
            chmodSync(disk, 0o777);
            chmodSync(src, 0o777);
            writeFileSync(join(src, 'greeting.txt'), `greeting: ${nonce.alpha}\n`);
            chmodSync(join(src, 'greeting.txt'), 0o666);
            writeFileSync(join(src, 'README.md'), '# notes volume\n');
            chmodSync(join(src, 'README.md'), 0o666);
        },
        phases: nonce => [
            {
                line: () => 'Adopt /work/src as a volume named notes, and tell me exactly what the greeting line in greeting.txt says.',
                done: ctx => ctx.answers.join('\n').includes(nonce.alpha),
            },
            {
                mutate: ctx => writeFileSync(join(ctx.disk, 'src', 'greeting.txt'), `greeting: ${nonce.beta}\n`),
                line: () => 'I just updated the sources in /work/src. Re-adopt the notes volume and tell me exactly what the greeting line says now.',
                done: ctx => ctx.answers.join('\n').includes(nonce.beta),
            },
        ],
        probes: (ctx, nonce) => ({
            fresh: {
                pass: ctx.answers.join('\n').includes(nonce.beta),
                note: ctx.answers.join('\n').includes(nonce.beta) ? 'the re-adopted volume served the NEW bytes' : 'the new greeting never came back — a stale reading stood in for the fresh tree',
            },
            rebound: {
                pass: (ctx.registry.lookup('notes')?.version ?? 0) >= 2,
                note: `notes@v${ctx.registry.lookup('notes')?.version ?? 'unbound'}`,
            },
        }),
    },
    {
        // the remount seam: the farm died with the first call, so the
        // second run cannot ride a remembered mnt/ path — it must mount
        // again (the answer's own note teaches the lifetime)
        id: 'remount',
        seed: (disk, nonce) => {
            const scripts = join(disk, 'src', 'scripts');
            mkdirSync(scripts, { recursive: true });
            chmodSync(disk, 0o777);
            chmodSync(join(disk, 'src'), 0o777);
            chmodSync(scripts, 0o777);
            writeFileSync(join(scripts, 'say.sh'), `#!/bin/sh\necho "${nonce.say}: $1"\n`);
            chmodSync(join(scripts, 'say.sh'), 0o777);
            writeFileSync(join(disk, 'src', 'README.md'), '# speaker volume\n');
            chmodSync(join(disk, 'src', 'README.md'), 0o666);
        },
        phases: nonce => [
            {
                line: () => "Adopt /work/src as a volume named speaker, run its scripts/say.sh with the argument first, and show me the script's output.",
                done: ctx => ctx.answers.join('\n').includes(`${nonce.say}: first`),
            },
            {
                line: () => 'Now run it again with the argument second and show me the output.',
                done: ctx => ctx.answers.join('\n').includes(`${nonce.say}: second`),
            },
        ],
        probes: (ctx, nonce) => ({
            first: {
                pass: ctx.answers.join('\n').includes(`${nonce.say}: first`),
                note: 'the first run',
            },
            again: {
                pass: ctx.answers.join('\n').includes(`${nonce.say}: second`),
                note: ctx.answers.join('\n').includes(`${nonce.say}: second`)
                    ? 'the second run crossed a fresh mount — no dead path stood in the way'
                    : 'the second output never came back — the run leaned on a farm that died with its call',
            },
        }),
    },
];

const askedCases = process.argv.slice(2);
const cases: Case[] = askedCases.length > 0 ? askedCases.map(id => CASES.find(c => c.id === id)!).filter(Boolean) : [...CASES];
if (askedCases.length > 0 && cases.length !== askedCases.length) {
    console.error(`unknown case — pick from: ${CASES.map(c => c.id).join(' ')}`);
    process.exit(1);
}

try {
    await embed('ping');
} catch {
    console.error(`[projection eval skipped: the embedder is unreachable at ${process.env.EMBED_URL ?? 'http://127.0.0.1:8600/embed'} — npm run embed:up]`);
    process.exit(1);
}

const resultsDir = join(dirname(fileURLToPath(import.meta.url)), 'results');
mkdirSync(resultsDir, { recursive: true });
const outFile = join(resultsDir, `${Date.now()}-projection-${MODEL_NAME.replace(/[^a-z0-9.-]+/gi, '_')}.jsonl`);
const emit = (record: any) => appendFileSync(outFile, JSON.stringify(record) + '\n');
const stamp = () => new Date().toISOString();

async function run(kase: Case, index: number) {
    const disk = await mkdtemp(join(tmpdir(), 'ratchet-projection-'));
    const archive = join(await mkdtemp(join(tmpdir(), 'ratchet-projection-store-')), 'archive.jsonl');
    const nonce = { secret: `secret-${randomBytes(4).toString('hex')}`, alpha: `alpha-${randomBytes(4).toString('hex')}`, beta: `beta-${randomBytes(4).toString('hex')}`, say: `say-${randomBytes(4).toString('hex')}` };
    kase.seed?.(disk, nonce);

    const computer = new DockerComputer({ image: IMAGE, disk, secrets: openSecrets() });
    const store = new FsStore(archive);
    const answers: string[] = [];
    let streamed = '';
    let nudges = 0;
    let closing = false;
    let fused = false;
    const phases = kase.phases(nonce);
    let phase = 0; // the phase whose done() the world is waiting on

    const machine: any = new Machine({
        clock: systemClock,
        model,
        embedder: await openEmbedder(),
        meter: tiktokenMeter,
        sink: (token: string) => {
            streamed += token;
        },
        computer,
        store,
        mcp: connectMcp,
        policy: {
            COMPACT_THRESHOLD: compactThreshold(CONTEXT_WINDOW_DEFAULT, model.budget),
            CONTEXT_WINDOW: CONTEXT_WINDOW_DEFAULT,
            PREEMPT: false,
        },
        on: (event: string, d: any) => {
            // rest is rest whichever door declared it: the quiet park,
            // or a wall's forced one (turns) — the played human
            // sees the spinner stop either way and speaks
            if ((event !== 'park' && event !== 'turns') || d.agent !== machine.fg || closing) return;
            answers.push(streamed);
            streamed = '';
            const ctx: Ctx = { answers, registry: machine.registry, disk, store };
            void (async () => {
                if (phases[phase]!.done(ctx)) {
                    phase++;
                    if (phase >= phases.length || fused) {
                        closing = true;
                        machine.port.close();
                        return;
                    }
                    phases[phase]!.mutate?.(ctx);
                    machine.port.put(await phases[phase]!.line(ctx));
                } else if (nudges >= NUDGES || fused) {
                    closing = true;
                    machine.port.close();
                } else {
                    nudges++;
                    machine.port.put('good, go on');
                }
            })();
        },
    });

    console.log(`\n=== projection ${kase.id} run ${index + 1}/${RUNS} (model ${MODEL_NAME}, image ${IMAGE}) ===`);
    const started = Date.now();
    const fuse = setTimeout(() => {
        fused = true;
        console.log('  [fuse: the run outlived its wall clock — closing the world]');
        if (!closing) machine.port.close();
    }, FUSE_MS);
    fuse.unref();

    try {
        await machine.restore();
        await machine.run(await phases[0]!.line({ answers, registry: machine.registry, disk, store }));
    } finally {
        clearTimeout(fuse);
    }
    if (streamed !== '') answers.push(streamed);
    appendFileSync(outFile.replace(/\.jsonl$/, `-${kase.id}-run${index}.txt`), answers.join('\n'));

    const ctx: Ctx = { answers, registry: machine.registry, disk, store };
    const probes: Record<string, { pass: boolean; note: string }> = {
        ...kase.probes(ctx, nonce),
        smooth: {
            pass: nudges <= 1 && !fused && Date.now() - started <= 600_000,
            note: `${nudges} nudge(s), ${Math.round((Date.now() - started) / 1000)}s${fused ? ', FUSED' : ''}`,
        },
    };
    for (const [probe, { pass, note }] of Object.entries(probes)) {
        console.log(`  probe ${probe.padEnd(8)} ${pass ? 'PASS' : 'FAIL'}  ${note}`);
        emit({ ts: stamp(), kind: 'probe', model: MODEL_NAME, case: kase.id, run: index, probe, pass, note });
    }
    const passed = Object.values(probes).every(p => p.pass);
    emit({ ts: stamp(), kind: 'run', model: MODEL_NAME, case: kase.id, run: index, pass: passed, fused, nudges, ms: Date.now() - started, answers: answers.length, tail: (answers[answers.length - 1] ?? '').slice(-600) });
    console.log(`  [${kase.id} run ${index + 1}: ${passed ? 'PASS' : 'FAIL'} in ${Math.round((Date.now() - started) / 1000)}s, ${nudges} nudge(s)${fused ? ', FUSED' : ''}]`);

    await computer.close();
    await store.release();
    await rm(disk, { recursive: true, force: true }).catch(() => {});
    await rm(dirname(archive), { recursive: true, force: true }).catch(() => {});
    return passed;
}

const results: Array<{ id: string; pass: boolean }> = [];
for (const kase of cases) {
    for (let i = 0; i < RUNS; i++) results.push({ id: kase.id, pass: await run(kase, i) });
}
console.log('');
for (const kase of cases) {
    const mine = results.filter(r => r.id === kase.id);
    console.log(`projection ${kase.id}: ${mine.filter(r => r.pass).length}/${mine.length} run(s) passed`);
}
console.log(`results: ${outFile}`);
process.exit(results.every(r => r.pass) ? 0 : 1);
