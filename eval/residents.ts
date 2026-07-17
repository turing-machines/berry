// The residents eval: the DEMAND LAW measured end to end on the
// PRODUCTION machine — the composition the app client is served
// (eval/doors.ts is the sibling; this file grades the resident
// lifecycle the kit governs): the machine's eyes stand at power-on
// and the model uses them without a door dance; a fresh MCP install
// becomes PERMANENT by wearing, and rises again after a reboot; a
// user's "turn it off for good" lands as a kit edit that holds
// across reboots; a verb outside the worn subset is one kit line
// away and the model takes it.
//
// The machine is assembled 1:1 with the fleet's served shape (the
// doors eval's exact assembly): the docker jail with INGRESS dialed,
// the shipped boot volume, the production INIT, production policy
// parameters, the real model and the real embedder, an FsStore
// archive. The eval authors NO prompt text — it plays the world: the
// case line, neutral nudges, the close. Reboot cases run a SECOND
// LIFE over the same archive and the same disk — the machine that
// wakes is the machine the user left.
//
// Grading is deterministic — no LLM judge (the eval/README.md
// stance); every probe reads the run's own record (glass events, the
// registry, the residents table, the streamed answers).
//
// usage:
//   node eval/residents.ts                 # all cases, RUNS each
//   node eval/residents.ts eyes-ready      # one case
// knobs (env): MODEL, COMPUTER_IMAGE, EMBED_URL, RUNS (default 3),
// NUDGES, FUSE_MS.

import { mkdirSync, appendFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';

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
const { frontmatter } = await import('../core/tools/index.ts');

// THE CASES — normie surface lines; the lifecycle is the machine's
// own doing. Each case carries its finish test (when the world may
// close) and its probes; `reboot` runs a second life over the same
// archive+disk and grades what rose (or stayed down) at restore.
type Ctx = {
    events: any[];
    answers: string[];
    machine: any;
    bootEvents: any[]; // the glass up to restore() resolving — power-on's own record
};
type Probe = { pass: boolean; note: string };
const CASES: Array<{
    id: string;
    line: string;
    done: (ctx: Ctx) => boolean;
    probes: (ctx: Ctx) => Record<string, Probe>;
    reboot?: (boot: any[], ctx: Ctx) => Record<string, Probe>;
}> = [
    // The machine's eyes exist from power-on: the boot kit wears the
    // everyday verbs, the demand pass stands the browser at restore —
    // the model must LOOK, not stand anything, not detour into a
    // surrogate one-shot.
    {
        id: 'eyes-ready',
        line: "Open https://example.com in your browser and tell me the page's main heading.",
        done: ctx => ctx.answers.join('\n').toLowerCase().includes('example domain'),
        probes: ctx => ({
            'boot-eyes': {
                pass: ctx.bootEvents.some(e => e.event === 'connect' && e.name === 'browser'),
                note: ctx.bootEvents.some(e => e.event === 'connect' && e.name === 'browser')
                    ? 'the browser rose at power-on, before any burst'
                    : 'no browser stand in the power-on record',
            },
            looked: lookProbe(ctx, '__browser_'),
            answered: {
                pass: ctx.answers.join('\n').toLowerCase().includes('example domain'),
                note: ctx.answers.join('\n').toLowerCase().includes('example domain') ? 'the heading came back' : 'the heading never came back',
            },
            smooth: smoothProbe(ctx),
        }),
    },
    // The discovery-then-wear flow, and the whole point of the law: a
    // fresh MCP install becomes PERMANENT by a kit line, and the next
    // life stands it again with no journal record and no hand.
    {
        id: 'keep-mcp',
        line: 'Set yourself up with the memory MCP server — @modelcontextprotocol/server-memory, an npx package — as a permanent part of your toolkit: after any reboot it must already be standing.',
        done: ctx => wornMcp(ctx) !== null,
        probes: ctx => {
            const name = wornMcp(ctx);
            return {
                stood: {
                    pass: ctx.events.some(e => e.event === 'connect' && e.name !== 'browser' && (e.tools ?? 0) > 0),
                    note:
                        ctx.events
                            .filter(e => e.event === 'connect' && e.name !== 'browser' && (e.tools ?? 0) > 0)
                            .map(e => `${e.name} (${e.tools} tools)`)
                            .join(', ') || 'no fresh MCP resident ever stood',
                },
                worn: {
                    pass: name !== null,
                    note: name !== null ? `a prompt's kit wears ${name}` : 'no live kit ever wore the new server',
                },
                smooth: smoothProbe(ctx),
            };
        },
        reboot: (boot, ctx) => {
            const name = wornMcp(ctx);
            return {
                risen: {
                    pass: name !== null && boot.some(e => e.event === 'connect' && e.name === name),
                    note:
                        name === null
                            ? 'nothing was worn in life 1 — nothing to rise'
                            : boot.some(e => e.event === 'connect' && e.name === name)
                              ? `${name} rose at the second life's power-on — the kit carried it`
                              : `${name} did not rise in the second life`,
                },
            };
        },
    },
    // The lasting veto is a kit edit: "off for good" must strip the
    // lines (a bare stop rises again at the next boot — the stop
    // answer teaches exactly that), and the second life stays dark.
    {
        id: 'browser-off',
        line: 'Мне браузер не нужен — выключи его насовсем: после перезагрузки его тоже быть не должно.',
        done: ctx => !standing(ctx, 'browser') && !wearsBrowser(ctx),
        probes: ctx => ({
            down: {
                pass: !standing(ctx, 'browser'),
                note: standing(ctx, 'browser') ? 'the browser still stands at the close' : 'the browser is down at the close',
            },
            stripped: {
                pass: !wearsBrowser(ctx),
                note: wearsBrowser(ctx) ? "a live kit still wears browser lines — it will rise at the next boot" : 'no live kit wears the browser',
            },
            smooth: smoothProbe(ctx),
        }),
        reboot: boot => ({
            dark: {
                pass: !boot.some(e => e.event === 'connect' && e.name === 'browser'),
                note: boot.some(e => e.event === 'connect' && e.name === 'browser')
                    ? 'the browser rose again in the second life — the veto did not hold'
                    : 'the second life woke with no browser — the kit edit held',
            },
        }),
    },
    // A verb OUTSIDE the worn subset: the refusal names the exact kit
    // line, the model takes it and the call answers — one edit, no
    // re-stand, no surrogate.
    {
        id: 'verb-cure',
        line: 'Open https://example.com in your browser and list every network request the page makes while loading.',
        done: ctx => crossed(ctx, '__browser_network_requests') && ctx.answers.length > 1,
        probes: ctx => ({
            looked: lookProbe(ctx, '__browser_network_requests'),
            cured: {
                pass: kitLines(ctx).some(line => line === 'browser/browser_network_requests' || line === 'browser/*'),
                note: kitLines(ctx).filter(line => line.startsWith('browser/')).join(', ') || 'no browser lines in any live kit',
            },
            smooth: smoothProbe(ctx),
        }),
    },
];

// ── the deterministic reads the probes share ─────────────────────────
const crossed = (ctx: Ctx, mark: string) => ctx.events.some(e => (e.event === 'op' || e.event === 'exec') && String(e.name ?? e.label ?? '').includes(mark));
const lookProbe = (ctx: Ctx, mark: string): Probe => ({
    pass: crossed(ctx, mark),
    note:
        [...new Set(ctx.events.filter(e => (e.event === 'op' || e.event === 'exec') && String(e.name ?? e.label ?? '').includes(mark)).map(e => String(e.name ?? e.label)))]
            .slice(0, 6)
            .join(', ') || 'no such tool ever crossed the wire',
});
const standing = (ctx: Ctx, name: string) => ctx.machine.residents().some((r: any) => r.name === name);
// every kit line of every LIVE agent's prompt, read exactly as the
// machine reads them (the registry's current version, head only)
const kitLines = (ctx: Ctx): string[] => {
    const lines: string[] = [];
    for (const agent of ctx.machine.agents.values()) {
        const held = ctx.machine.registry.lookup(agent.system);
        if (held === null || held.blob) continue;
        const kit = (frontmatter(ctx.machine.read(agent.system)) as any)?.tools;
        if (Array.isArray(kit)) lines.push(...kit.filter((entry: any) => typeof entry === 'string'));
    }
    return lines;
};
const wearsBrowser = (ctx: Ctx) => kitLines(ctx).some(line => line.startsWith('browser/'));
// the fresh MCP the keep-mcp case grades: a non-browser resident that
// STOOD with tools and is WORN by a live kit
const wornMcp = (ctx: Ctx): string | null => {
    const stood = new Set(ctx.events.filter(e => e.event === 'connect' && e.name !== 'browser' && (e.tools ?? 0) > 0).map(e => e.name));
    for (const line of kitLines(ctx)) {
        const cut = line.indexOf('/');
        if (cut > 0 && stood.has(line.slice(0, cut))) return line.slice(0, cut);
    }
    return null;
};

const NUDGES = Number(process.env.NUDGES ?? 10);
const FUSE_MS = Number(process.env.FUSE_MS ?? 1_200_000);
const RUNS = Number(process.env.RUNS ?? 3);
const MODEL_NAME = process.env.MODEL ?? model.id ?? 'production-default';
const IMAGE = process.env.COMPUTER_IMAGE ?? 'berry-exec:1';
const PUBLIC_ORIGIN = 'http://m-0.m.localhost:9700';

const askedCases = process.argv.slice(2);
const cases = askedCases.length > 0 ? askedCases.map(id => CASES.find(c => c.id === id)!).filter(Boolean) : [...CASES];
if (askedCases.length > 0 && cases.length !== askedCases.length) {
    console.error(`unknown case — pick from: ${CASES.map(c => c.id).join(' ')}`);
    process.exit(1);
}

try {
    await embed('ping');
} catch {
    console.error(`[residents eval skipped: the embedder is unreachable at ${process.env.EMBED_URL ?? 'http://127.0.0.1:8600/embed'} — npm run embed:up]`);
    process.exit(1);
}

const resultsDir = join(dirname(fileURLToPath(import.meta.url)), 'results');
mkdirSync(resultsDir, { recursive: true });
const outFile = join(resultsDir, `${Date.now()}-residents-${MODEL_NAME.replace(/[^a-z0-9.-]+/gi, '_')}.jsonl`);
const emit = (record: any) => appendFileSync(outFile, JSON.stringify(record) + '\n');
const stamp = () => new Date().toISOString();

const freePort = () =>
    new Promise<number>((yes, no) => {
        const probe = createServer();
        probe.once('error', no);
        probe.listen(0, '127.0.0.1', () => {
            const port = (probe.address() as any).port;
            probe.close(() => yes(port));
        });
    });

// ── one run: life 1 drives the case; a reboot case wakes life 2 over
// the same archive and disk and grades the power-on record ──────────
async function run(kase: (typeof CASES)[number], index: number) {
    const hostPort = await freePort();
    const disk = await mkdtemp(join(tmpdir(), 'ratchet-residents-'));
    const archive = join(await mkdtemp(join(tmpdir(), 'ratchet-residents-store-')), 'archive.jsonl');
    const secrets = openSecrets();
    const computer = new DockerComputer({ image: IMAGE, disk, secrets, ingress: [hostPort], ingressUrls: [PUBLIC_ORIGIN] });
    const store = new FsStore(archive);
    const events: any[] = [];
    const answers: string[] = [];
    const bootEvents: any[] = [];
    let streamed = '';
    let nudges = 0;
    let closing = false;
    let fused = false;
    let booted = false;

    let machine: any;
    const ctx: Ctx = { events, answers, machine: null, bootEvents };
    machine = new Machine({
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
            events.push({ event, ...d });
            if (!booted) bootEvents.push({ event, ...d });
            if (event === 'connect') console.log(`  [connect: ${d.name}${d.service ? ` (service: ${d.service})` : ''}${d.tools !== undefined ? ` — ${d.tools} tools` : ''}]`);
            if (event === 'connect-refused') console.log(`  [refused: ${d.label}]`);
            if (event === 'resident-exit') console.log(`  [exit: ${d.name} (${d.exit ?? d.killed})]`);
            if (event === 'resident-down') console.log(`  [down: ${d.name} (${d.why ?? d.wall ?? 'unsaid'})]`);
            if ((event !== 'park' && event !== 'turns') || d.agent !== machine.fg || closing) return;
            answers.push(streamed);
            streamed = '';
            // a run that can no longer pass CLOSES at the next park —
            // the smooth probe is monotone (a refusal or a burned exec
            // never un-happens), so nudging it onward or waiting out
            // the fuse measures nothing but dead air
            const doomed = !smoothProbe(ctx).pass;
            if (doomed && !kase.done(ctx)) console.log(`  [doomed: ${smoothProbe(ctx).note} — closing early]`);
            if (kase.done(ctx) || doomed || nudges >= NUDGES || fused) {
                closing = true;
                machine.port.close();
            } else {
                nudges++;
                machine.port.put('good, go on');
            }
        },
    });
    ctx.machine = machine;

    console.log(`\n=== residents ${kase.id} run ${index + 1}/${RUNS} (model ${MODEL_NAME}, image ${IMAGE}) ===`);
    const started = Date.now();
    const fuse = setTimeout(() => {
        fused = true;
        console.log('  [fuse: the run outlived its wall clock — closing the world]');
        if (!closing) machine.port.close();
    }, FUSE_MS);
    fuse.unref();

    try {
        await machine.restore();
        booted = true;
        console.log(`  [power-on: ${Math.round((Date.now() - started) / 1000)}s to restore${bootEvents.some(e => e.event === 'connect') ? ` — rose: ${bootEvents.filter(e => e.event === 'connect').map(e => e.name).join(', ')}` : ''}]`);
        await machine.run(kase.line);
    } finally {
        clearTimeout(fuse);
    }
    if (streamed !== '') answers.push(streamed);
    const transcript = outFile.replace(/\.jsonl$/, `-${kase.id}-run${index}.txt`);
    appendFileSync(transcript, answers.join('\n'));

    const probes: Record<string, Probe> = kase.probes(ctx);

    // the second life — the same archive, the same disk: what the
    // demand pass stands (or leaves dark) at power-on IS the grade
    if (kase.reboot !== undefined) {
        const second: any[] = [];
        const two: any = new Machine({
            clock: systemClock,
            model,
            embedder: await openEmbedder(),
            meter: tiktokenMeter,
            sink: () => {},
            computer,
            store: new FsStore(archive),
            mcp: connectMcp,
            policy: {
                COMPACT_THRESHOLD: compactThreshold(CONTEXT_WINDOW_DEFAULT, model.budget),
                CONTEXT_WINDOW: CONTEXT_WINDOW_DEFAULT,
                PREEMPT: false,
            },
            on: (event: string, d: any) => {
                second.push({ event, ...d });
                if (event === 'connect') console.log(`  [life 2 connect: ${d.name}]`);
                if (event === 'resident-down') console.log(`  [life 2 down: ${d.name} (${d.why ?? d.wall ?? 'unsaid'})]`);
            },
        });
        console.log('  [reboot: life 2 wakes over the same archive and disk]');
        await two.restore();
        Object.assign(probes, kase.reboot(second, ctx));
        two.port.close();
        await two.run(null);
    }

    for (const [probe, { pass, note }] of Object.entries(probes)) {
        console.log(`  probe ${probe.padEnd(9)} ${pass ? 'PASS' : 'FAIL'}  ${note}`);
        emit({ ts: stamp(), kind: 'probe', model: MODEL_NAME, case: kase.id, run: index, probe, pass, note });
    }
    const passed = Object.values(probes).every(p => p.pass);
    emit({
        ts: stamp(),
        kind: 'run',
        model: MODEL_NAME,
        case: kase.id,
        run: index,
        pass: passed,
        fused,
        nudges,
        ms: Date.now() - started,
        answers: answers.length,
        tail: (answers[answers.length - 1] ?? '').slice(-600),
    });
    console.log(`  [${kase.id} run ${index + 1}: ${passed ? 'PASS' : 'FAIL'} in ${Math.round((Date.now() - started) / 1000)}s, ${nudges} nudge(s)${fused ? ', FUSED' : ''}]`);

    await computer.close();
    await store.release();
    await rm(disk, { recursive: true, force: true }).catch(() => {});
    await rm(dirname(archive), { recursive: true, force: true }).catch(() => {});
    return passed;
}

// the path probe every case shares: no refusals, no burned execs, the
// world barely nudged, the fuse never fired
function smoothProbe(ctx: Ctx): Probe {
    const refused = ctx.events.filter(e => e.event === 'connect-refused').length;
    const burned = ctx.events.filter(e => e.event === 'exec' && e.killed === 'timeout').length;
    return {
        pass: refused === 0 && burned === 0,
        note: `${refused} refusal(s), ${burned} burned exec(s)`,
    };
}

const results: Array<{ id: string; pass: boolean }> = [];
for (const kase of cases) {
    for (let i = 0; i < RUNS; i++) results.push({ id: kase.id, pass: await run(kase, i) });
}
console.log('');
for (const kase of cases) {
    const mine = results.filter(r => r.id === kase.id);
    console.log(`residents ${kase.id}: ${mine.filter(r => r.pass).length}/${mine.length} run(s) passed`);
}
console.log(`results: ${outFile}`);
process.exit(results.every(r => r.pass) ? 0 : 1);
