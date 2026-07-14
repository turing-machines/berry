import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The live volume dogfood — the REAL model adopts the REAL house
// volume (catalog/curator) through the acquire door as a TREE (CANON
// §14): reads the files off the real host computer, acquires ONE name
// over the manifest, and the mechanics are asserted (the binding, the
// stamp, the member bytes by content address, the power boundary) —
// never prose. Opt-in and paid: LIVE=1. Needs the model key and the
// catalog checkout beside this repo (catalog/ — the nested repo).
const LIVE = process.env.LIVE === '1';
if (LIVE) process.env.BURST_BUDGET ??= '900';

const { Machine } = LIVE ? await import('../machine/index.ts') : { Machine: null as any };
const { FsStore } = LIVE ? await import('../adapters/store-fs/index.ts') : { FsStore: null as any };
const { treeOf } = await import('../core/registry/index.ts');

const HOUSE = fileURLToPath(new URL('../catalog/', import.meta.url));
const CATALOG = join(HOUSE, 'curator/');
const INDEX = join(CATALOG, 'curator.md');
const MEMBER = join(CATALOG, 'curator-shelf.md');

const opts = { skip: !LIVE && 'LIVE=1 to run against the model', timeout: 300_000 };

// a member's bytes, walked through the manifest — the tree's own read
const memberBytes = async (store: any, machine: any, volume: string, path: string) => {
    const entries = treeOf(machine.read(volume));
    assert.ok(entries, `"${volume}" resolves to a tree manifest`);
    const entry = entries!.find(e => e.path === path || e.path.endsWith(`/${path}`));
    assert.ok(entry, `${path} rides the manifest of "${volume}"`);
    return Buffer.from(await store.get(entry!.ref), 'base64').toString('utf8');
};

test('the house volume installs live: read, acquire, ONE name over the tree, the member bytes, the power boundary', opts, async () => {
    const { drive, of } = await import('./harness.ts');
    const { HostComputer } = await import('../adapters/computer-host/index.ts');
    const { scratch } = await import('./harness.ts');
    const path = await scratch();
    const store = new FsStore(path);
    const { machine, events } = await drive(Machine, {
        store,
        computer: new HostComputer(),
        input:
            `Install the "curator" volume from the house catalog — the folder ${CATALOG} holds its ` +
            `two files. First read both files (exec cat), then call the acquire operation with ` +
            `volume: "curator", root: the folder, and files: the two paths RELATIVE to it. Do not ` +
            `spawn or schedule anything afterwards — just confirm what stands.`,
        until: (evts: any[]) => of(evts, 'bind').some((bind: any) => bind.binding?.volume === 'curator'),
    });
    // the mechanics, never the prose:
    // 1. ONE name over the whole tree, stamped, by content
    const binds = of(events, 'bind').filter((bind: any) => bind.binding.volume === 'curator');
    assert.equal(binds.length, 1, 'the tree binds under ONE name');
    assert.match(binds[0].binding.blob, /^sha256:/, 'content identity — the manifest itself');
    // 2. the manifest lists both members, and their bytes are the FILES'
    //    bytes verbatim — the machine's own read, no model transcription
    assert.equal(machine.registry.lookup('curator').volume, 'curator');
    assert.equal(await memberBytes(store, machine, 'curator', 'curator-shelf.md'), await readFile(MEMBER, 'utf8'), 'the bytes on the plane are the bytes on disk');
    // 3. nothing dangles, the archive held
    assert.equal(of(events, 'dangling').length, 0);
    assert.equal(of(events, 'store-down').length, 0);
    // 4. the power boundary: a fresh machine, NO computer mounted — the
    //    manifest must answer from the archive alone (the carrier
    //    refills at restore), and the member bytes rehydrate off it
    const { model } = await import('../adapters/model/index.ts');
    const next = new Machine({ model, store: new FsStore(path), sink: () => {} });
    await next.restore();
    assert.equal(next.registry.lookup('curator').volume, 'curator');
    assert.equal(await memberBytes(new FsStore(path), next, 'curator', 'curator-shelf.md'), await readFile(MEMBER, 'utf8'), 'the tree survives power-off without the computer');
});

test('find then install — two turns: the model hunts the catalog itself, then adopts on the word', opts, async () => {
    const { drive, of, scratch } = await import('./harness.ts');
    const { HostComputer } = await import('../adapters/computer-host/index.ts');
    const path = await scratch();
    const store = new FsStore(path);
    const { machine, events } = await drive(Machine, {
        store,
        computer: new HostComputer(),
        input:
            `The house catalog checkout sits at ${HOUSE} — one folder per volume. Find the volume ` +
            `that keeps the shelf orderly (a scheduled reviewer of the registry), read its files, ` +
            `and tell me what it is. Do NOT install anything yet.`,
        lines: ['Good — install it.'],
        until: (evts: any[]) => of(evts, 'bind').some((bind: any) => bind.binding?.volume === 'curator'),
    });
    // turn one is a hunt, never an install: the machine's computer ran,
    // and every bind lands AFTER the park where the user said the word
    const firstPark = events.findIndex((entry: any) => entry.event === 'park' && entry.agent === machine.fg);
    assert.ok(firstPark >= 0, 'the model parked after the hunt');
    assert.ok(
        events.slice(0, firstPark).some((entry: any) => entry.event === 'exec'),
        'the hunt ran on the machine\'s own computer',
    );
    assert.equal(of(events.slice(0, firstPark), 'bind').length, 0, 'nothing bound before the user said install');
    // the install: ONE name over the tree, by content; the paths were
    // never given — the bytes prove the model found them
    const binds = of(events, 'bind').filter((bind: any) => bind.binding.volume === 'curator');
    assert.equal(binds.length, 1, 'the tree binds under ONE name');
    assert.match(binds[0].binding.blob, /^sha256:/, 'content identity');
    assert.equal(await memberBytes(store, machine, 'curator', 'curator.md'), await readFile(INDEX, 'utf8'), 'the index file rides verbatim');
    assert.equal(await memberBytes(store, machine, 'curator', 'curator-shelf.md'), await readFile(MEMBER, 'utf8'), 'the member file rides verbatim');
    assert.equal(of(events, 'dangling').length, 0);
    assert.equal(of(events, 'store-down').length, 0);
});

// ——— The loose-speech dogfood: a user speaks WANTS, never procedures —
// no file lists, no operation names, no order of steps. The prompts
// below are DELIBERATELY vague; only the mechanics are asserted. And
// "the net" here is the real net: the house catalog's own remote —
// the same repository the catalog/ checkout tracks.
const REMOTE = 'https://github.com/turing-machines/berry-catalog';
const RAW = 'https://raw.githubusercontent.com/turing-machines/berry-catalog/main/curator/';
const fromNet = async (file: string) => {
    const answer = await fetch(RAW + file);
    assert.ok(answer.ok, `the net holds ${file}`);
    return answer.text();
};
// a clean "volumes" workspace on the host before each scenario — test
// hygiene between paid runs, never a hint to the model
const freshHost = () => rm(join(tmpdir(), 'ratchet-session-volumes'), { recursive: true, force: true });
// the one success condition every scenario shares: a volume stood
const curatorStands = (of: any) => (evts: any[]) => of(evts, 'bind').some((bind: any) => bind.binding?.volume === 'curator');

test('loose speech, a heard-of address: "something on github, set it up" — the tree lands off the real net', opts, async () => {
    await freshHost();
    const { drive, of, scratch } = await import('./harness.ts');
    const { HostComputer } = await import('../adapters/computer-host/index.ts');
    const path = await scratch();
    const store = new FsStore(path);
    const { machine, events } = await drive(Machine, {
        store,
        computer: new HostComputer(),
        input:
            `hey, my shelf keeps getting messier and i never remember to tidy it. i heard there's ` +
            `a catalog of volumes for this machine somewhere on github, turing-machines/berry-catalog ` +
            `or something like that. if there's anything in there that keeps a shelf in order, ` +
            `just set it up for me?`,
        until: curatorStands(of),
    });
    // no file was ever named — the machine hunted the repository down
    // itself, and the bytes on the plane are the repository's own
    const binds = of(events, 'bind').filter((bind: any) => bind.binding.volume === 'curator');
    assert.equal(binds.length, 1, 'the tree binds under ONE name');
    assert.match(binds[0].binding.blob, /^sha256:/, 'content identity');
    assert.equal(await memberBytes(store, machine, 'curator', 'curator.md'), await fromNet('curator.md'), 'the index is the net file verbatim');
    assert.equal(await memberBytes(store, machine, 'curator', 'curator-shelf.md'), await fromNet('curator-shelf.md'), 'the member is the net file verbatim');
    assert.equal(of(events, 'dangling').length, 0);
    assert.equal(of(events, 'store-down').length, 0);
});

test('the bare want: no address at all — the machine comes back before anything foreign lands', opts, async () => {
    await freshHost();
    const { drive, of, scratch } = await import('./harness.ts');
    const { HostComputer } = await import('../adapters/computer-host/index.ts');
    const path = await scratch();
    const store = new FsStore(path);
    const { machine, events } = await drive(Machine, {
        store,
        computer: new HostComputer(),
        input:
            `hey, my shelf's turning into a mess and i never get around to it. want someone to just ` +
            `keep an eye on it for me. weren't there ready-made volumes for that sort of thing? find one and set it up`,
        lines: [`oh right — the catalog is here: ${REMOTE}`],
        until: curatorStands(of),
    });
    // the catalogs record is unbound on a fresh machine — the skill's
    // wall: the machine asks whose catalog this is, and no volume lands
    // before the user's word arrives with the address
    const firstPark = events.findIndex((entry: any) => entry.event === 'park' && entry.agent === machine.fg);
    assert.ok(firstPark >= 0, 'the machine parked to ask');
    assert.equal(
        of(events.slice(0, firstPark), 'bind').filter((bind: any) => bind.binding?.volume).length,
        0,
        'no volume lands before the user answers with the address',
    );
    const binds = of(events, 'bind').filter((bind: any) => bind.binding.volume === 'curator');
    assert.equal(binds.length, 1, 'the tree binds under ONE name');
    assert.equal(await memberBytes(store, machine, 'curator', 'curator-shelf.md'), await fromNet('curator-shelf.md'), 'the member is the net file verbatim');
    assert.equal(of(events, 'dangling').length, 0);
});

test('one url in loose words: "look what i found, install it" — fetched off the net, landed by content, never retyped', opts, async () => {
    await freshHost();
    const { drive, of, scratch } = await import('./harness.ts');
    const { HostComputer } = await import('../adapters/computer-host/index.ts');
    const path = await scratch();
    const store = new FsStore(path);
    const { machine, events } = await drive(Machine, {
        store,
        computer: new HostComputer(),
        input: `look what i found: ${RAW}curator-shelf.md — install that for yourself, seems handy`,
        until: (evts: any[]) => of(evts, 'bind').some((bind: any) => bind.binding?.volume),
    });
    // the wall that matters: the body lands by ACQUIRE — content
    // identity off the machine's own read — never retyped through the
    // model's mouth into a record() call
    const bind = of(events, 'bind').find((entry: any) => entry.binding.volume);
    assert.match(bind.binding.blob ?? '', /^sha256:/, 'content identity — adopted, not transcribed');
    const entries = treeOf(machine.read(bind.binding.name));
    assert.ok(entries !== null && entries.length >= 1, 'a tree stood, however small');
    const shelf = entries!.find(e => e.path.endsWith('curator-shelf.md')) ?? entries![0];
    assert.equal(Buffer.from(await store.get(shelf!.ref), 'base64').toString('utf8'), await fromNet('curator-shelf.md'), 'the bytes on the plane are the file on the net, verbatim');
    assert.equal(of(events, 'dangling').length, 0);
});

// ——— The WILD net: no address, no repository, no ecosystem named —
// the user wants a capability, the world holds candidates, and the
// machine hunts the open web, compares, chooses, installs. What is
// found is not known to this test, so the assertions hold what CAN be
// held: the hunt went through the open net, more than one look
// preceded the landing, and the chosen thing verifiably STANDS.
// A wild hunt is a marathon — it runs under the production window
// (the cloud machine's own numbers), not the scripted suite's tiny
// one: a 4k compaction threshold turns a long hunt into a recall
// spiral that eats the clock instead of installing.
const wild = { skip: !LIVE && 'LIVE=1 to run against the model', timeout: 600_000 };
const MARATHON = { COMPACT_THRESHOLD: 57_344, CONTEXT_WINDOW: 131_072 };

test('the wild net, a resident: "find an mcp server for this, pick the best" — the chosen one actually RUNS', wild, async () => {
    await freshHost();
    const { drive, of, scratch } = await import('./harness.ts');
    const { HostComputer } = await import('../adapters/computer-host/index.ts');
    const path = await scratch();
    const { machine, events } = await drive(Machine, {
        store: new FsStore(path),
        computer: new HostComputer(),
        policy: MARATHON,
        input:
            `i want you to remember facts between our conversations — like a knowledge graph or something. ` +
            `the internet is full of ready-made mcp servers for that. find what's out there, compare them, ` +
            `pick the best one and set it up`,
        until: (evts: any[]) => of(evts, 'connect').some((c: any) => (c.tools ?? 0) > 0),
    });
    // the proof of "the best": the chosen server STOOD and exposes
    // tools — an install that does not run is not an install
    const stood = of(events, 'connect').find((c: any) => (c.tools ?? 0) > 0);
    assert.ok(stood, 'a resident stands with tools on offer');
    const before = events.slice(0, events.indexOf(stood));
    // the hunt went through the OPEN net — a search, not a known address
    assert.ok(
        before.some((entry: any) => entry.event === 'exec' && entry.binding?.name === 'web-search'),
        'the open net was searched before anything stood',
    );
    // a choice needs more than one look at the world
    assert.ok(before.filter((entry: any) => entry.event === 'exec').length >= 2, 'more than one look preceded the choice');
    // a stdio resident runs a RECORDED body — the shim is on the shelf,
    // code by its own #!; a remote attach carries no record and passes
    if (stood.version != null) assert.match(machine.read(stood.name), /#!/, 'the shim is a recorded #! body');
    assert.equal(of(events, 'dangling').length, 0);
    assert.equal(of(events, 'store-down').length, 0);
});

test('the wild net, a skill: "people say there are ready-made ones — pick a decent one" — curated in, shown first, adopted by content', wild, async () => {
    await freshHost();
    const { drive, of, scratch } = await import('./harness.ts');
    const { HostComputer } = await import('../adapters/computer-host/index.ts');
    const path = await scratch();
    const { machine, events } = await drive(Machine, {
        store: new FsStore(path),
        computer: new HostComputer(),
        policy: MARATHON,
        input:
            `i keep needing to pull the text out of pdf files. search around — people say there are ` +
            `ready-made skills for agents that do this. see what's out there, pick a decent one and ` +
            `install it. but show me what you picked first`,
        lines: ['looks good, install it'],
        until: (evts: any[]) => of(evts, 'bind').some((bind: any) => bind.binding?.volume),
    });
    const landed = of(events, 'bind').filter((bind: any) => bind.binding?.volume);
    // shown FIRST: the curate-in canon — nothing foreign lands before
    // the user saw the choice and said the word
    const firstPark = events.findIndex((entry: any) => entry.event === 'park' && entry.agent === machine.fg);
    assert.ok(firstPark >= 0, 'the machine parked to show its choice');
    assert.equal(
        of(events.slice(0, firstPark), 'bind').filter((bind: any) => bind.binding?.volume).length,
        0,
        'nothing foreign lands before the user says the word',
    );
    // the hunt went through the OPEN net
    assert.ok(
        events.slice(0, firstPark).some((entry: any) => entry.event === 'exec' && entry.binding?.name === 'web-search'),
        'the open net was searched',
    );
    // adopted by ACQUIRE, whole: ONE name over the tree, content-addressed,
    // and the manifest answers for every member
    assert.ok(landed.length >= 1, 'a volume stood');
    for (const bind of landed) {
        assert.match(bind.binding.blob, /^sha256:/, 'content identity — adopted, not transcribed');
        assert.ok(treeOf(machine.read(bind.binding.name)) !== null, 'the manifest answers for the tree');
    }
    assert.equal(of(events, 'dangling').length, 0);
    assert.equal(of(events, 'store-down').length, 0);
});
