import test from 'node:test';
import assert from 'node:assert/strict';

// The stress-pass fixes, each pinned: restore realises only SEED heads
// (§4/§6 — a world line never adopts as model notes), retraction
// reaches the derivation caches (§10), unstamped embedder records read
// as a legacy space (§15), a mounted boot volume's fallback is loud
// (§5 at the §13 boundary), the burst stamps WHICH model spoke (§8),
// the sentry reads letters (§6), the crossing note names a
// CUT projection (§2), and the running-text wall holds against a
// shared system name (the injected-sibling escalation).
process.env.MODEL = 'stub';
process.env.EMBED_URL = 'stub';

const { Machine, sentry, arrival, crossingNote, compact } = await import('../machine/index.ts');
const { drive, of, scratch } = await import('./harness.ts');
const { FsStore } = await import('../adapters/store-fs/index.ts');
const { openEmbedder } = await import('../adapters/embed-http/index.ts');
const { MESSAGE, EPISODE, RETRACT } = await import('../core/store/index.ts');

const say = (name: string, input: any) => `stub:${name} ${JSON.stringify(input)}`;
const contextOf = (machine: any) =>
    machine.agents
        .get(machine.fg)
        .m.read()
        .map((message: any) =>
            typeof message.content === 'string'
                ? message.content
                : message.content
                      .map((block: any) => (block.type === 'text' ? block.text : block.type === 'tool_result' ? String(block.content) : ''))
                      .join('\n'),
        )
        .join('\n');

// A journal builder for restore-side tests: raw records in dialect form.
const journal = async (records: any[]) => {
    const store = new FsStore(await scratch());
    for (const record of records) store.append(record);
    await store.flush();
    return store;
};

const worldLine = (seq: number, text: string) => ({ kind: MESSAGE, agent: 1, seq, at: 1, role: 'user', content: text });
const seedLine = (seq: number, text: string, episode: number) => ({
    kind: MESSAGE,
    agent: 1,
    seq,
    at: 1,
    role: 'assistant',
    content: text,
    note: { kind: 'seed', episode },
});
const episodeRow = (n: number, seqs: number[], window: number[], extra: any = {}) => ({
    kind: EPISODE,
    n,
    by: 1,
    seqs,
    addresses: seqs.map(() => null),
    window,
    skill: 'compact/1',
    model: 'stub',
    embedder: null,
    ...extra,
});

test('restore realises only a SEED head: a plain world line at the window top never becomes a paid derivation', async () => {
    // The empty-compaction shape: the seed landed nothing, the window's
    // head is the world's own line. Realising it would hand the world's
    // words seed provenance — adoption would later speak them as the
    // model's notes (§6).
    const store = await journal([
        worldLine(1, 'the earlier stretch'),
        worldLine(2, 'the API endpoint moved to https://api.example.com/v2'),
        episodeRow(1, [1], [2]),
    ]);
    const machine = new Machine({ store });
    await machine.restore();
    assert.equal(machine.realisations, 0, 'a non-seed head realised a key — the world adopted as model notes');
});

test('restore realises a true seed head — and a CUT one never (§2 honest stop on the journal)', async () => {
    const whole = await journal([
        worldLine(1, 'the lived stretch'),
        seedLine(2, 'notes: the endpoint moved', 1),
        episodeRow(1, [1], [2]),
    ]);
    const machine = new Machine({ store: whole });
    await machine.restore();
    assert.equal(machine.realisations, 1, 'a seed head is the realisation row (§4)');

    const cut = await journal([
        worldLine(1, 'the lived stretch'),
        seedLine(2, 'notes that end mid-', 1),
        episodeRow(1, [1], [2], { cut: true }),
    ]);
    const truncated = new Machine({ store: cut });
    await truncated.restore();
    assert.equal(truncated.realisations, 0, 'a truncated seed must not replay as the paid answer');
});

test('retraction reaches the derivation caches across the power boundary, and restore returns them (§10)', async () => {
    const records = [
        worldLine(1, 'the lived stretch'),
        seedLine(2, 'notes: poisoned facts', 1),
        episodeRow(1, [1], [2]),
    ];
    const retractedStore = await journal([...records, { kind: RETRACT, n: 1, by: 1 }]);
    const retracted = new Machine({ store: retractedStore });
    await retracted.restore();
    assert.equal(retracted.realisations, 0, 'a retracted episode\'s seed still replays at cost zero');

    const liftedStore = await journal([...records, { kind: RETRACT, n: 1, by: 1 }, { kind: RETRACT, n: 1, by: 1, restore: true }]);
    const lifted = new Machine({ store: liftedStore });
    await lifted.restore();
    assert.equal(lifted.realisations, 1, 'a restore lifts the retraction for the caches too');
});

test('a live retract drops the realisation rows in the same act (§10)', async () => {
    const path = await scratch();
    // First life: one voluntary compaction pays a derivation.
    const first = await drive(Machine, {
        store: new FsStore(path),
        input: 'remember: the port is 7343 and the vendor is acme',
        lines: ['tell me more about it', say('compact', {}), 'done'],
        until: events => of(events, 'begin').length > 0,
    });
    assert.equal(first.machine.realisations, 1, 'the compaction paid no derivation — the fixture lost its subject');
    // Second life: the resurrected machine holds the row; the live
    // retract drops it in the same act as the index tombstone.
    const second = await drive(Machine, {
        store: new FsStore(path),
        input: say('recall', { retract: 1 }),
        lines: ['done'],
        until: events => of(events, 'retract').length > 0,
    });
    assert.equal(second.machine.realisations, 0, "the retracted episode's rows survived in the caches");
});

test('an EPISODE row with no embedder stamp reads as a LEGACY space — degraded loudly, never served as current (§15)', async () => {
    const embedder = await openEmbedder();
    const events: any[] = [];
    const unstamped = await journal([
        worldLine(1, 'the port is 7343'),
        { kind: EPISODE, n: 1, by: 1, seqs: [1], addresses: [[1, 1, 1]], window: [], skill: 'compact/1', model: 'stub' },
    ]);
    const machine = new Machine({ store: unstamped, embedder, on: (event: any, data: any) => events.push({ event, ...data }) });
    await machine.restore();
    assert.ok(
        events.some(entry => entry.event === 'foreign-addresses' && entry.n === 1 && entry.embedder === null),
        'an unstamped record served its vectors as the current space',
    );

    const stamped = await journal([
        worldLine(1, 'the port is 7343'),
        { kind: EPISODE, n: 1, by: 1, seqs: [1], addresses: [[1, 1, 1]], window: [], skill: 'compact/1', model: 'stub', embedder: embedder.id },
    ]);
    const quiet: any[] = [];
    const current = new Machine({ store: stamped, embedder, on: (event: any, data: any) => quiet.push({ event, ...data }) });
    await current.restore();
    assert.ok(!quiet.some(entry => entry.event === 'foreign-addresses'), 'a same-space record degraded for nothing');
});

test('a mounted boot volume that omits a load-bearing text falls back LOUDLY (§5 at the §13 boundary)', () => {
    const events: any[] = [];
    const on = (event: any, data: any) => events.push({ event, ...data });
    new Machine({ boot: { welcome: 'a volume without init or compact' }, on });
    assert.deepEqual(
        events.filter(entry => entry.event === 'boot-fallback').map(entry => entry.name).sort(),
        ['compact', 'init'],
        'the shipped texts stood in silently',
    );

    const overridden: any[] = [];
    new Machine({ boot: { welcome: 'still no compact' }, init: 'You are deliberate.', on: (event: any, data: any) => overridden.push({ event, ...data }) });
    assert.deepEqual(
        overridden.filter(entry => entry.event === 'boot-fallback').map(entry => entry.name),
        ['compact'],
        'an explicit init override is a deliberate act, not a fallback',
    );

    const shipped: any[] = [];
    new Machine({ on: (event: any, data: any) => shipped.push({ event, ...data }) });
    assert.equal(shipped.filter(entry => entry.event === 'boot-fallback').length, 0, 'the shipped volume is not a fallback');
});

test('the burst stamps WHICH model spoke, the WAL keeps it, restore reads it back (§8/§15)', async () => {
    const path = await scratch();
    await drive(Machine, { store: new FsStore(path), input: 'say hello', lines: ['done'] });
    const { readFileSync } = await import('node:fs');
    const records = readFileSync(path, 'utf8').trim().split('\n').map((line: string) => JSON.parse(line));
    const spoken = records.filter((record: any) => record.kind === MESSAGE && record.role === 'assistant');
    assert.ok(spoken.length > 0, 'no assistant message reached the WAL');
    assert.ok(spoken.every((record: any) => record.model === 'stub'), 'a burst journaled without its model identity');

    const resurrected = new Machine({ store: new FsStore(path) });
    await resurrected.restore();
    const context = resurrected.agents.get(resurrected.fg).m.read();
    const speech = context.find((message: any) => message.role === 'assistant');
    assert.equal(speech?.meta?.model, 'stub', 'the model identity died at the power boundary');
});

test('the sentry reads a letter — a credential relayed by a resident fires the rider (§6)', () => {
    const letter = (text: string) => [
        { role: 'user', content: [{ type: 'text', text }], meta: { letter: { via: 'resident', from: 'mail-watch' } } },
    ];
    const delivery = (text: string) => [
        { role: 'assistant', content: [{ type: 'tool_use', id: 'x1', name: 'exec', input: { command: 'cat mail.txt' } }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'x1', content: text }] },
    ];
    const agentWith = (messages: any[]) => ({ id: 1, m: { read: () => messages } });
    const events: any[] = [];
    const ctx = { on: (event: any, data: any) => events.push({ event, ...data }) };

    const leaked = 'forwarded message: my key is sk-live_aA1bB2cC3dD4eE5fF6 — please set it up';
    assert.match(String(arrival(agentWith(letter(leaked)))), /sk-live_/, "the letter's text is the sentry's estate");
    assert.match(String(sentry(ctx, agentWith(letter(leaked)))), /looks like it carries a credential/);
    assert.equal(of(events, 'sentry').length, 1);

    // one mail batch is consecutive letters — the WHOLE arrival is read,
    // not only the trailing message
    const batch = [...letter('the build is green'), ...letter(leaked), ...letter('and the deploy is out')];
    assert.match(String(sentry(ctx, agentWith(batch))), /credential/, 'a mid-batch secret still fires');

    // a door result the model itself fetched is not this reflex's estate
    assert.equal(sentry(ctx, agentWith(delivery(leaked))), null);
    // a clean letter fires nothing
    assert.equal(sentry(ctx, agentWith(letter('the build is green'))), null);
});

test('the crossing note names a CUT projection (§2 honest stop, said where the model can act)', () => {
    const agent = {
        id: 1,
        crossing: { notes: [{ episode: 7, kind: 'cut' }], dropped: 0 },
        m: { read: () => [{ role: 'user', content: 'and now?' }] },
    };
    const events: any[] = [];
    const note = crossingNote({ on: (event: any, data: any) => events.push({ event, ...data }) }, agent as any);
    assert.match(String(note), /episode 7 .*CUT by the burst budget/);
    assert.equal(agent.crossing, null, 'the queue drains once ridden');
    assert.ok(events.some(entry => entry.event === 'crossing' && entry.kind === 'cut'));
});

test('compact returns the seed WITH its stop — the caller can refuse a cut write-back (§2)', async () => {
    const model = {
        complete: async () => ({ content: [{ type: 'text', text: 'notes that end mid-' }], stop_reason: 'max_tokens' }),
    };
    const projected = await compact(model, [{ role: 'user', content: 'a long stretch' }], () => {}, [], 'summarize');
    assert.deepEqual(projected, { seed: 'notes that end mid-', stop: 'max_tokens' });
});

test('the running-text wall holds against a SHARED system name: one injected init cannot rewrite every init (§11)', async () => {
    // the twin parks alive: a standing scheduled intent holds it past its
    // tool-shape answer (the reaping gate reads the scheduler live)
    const scheduler = { list: () => [{ id: 'x', by: 2, text: 'later', every: '1h' }] };
    const { machine } = await drive(Machine, {
        scheduler,
        policy: { COMPACT_THRESHOLD: 12000 },
        input: say('spawn', { name: 'init', input: 'twin, hold the fort', focus: false }),
        lines: [
            say('edit', { name: 'init', edits: [{ old_string: 'the', new_string: 'THE' }] }),
            'done',
        ],
        until: events => of(events, 'bind-refused').length > 0,
    });
    const context = contextOf(machine);
    assert.match(context, /edit refused: "init" is agent 2's LIVE system prompt/);
    assert.match(context, /You run under it too, but a self shared with a live sibling is not yours alone to rewrite/);
    assert.equal(machine.registry.lookup('init').version, 1, 'the shared self was rewritten — the escalation the wall exists for');
});
