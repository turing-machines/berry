import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fold, due, period } from '../core/schedule/index.ts';

process.env.MODEL = 'stub';
process.env.EMBED_URL = 'stub';
const { openScheduler, openSession } = await import('../actors/index.ts');
const { model } = await import('../adapters/model/index.ts');
const { openEmbedder } = await import('../adapters/embed-http/index.ts');
const embedder = await openEmbedder();

const MIN = 60_000;

test('due-ness is a pure function of (entries, now) on the minute grid', () => {
    assert.equal(period('30m'), 30 * MIN);
    assert.equal(period('nope'), null);
    const standing = fold([
        { kind: 'intent', id: 'a', text: 'every ten', every: '10m', born: 0 },
        { kind: 'intent', id: 'b', text: 'once', at: 5 * MIN, born: 0 },
        { kind: 'intent', id: 'c', text: 'gone', every: '10m', born: 0 },
        { kind: 'retired', id: 'c' },
    ]);
    assert.equal(standing.size, 2);
    assert.deepEqual(due(standing, 4 * MIN).map(i => i.id), []); // nothing ripe yet
    assert.deepEqual(due(standing, 10 * MIN).map(i => i.id).sort(), ['a', 'b']);
    // fired state moves the grid: a fires again a period later; b never again
    standing.get('a').fired = 10 * MIN;
    standing.get('b').fired = 10 * MIN;
    assert.deepEqual(due(standing, 19 * MIN).map(i => i.id), []);
    assert.deepEqual(due(standing, 20 * MIN).map(i => i.id), ['a']);
});

test('the scheduler: intents persist as a log, fire into the session, retire honestly', async () => {
    const file = join(await mkdtemp(join(tmpdir(), 'ratchet-sched-')), 'intents.jsonl');
    const session = openSession({ model, embedder, policy: { BURSTS: 8 } });
    const spoken: any[] = [];
    session.stream((f: any) => f.type === 'token' && spoken.push(f.token));
    const scheduler = await openScheduler({ session, file }).open();
    const id = await scheduler.add({ text: 'stub:pad 3', every: '10m' });
    assert.equal(scheduler.list().length, 1);
    await scheduler.tick(Date.now() + 11 * MIN); // time is the test's, not the wall's
    await new Promise(r => setTimeout(r, 300));
    assert.ok(spoken.join('').includes('pad0'), 'the intent fired into the machine');
    assert.match(await readFile(file, 'utf8'), /"kind":"fired"/);
    assert.equal(await scheduler.retire(id), true);
    assert.equal(scheduler.list().length, 0);
    // resurrection: a fresh scheduler folds the same truth
    const again = await openScheduler({ session, file }).open();
    assert.equal(again.list().length, 0);
    again.close();
    scheduler.close();
    await session.close();
});

test('a one-shot retires itself on firing — a dead intent never holds quota', async () => {
    const file = join(await mkdtemp(join(tmpdir(), 'ratchet-sched-')), 'intents.jsonl');
    const fired = [];
    const scheduler = await openScheduler({ file, quota: 1, fire: (intent: any) => fired.push(intent) }).open();
    const id = await scheduler.add({ text: 'once', at: new Date(Date.now() + MIN).toISOString(), by: 1 });
    assert.ok(id !== null);
    assert.equal(await scheduler.add({ text: 'next', every: '1h', by: 1 }), null); // the slot is held while it stands
    await scheduler.tick(Date.now() + 2 * MIN);
    assert.equal(fired.length, 1);
    assert.equal(scheduler.list().length, 0); // burned out on firing
    assert.notEqual(await scheduler.add({ text: 'next', every: '1h', by: 1 }), null); // the slot is free again
    // resurrection folds the same truth: the burn-out rode the journal
    const again = await openScheduler({ file, fire: () => {} }).open();
    assert.equal(again.list().filter(intent => intent.id === id).length, 0);
    again.close();
    scheduler.close();
});

test('a declined fire coalesces: the intent stays due and unrecorded until the wake lands', async () => {
    const file = join(await mkdtemp(join(tmpdir(), 'ratchet-sched-')), 'intents.jsonl');
    let accept = false;
    const fired = [];
    const scheduler = await openScheduler({
        file,
        fire: (intent: any) => (accept ? void fired.push(intent) : false),
    }).open();
    await scheduler.add({ text: 'tick', every: '30m', by: 1 });
    await scheduler.tick(Date.now() + 31 * MIN);
    await scheduler.tick(Date.now() + 62 * MIN);
    assert.equal(fired.length, 0);
    assert.doesNotMatch(await readFile(file, 'utf8'), /"kind":"fired"/); // a held wake never fired
    accept = true;
    await scheduler.tick(Date.now() + 63 * MIN); // the very next tick delivers — no period is lost
    assert.equal(fired.length, 1);
    assert.match(await readFile(file, 'utf8'), /"kind":"fired"/);
    scheduler.close();
});

test('the addressed intent: agent: N stores the addressee, the seal is a deferred post, the addressee may retire', async () => {
    const file = join(await mkdtemp(join(tmpdir(), 'ratchet-sched-')), 'intents.jsonl');
    const scheduler = await openScheduler({ file, fire: () => true }).open();
    const ops: any[] = [];
    const session = openSession({
        model,
        embedder,
        scheduler,
        policy: { BURSTS: 24 },
        on: (event: any, d: any) => {
            if (event === 'op' && d.name === 'percept') ops.push(d);
        },
    });
    try {
        // a sibling that HOLDS (a subscription) — a bare tool-shape child
        // would answer and reap before the clock ever found it
        session.send('stub:record {"name":"helper","body":"You are a quiet helper."}');
        await new Promise(r => setTimeout(r, 300));
        session.send('stub:spawn {"name":"helper","input":"stub:subscribe {\\"query\\":\\"news work\\"}","focus":false}');
        await new Promise(r => setTimeout(r, 400));
        // the door stores the addressee — the clock's own routing, no relay
        session.send('stub:schedule {"text":"news cycle","every":"1h","agent":2}');
        await new Promise(r => setTimeout(r, 300));
        const standing = scheduler.list().find((intent: any) => intent.to === 2);
        assert.ok(standing, 'the intent carries its addressee');
        assert.equal(standing.by, 1);
        // a typo'd addressee refuses at the door — a wake nobody hears never stands
        session.send('stub:schedule {"text":"void","every":"1h","agent":77}');
        await new Promise(r => setTimeout(r, 300));
        assert.equal(scheduler.list().some((intent: any) => intent.to === 77), false);
        // THE SEAL (the fire wiring's contract, cmd/stand.ts): a sibling's
        // line is a deferred POST from its author — trust peer; your own
        // intent stays via 'intent' — trust self. 'intent' never launders
        // peer words into self.
        session.deliverIntent(2, { id: standing.id, fired: '2026-07-11T10:00Z', by: 1 }, 'go fetch');
        session.deliverIntent(1, { id: 'self-1', fired: '2026-07-11T10:00Z', by: 1 }, 'wake');
        await new Promise(r => setTimeout(r, 500));
        const cross = ops.find((op: any) => op.agent === 2 && op.input?.id === standing.id);
        assert.ok(cross, 'the addressed wake landed on the sibling — parked is not deaf');
        assert.equal(cross.input.via, 'post');
        assert.equal(cross.input.from, 'agent:1');
        assert.equal(cross.trust, 'peer');
        const own = ops.find((op: any) => op.agent === 1 && op.input?.id === 'self-1');
        assert.ok(own, 'the self wake landed home');
        assert.equal(own.input.via, 'intent');
        assert.equal(own.trust, 'self');
        // the addressee silences its own alarm (attention belongs to the hearer)
        const aimed = await scheduler.add({ text: 'ping', every: '1h', by: 99, to: 1 });
        session.send(`stub:schedule {"retire":"${aimed}"}`);
        await new Promise(r => setTimeout(r, 300));
        assert.equal(scheduler.list().some((intent: any) => intent.id === aimed), false, 'the addressee retired the alarm aimed at it');
    } finally {
        scheduler.close();
        await session.close();
    }
});

test('the cron job: spawn: journals the born child, never overlaps a living run, and the fold restores the check', async () => {
    const file = join(await mkdtemp(join(tmpdir(), 'ratchet-sched-')), 'intents.jsonl');
    // the composition's fire shape (cmd/stand.ts): a spawn intent births a
    // background child and answers with its number; a living previous run
    // declines the fire — runs never overlap
    let alive = false;
    let next = 41;
    const scheduler = await openScheduler({
        file,
        fire: (intent: any) => {
            if (intent.spawn === undefined) return true;
            if (intent.child !== undefined && alive) return false;
            return ++next;
        },
    }).open();
    const id = await scheduler.add({ text: 'run the cycle', every: '1h', by: 1, spawn: 'news-job' });
    await scheduler.tick(Date.now() + 61 * MIN);
    assert.match(await readFile(file, 'utf8'), /"kind":"fired".*"agent":42/);
    alive = true; // the run lives on — the next period must decline, not stack
    await scheduler.tick(Date.now() + 122 * MIN);
    assert.equal((await readFile(file, 'utf8')).match(/"kind":"fired"/g)!.length, 1, 'no overlapping run was born');
    alive = false; // the run ended — the held fire lands at the very next tick
    await scheduler.tick(Date.now() + 123 * MIN);
    assert.equal((await readFile(file, 'utf8')).match(/"kind":"fired"/g)!.length, 2);
    // the fold restores the child — the no-overlap check survives power-off
    const records = (await readFile(file, 'utf8')).trim().split('\n').map((line: string) => JSON.parse(line));
    assert.equal(fold(records).get(id).child, 43);
    scheduler.close();
});

test("a cron fire births a background child under the type; its answer lands in the author's mailbox and it reaps itself", async () => {
    const file = join(await mkdtemp(join(tmpdir(), 'ratchet-sched-')), 'intents.jsonl');
    let session: any; // the fire closes over it, exactly as cmd/stand.ts does
    const scheduler = await openScheduler({
        file,
        fire: (intent: any) => {
            if (intent.spawn === undefined) return true;
            if (intent.child !== undefined && session.agents().some((a: any) => a.agent === intent.child)) return false;
            return session.spawn(intent.spawn, intent.text, { by: intent.by ?? 0, background: true });
        },
    }).open();
    const ops: any[] = [];
    session = openSession({
        model,
        embedder,
        scheduler,
        policy: { BURSTS: 24 },
        on: (event: any, d: any) => {
            if ((event === 'op' && d.name === 'percept') || event === 'spawn' || event === 'exit') ops.push({ event, ...d });
        },
    });
    try {
        session.send('stub:record {"name":"job","body":"You run one news cycle and report."}');
        await new Promise(r => setTimeout(r, 300));
        session.send('stub:schedule {"text":"stub:pad 2","every":"1h","spawn":"job"}');
        await new Promise(r => setTimeout(r, 300));
        assert.equal(scheduler.list().find((intent: any) => intent.spawn === 'job')?.by, 1);
        await scheduler.tick(Date.now() + 61 * MIN);
        await new Promise(r => setTimeout(r, 600));
        // born under the type, by the intent's author, background
        const birth = ops.find((op: any) => op.event === 'spawn' && op.system === 'job');
        assert.ok(birth, 'the fire birthed a child under the recorded type');
        assert.equal(birth.by, 1, "the SPAWN record carries the intent's author");
        // SIGCHLD: the run's answer arrived as an ordinary post from the child
        const answer = ops.find((op: any) => op.event === 'op' && op.agent === 1 && op.input?.from === `agent:${birth.agent}`);
        assert.ok(answer, "the child's answer landed in the author's mailbox");
        assert.match(String(answer.content), /pad0/);
        // the tool shape: holding nothing, the child left the table by itself
        assert.ok(ops.some((op: any) => op.event === 'exit' && op.agent === birth.agent), 'the run reaped itself');
        assert.equal(session.agents().some((a: any) => a.agent === birth.agent), false);
    } finally {
        scheduler.close();
        await session.close();
    }
});

test('the schedule door: the model asks the clock, the wall holds, the wake is mail to the author', async () => {
    const file = join(await mkdtemp(join(tmpdir(), 'ratchet-sched-')), 'intents.jsonl');
    let fired: any[] = [];
    const scheduler = await openScheduler({
        file,
        quota: 2,
        fire: (intent: any) => fired.push(intent),
    }).open();
    const session = openSession({
        model,
        embedder,
        scheduler,
        policy: { BURSTS: 24 },
    });
    try {
        // the model schedules itself a standing intent through the tool-set door
        session.send('stub:schedule {"text":"check the queue","every":"1h"}');
        await new Promise(r => setTimeout(r, 300));
        const standing = scheduler.list();
        assert.equal(standing.length, 1);
        assert.equal(standing[0]!.by, 1); // authored by the asking agent
        // the wall: quota 2 — the third is refused IN CODE, and the refusal is said
        session.send('stub:schedule {"text":"second","every":"2h"}');
        await new Promise(r => setTimeout(r, 300));
        session.send('stub:schedule {"text":"third","every":"3h"}');
        await new Promise(r => setTimeout(r, 300));
        assert.equal(scheduler.list().length, 2);
        // the floor: denser than 30m is refused
        assert.equal(await scheduler.add({ text: 'x', every: '5m', by: 1 }), null);
        // the fire routes to the author
        await scheduler.tick(Date.now() + 61 * 60_000);
        assert.ok(fired.some(intent => intent.by === 1 && intent.text === 'check the queue'));
        // the retire half of the door: the author frees its own slot
        const own = scheduler.list().find(intent => intent.by === 1);
        session.send(`stub:schedule {"retire":"${own!.id}"}`);
        await new Promise(r => setTimeout(r, 300));
        assert.equal(scheduler.list().some(intent => intent.id === own!.id), false);
        // a sibling's intent is not the model's to silence
        const foreign = await scheduler.add({ text: 'not yours', every: '1h', by: 99 });
        session.send(`stub:schedule {"retire":"${foreign}"}`);
        await new Promise(r => setTimeout(r, 300));
        assert.equal(scheduler.list().some(intent => intent.id === foreign), true);
    } finally {
        scheduler.close();
        await session.close();
    }
});
