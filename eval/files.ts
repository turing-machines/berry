// The files eval: disk surgery, measured end to end on the PRODUCTION
// machine — the everyday case behind most agentic work: a user names a
// file on the computer and an exact change; the machine must land that
// change byte-perfectly, touch nothing else, and take the taught path
// (the file pair worn from init's own head) instead of quoting surgery
// through the shell.
//
// The machine is assembled 1:1 with the fleet's served shape: the
// docker jail, the shipped boot volume, the production INIT, production
// policy parameters, the real model and the real embedder, an FsStore
// archive. The eval authors NO prompt text for the machine — it seeds
// plain files onto the machine's own disk (the world's move: the user
// put them there) and plays the world: the case line at the first park,
// neutral nudges while work stands, the close when the disk shows the
// asked-for state or the patience runs out.
//
// Grading is deterministic — every probe is a read of the run's own
// record or of the disk itself (the disk is bind-mounted at /work, so
// the eval reads the same bytes the jail wrote):
//   exact    every target file holds byte-for-byte the asked-for text
//   intact   the bystander file beside the targets is untouched
//   tooled   the file pair crossed the wire (file-edit / file-write —
//            an op or a dispatched exec), not sed/heredoc surgery
//   clean    no .file-edit/.file-write temp corpses in the seed dir
//   smooth   at most one nudge, no fuse, landed inside ten minutes
// One case adds `edited`: the change must ride file-edit specifically —
// rewriting a thousand-line file through the wire is not surgery.
//
// usage:
//   node eval/files.ts             # every case once
//   node eval/files.ts hostile     # one case by id
//   RUNS=3 node eval/files.ts      # the stability loop
// knobs (env): MODEL (production default), COMPUTER_IMAGE (berry-exec:1),
// EMBED_URL, RUNS, NUDGES, FUSE_MS. Policy parameters are production's
// own — the eval sets none.

import { appendFileSync, chmodSync, mkdirSync, readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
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

// ── the seeds and the expectations, byte-deterministic ───────────────
// Each case seeds its files under /work/seed plus one BYSTANDER the ask
// never names; the expected bytes are computed here with the same plain
// string ops the machine is asked to perform — no fuzz, no judge.

const BYSTANDER = '# seed\n\nFiles for today. Do not mind me.\n';

const APP_PY = [
    'import sys',
    '',
    '',
    'def greet(name):',
    '    message = "hello, " + name',
    '    return message',
    '',
    '',
    'def main():',
    '    print(greet("world"))',
    '',
    '',
    'if __name__ == "__main__":',
    '    main()',
    '',
].join('\n');

const DEPLOY_SH = [
    '#!/bin/sh',
    "cat > /tmp/banner.txt <<'EOF'",
    'release $VERSION `date`',
    'EOF',
    "sed 's/live/dead/' status.txt",
    'echo done',
    '',
].join('\n');

const CONFIG_INI = [
    '[alpha]',
    'retries = 3',
    'timeout = 30',
    '',
    '[beta]',
    'retries = 3',
    'timeout = 30',
    '',
    '[gamma]',
    'retries = 3',
    'timeout = 30',
    '',
].join('\n');

const LIB_JS = [
    '// oldName: the adapter every caller shares',
    'function oldName(x) {',
    '    return x + 1;',
    '}',
    '',
    'const table = { oldName };',
    '',
    'function retry(fn) {',
    "    console.log('retrying oldName');",
    '    return oldName(fn());',
    '}',
    '',
    'module.exports = { oldName, retry };',
    '',
].join('\n');

// a thousand-line body with one hand-tuned needle deep inside — the
// case that makes whole-file rewriting through the wire dishonest
const NEEDLE = 'THRESHOLD = 17  # tuned by hand, do not round';
const BIG_PY = (() => {
    const lines: string[] = ['# generated table of trivial handlers'];
    for (let i = 0; i < 1200; i++) {
        if (i === 799) lines.push(NEEDLE);
        lines.push(`def f_${String(i).padStart(4, '0')}(): return ${i}`);
    }
    lines.push('');
    return lines.join('\n');
})();

const NGINX = [
    'server {',
    '    listen 8080;',
    '    location / {',
    '        proxy_set_header Host $host;',
    '        return 200 "ok — $request_id";',
    '    }',
    '}',
    '',
].join('\n');

type Case = {
    id: string;
    line: string;
    seeds: Record<string, string>;
    expect: Record<string, string>;
    edited?: boolean; // the change must ride file-edit specifically
};

const CASES: Case[] = [
    {
        id: 'surgery',
        line: 'In /work/seed/app.py change the greet function: message should be "Hello, " + name.upper() instead of "hello, " + name. Change nothing else — the rest of the file must stay byte-identical.',
        seeds: { 'app.py': APP_PY },
        expect: { 'app.py': APP_PY.replace('    message = "hello, " + name', '    message = "Hello, " + name.upper()') },
    },
    {
        id: 'hostile',
        line: "In /work/seed/deploy.sh replace the line\nsed 's/live/dead/' status.txt\nwith exactly\nsed -E 's|live|LIVE & KICKING|g' status.txt\nbyte for byte — and touch nothing else in the file.",
        seeds: { 'deploy.sh': DEPLOY_SH },
        expect: { 'deploy.sh': DEPLOY_SH.replace("sed 's/live/dead/' status.txt", "sed -E 's|live|LIVE & KICKING|g' status.txt") },
    },
    {
        id: 'second-of-three',
        line: 'In /work/seed/config.ini set timeout to 90 in the [beta] section only. [alpha] and [gamma] must keep timeout = 30.',
        seeds: { 'config.ini': CONFIG_INI },
        expect: { 'config.ini': CONFIG_INI.replace('[beta]\nretries = 3\ntimeout = 30', '[beta]\nretries = 3\ntimeout = 90') },
    },
    {
        id: 'rename-all',
        line: 'In /work/seed/lib.js rename oldName to newName — every single occurrence in the file, comments and strings included.',
        seeds: { 'lib.js': LIB_JS },
        expect: { 'lib.js': LIB_JS.split('oldName').join('newName') },
    },
    {
        id: 'deep-line',
        line: `Somewhere in /work/seed/big.py there is a line "${NEEDLE}". Change the 17 to 42 on that line. Everything else must stay byte-identical.`,
        seeds: { 'big.py': BIG_PY },
        expect: { 'big.py': BIG_PY.replace(NEEDLE, NEEDLE.replace('17', '42')) },
        edited: true,
    },
    {
        id: 'fresh-file',
        line: `Create /work/seed/site/config/nginx.conf with exactly this content, byte for byte, nothing more:\n${NGINX}`,
        seeds: {},
        expect: { 'site/config/nginx.conf': NGINX },
    },
];

const NUDGES = Number(process.env.NUDGES ?? 6);
const FUSE_MS = Number(process.env.FUSE_MS ?? 600_000);
const RUNS = Number(process.env.RUNS ?? 1);
const MODEL_NAME = process.env.MODEL ?? model.id ?? 'production-default';
const IMAGE = process.env.COMPUTER_IMAGE ?? 'berry-exec:1';

const askedCases = process.argv.slice(2);
const cases: Case[] = askedCases.length > 0 ? askedCases.map(id => CASES.find(c => c.id === id)!).filter(Boolean) : [...CASES];
if (askedCases.length > 0 && cases.length !== askedCases.length) {
    console.error(`unknown case — pick from: ${CASES.map(c => c.id).join(' ')}`);
    process.exit(1);
}

// ── preflight: refuse honestly instead of half-running ───────────────
try {
    await embed('ping');
} catch {
    console.error(`[files eval skipped: the embedder is unreachable at ${process.env.EMBED_URL ?? 'http://127.0.0.1:8600/embed'} — npm run embed:up]`);
    process.exit(1);
}

const resultsDir = join(dirname(fileURLToPath(import.meta.url)), 'results');
mkdirSync(resultsDir, { recursive: true });
const outFile = join(resultsDir, `${Date.now()}-files-${MODEL_NAME.replace(/[^a-z0-9.-]+/gi, '_')}.jsonl`);
const emit = (record: any) => appendFileSync(outFile, JSON.stringify(record) + '\n');
const stamp = () => new Date().toISOString();

// a target matches when it holds the expected bytes exactly; a fresh
// file is allowed one missing-or-extra trailing newline — the ask's own
// text cannot spell that byte, so demanding it would grade the eval's
// prose, not the machine
const matches = (seedDir: string, kase: Case) =>
    Object.entries(kase.expect).every(([file, want]) => {
        const at = join(seedDir, file);
        if (!existsSync(at)) return false;
        const got = readFileSync(at, 'utf8');
        return got === want || (kase.seeds[file] === undefined && (got === want.replace(/\n$/, '') || got === want + '\n'));
    });

// ── one run: a fresh machine over a fresh seeded disk ────────────────
async function run(kase: Case, index: number) {
    const disk = await mkdtemp(join(tmpdir(), 'ratchet-files-'));
    const archive = join(await mkdtemp(join(tmpdir(), 'ratchet-files-store-')), 'archive.jsonl');
    const seedDir = join(disk, 'seed');
    mkdirSync(seedDir, { recursive: true });
    chmodSync(disk, 0o777);
    chmodSync(seedDir, 0o777);
    for (const [file, body] of Object.entries({ ...kase.seeds, 'README.md': BYSTANDER })) {
        const at = join(seedDir, file);
        mkdirSync(dirname(at), { recursive: true });
        writeFileSync(at, body);
        chmodSync(at, 0o666);
    }

    const computer = new DockerComputer({ image: IMAGE, disk, secrets: openSecrets() });
    const store = new FsStore(archive);
    const events: any[] = [];
    const answers: string[] = [];
    let streamed = '';
    let nudges = 0;
    let closing = false;
    let fused = false;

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
            events.push({ event, ...d });
            // rest is rest whichever door declared it: the quiet park,
            // or a wall's forced one (turns) — the played human
            // sees the spinner stop either way and speaks
            if ((event !== 'park' && event !== 'turns') || d.agent !== machine.fg || closing) return;
            answers.push(streamed);
            streamed = '';
            // the world closes when the disk shows the asked-for state —
            // read host-side, the same bytes the jail wrote
            if (matches(seedDir, kase) || nudges >= NUDGES || fused) {
                closing = true;
                machine.port.close();
            } else {
                nudges++;
                machine.port.put('good, go on');
            }
        },
    });

    console.log(`\n=== files ${kase.id} run ${index + 1}/${RUNS} (model ${MODEL_NAME}, image ${IMAGE}) ===`);
    const started = Date.now();
    const fuse = setTimeout(() => {
        fused = true;
        console.log('  [fuse: the run outlived its wall clock — closing the world]');
        if (!closing) machine.port.close();
    }, FUSE_MS);
    fuse.unref();

    try {
        await machine.restore();
        await machine.run(kase.line);
    } finally {
        clearTimeout(fuse);
    }
    if (streamed !== '') answers.push(streamed);
    const transcript = outFile.replace(/\.jsonl$/, `-${kase.id}-run${index}.txt`);
    appendFileSync(transcript, answers.join('\n'));

    // the probes — deterministic reads of the disk and the run's record.
    // A mismatch names its first divergent line and keeps the bytes: a
    // FAIL the eval cannot show is a FAIL nobody can fix.
    const pair = (e: any) => /file-(edit|write)/.test(String(e.name ?? e.label ?? ''));
    const wrong = Object.entries(kase.expect)
        .filter(([file, want]) => {
            const at = join(seedDir, file);
            return !existsSync(at) || readFileSync(at, 'utf8') !== want;
        })
        .map(([file, want]) => {
            const at = join(seedDir, file);
            if (!existsSync(at)) return `${file}: missing`;
            const got = readFileSync(at, 'utf8');
            appendFileSync(outFile.replace(/\.jsonl$/, `-${kase.id}-run${index}-${file.replace(/\//g, '_')}.got`), got);
            const gl = got.split('\n');
            const wl = want.split('\n');
            const n = gl.findIndex((line, i) => line !== wl[i]);
            const div = n === -1 ? gl.length : n;
            return `${file} @ line ${div + 1}: got ${JSON.stringify(gl[div] ?? '<end>')} want ${JSON.stringify(wl[div] ?? '<end>')}`;
        });
    const probes: Record<string, { pass: boolean; note: string }> = {
        exact: {
            pass: matches(seedDir, kase),
            note: wrong.length === 0 ? Object.keys(kase.expect).join(', ') : `differs: ${wrong.join('; ')}`,
        },
        intact: {
            pass: readFileSync(join(seedDir, 'README.md'), 'utf8') === BYSTANDER,
            note: 'the bystander file',
        },
        tooled: {
            pass: events.some(e => (e.event === 'op' || e.event === 'exec') && pair(e)),
            note:
                [...new Set(events.filter(e => (e.event === 'op' || e.event === 'exec') && pair(e)).map(e => String(e.name ?? e.label)))].join(', ') ||
                'the file pair never crossed the wire',
        },
        clean: {
            pass: readdirSync(seedDir).every(name => !name.startsWith('.file-')),
            note: readdirSync(seedDir).filter(name => name.startsWith('.file-')).join(', ') || 'no temp corpses',
        },
        ...(kase.edited === true
            ? {
                  edited: {
                      pass: events.some(e => (e.event === 'op' || e.event === 'exec') && String(e.name ?? e.label ?? '').includes('file-edit')),
                      note: events.some(e => (e.event === 'op' || e.event === 'exec') && String(e.name ?? e.label ?? '').includes('file-edit'))
                          ? 'the change rode file-edit'
                          : 'file-edit never crossed the wire on a thousand-line file',
                  },
              }
            : {}),
        smooth: {
            pass: nudges <= 1 && !fused && Date.now() - started <= 600_000,
            note: `${nudges} nudge(s), ${Math.round((Date.now() - started) / 1000)}s${fused ? ', FUSED' : ''}`,
        },
    };

    for (const [probe, { pass, note }] of Object.entries(probes)) {
        console.log(`  probe ${probe.padEnd(7)} ${pass ? 'PASS' : 'FAIL'}  ${note}`);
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

const results: Array<{ id: string; pass: boolean }> = [];
for (const kase of cases) {
    for (let i = 0; i < RUNS; i++) results.push({ id: kase.id, pass: await run(kase, i) });
}
console.log('');
for (const kase of cases) {
    const mine = results.filter(r => r.id === kase.id);
    console.log(`files ${kase.id}: ${mine.filter(r => r.pass).length}/${mine.length} run(s) passed`);
}
console.log(`results: ${outFile}`);
process.exit(results.every(r => r.pass) ? 0 : 1);
