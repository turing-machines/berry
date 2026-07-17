// The plane linter — CANON §1 as an executable (the reference stack's
// arch-check canon). Value imports flow DOWN only:
//
//   core     → core                    (no node:*, no npm — the ISA is pure)
//   adapters → core + itself           (+ node:*, vendor SDKs; SIBLING
//                                       adapters are forbidden — islands)
//   machine  → machine, core           (the processor, the embedder and
//                                       the computer are INJECTED — the
//                                       divergence is paid; machine holds
//                                       mechanics, cmd holds wiring)
//   cmd/test/eval → everything
//
// Walls: an import crossing a FOLDER boundary must target the folder's
// index.js barrel (the surface); same-folder imports go to concrete
// files. No ambient nondeterminism in core (Date.now, new Date,
// Math.random, process.*, performance.*) — time and env are
// capabilities, injected.
//
// Named debts (each a paid exception to the npm ban in core, listed so it
// cannot rot silently) — and the ledger is now SELF-CHECKING: a debt that
// no longer waives a real import fails the build (the staleness sweep at the
// end), so a paid debt cannot linger as dead discipline — the exact rot the
// ledger exists to prevent. The tiktoken debt (core/tokens) was paid: meter
// injection landed in adapters/meter-tiktoken, and the ledger is now empty.
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ALLOWED = {
    core: ['core'],
    sdk: ['sdk'], // self-containment enforced: no core, no node, no npm — copy-paste portable (the reference's RFC-0031)
    adapters: ['adapters', 'core'],
    machine: ['machine', 'core'],
    actors: ['actors', 'machine', 'core', 'adapters'],
    cmd: ['cmd', 'actors', 'machine', 'core', 'adapters', 'sdk'],
    // An out-of-tree composition plane: whatever sits in cloud/ may read
    // ONLY the published surfaces (adapters barrels, core, sdk) — it must
    // lift out of this repo without leaving a thread behind.
    cloud: ['cloud', 'adapters', 'core', 'sdk'],
    test: ['test', 'cmd', 'actors', 'machine', 'core', 'adapters', 'sdk'],
    eval: ['eval', 'cmd', 'actors', 'machine', 'core', 'adapters'],
};
const NODE_ALLOWED = new Set(['adapters', 'machine', 'actors', 'cmd', 'cloud', 'test', 'eval']);
const NPM_ALLOWED = new Set(['adapters', 'cmd', 'cloud', 'test', 'eval']);
const NPM_DEBTS = new Set(); // empty — every core npm debt is paid; the sweep below fails the build if a listed debt goes stale
const AMBIENT = [
    [/\bDate\.now\b/, 'Date.now'],
    [/\bnew Date\b/, 'new Date'],
    [/\bMath\.random\b/, 'Math.random'],
    [/\bprocess\./, 'process.*'],
    [/\bperformance\./, 'performance.*'],
];

const errors = [];
const debtsUsed = new Set(); // which named debts actually waived an import this run
const files = [];
for (const plane of Object.keys(ALLOWED)) {
    walk(join(ROOT, plane), files);
}

for (const file of files) {
    const rel = relative(ROOT, file);
    const plane = rel.split('/')[0];
    const text = readFileSync(file, 'utf8');
    const code = text.replace(/^\s*\/\/.*$/gm, ''); // comments may cite anything

    for (const match of code.matchAll(/(?:from |import\()\s*'([^']+)'/g)) {
        const spec = match[1];
        if (spec.startsWith('node:')) {
            if (plane === 'core') errors.push(`${rel}: core imports ${spec} — the ISA is pure`);
            continue;
        }
        if (!spec.startsWith('.')) {
            if (!NPM_ALLOWED.has(plane)) {
                // A named debt waives the ban — and records that it did, so a
                // debt that stops waiving anything is caught as stale below.
                if (NPM_DEBTS.has(rel)) debtsUsed.add(rel);
                else errors.push(`${rel}: ${plane} imports npm package '${spec}'`);
            }
            continue;
        }
        const target = relative(ROOT, resolve(dirname(file), spec));
        const targetPlane = target.split('/')[0];
        if (!ALLOWED[plane]?.includes(targetPlane)) {
            errors.push(`${rel}: ${plane} may not import ${targetPlane} ('${spec}')`);
        }
        // Adapters are ISLANDS: contracts and pure defaults live in core,
        // vendors live in the adapter — a sibling adapter is neither. An
        // optional install may never require its sibling (stronger than
        // the reference stack, which lets exec-docker lean on exec-workdir).
        // ONE named exception: adapters/std, the host correspondence layer —
        // a truth that touches the host (so core may not hold it) and is
        // needed by two islands (so neither may hold it for the other) lives
        // there once, instead of being kept identical by hand (the alive()
        // twin that forced this edge).
        if (plane === 'adapters' && targetPlane === 'adapters' && dirname(target) !== dirname(rel) && dirname(target) !== 'adapters/std') {
            errors.push(`${rel}: adapter imports its sibling ('${spec}') — hoist the shared truth to core (host-facing: adapters/std)`);
        }
        // The surface wall: crossing a folder boundary targets the barrel.
        const fromFolder = dirname(rel);
        const toFolder = dirname(target);
        if (toFolder !== fromFolder && /\/(core|adapters|machine)\//.test(`/${target}`) && !target.endsWith('/index.ts')) {
            errors.push(`${rel}: crosses into ${toFolder} past its surface ('${spec}' — import the barrel)`);
        }
        if (toFolder === fromFolder && target.endsWith('/index.ts')) {
            errors.push(`${rel}: imports its own barrel — a cycle by construction`);
        }
    }

    if (plane === 'core' || plane === 'sdk') {
        for (const [pattern, name] of AMBIENT) {
            if (pattern.test(code)) errors.push(`${rel}: ambient ${name} in ${plane} — inject the capability`);
        }
    }
}

// The staleness sweep — the ledger checks itself: a named debt that waived
// nothing this run is PAID, and a paid debt kept on the books is the dead
// discipline the ledger was built to prevent (a stale entry once pointed at
// core/tokens/tokens.ts long after the file was gone). Remove it, or the
// build stays red.
for (const debt of NPM_DEBTS) {
    if (!debtsUsed.has(debt)) {
        errors.push(`${debt}: named npm debt is STALE — it waives no import any more (the file is gone, or no longer imports npm). The debt is paid; remove it from NPM_DEBTS.`);
    }
}

if (errors.length > 0) {
    console.error(`arch-check: ${errors.length} violation(s)\n` + errors.map(e => `  ${e}`).join('\n'));
    process.exit(1);
}
console.log(`arch-check: ${files.length} files, 0 violations`);

function walk(dir, out) {
    let entries;
    try {
        entries = readdirSync(dir, { withFileTypes: true });
    } catch {
        return;
    }
    for (const entry of entries) {
        if (entry.name === 'node_modules' || entry.name === 'results') continue;
        const path = join(dir, entry.name);
        if (entry.isDirectory()) walk(path, out);
        else if (entry.name.endsWith('.ts') || entry.name.endsWith('.mts')) out.push(path);
    }
}
