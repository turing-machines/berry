import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The look back: a reopened window continues instead of starting blank
// — the session replays the foreground's spoken lines off the journal,
// and /stream plays them before the live subscription. The feed is a
// view over the trajectory, rebuilt the same way contexts are.
process.env.MODEL = 'stub';
process.env.EMBED_URL = 'stub';

const { openSession, serve } = await import('../actors/index.ts');
const { Metrics } = await import('../core/metrics/index.ts');
const { model } = await import('../adapters/model/index.ts');
const { openEmbedder } = await import('../adapters/embed-http/index.ts');
const { FsStore } = await import('../adapters/store-fs/index.ts');
const hardware = { model, embedder: await openEmbedder() };

test('backlog: the past survives power-off and replays for the next window; system rows stay home', async () => {
    const journal = join(mkdtempSync(join(tmpdir(), 'backlog-')), 'archive.jsonl');
    const first = openSession({ ...hardware, store: new FsStore(journal), policy: { BURSTS: 8 } });
    first.send('remember the ratchet');
    await new Promise(resolve => setTimeout(resolve, 300));
    await first.close(); // power-off

    const second = openSession({ ...hardware, store: new FsStore(journal), policy: { BURSTS: 8 } });
    const past = await second.backlog();
    await second.close();
    assert.ok(past.length >= 2, 'the world line and the machine answer both came back');
    assert.ok(past.some((entry: any) => entry.role === 'user' && entry.text.includes('remember the ratchet')));
    assert.ok(past.some((entry: any) => entry.role === 'assistant' && entry.text.includes('echo: remember the ratchet')));
    assert.ok(past.every((entry: any) => entry.role !== 'system'), 'speech only ever flows out');
});

test('backlog: the words before the tools survive — the pre-message replays as speech, ahead of its tools', async () => {
    // A burst that SPEAKS and then reaches for a tool — the everyday
    // shape ("I will fix the door now." + tool_use). The spoken words
    // land on the journal with the tool_use beside them, and the look
    // back must return them as speech, in the order the reader watched:
    // the pre-message first, its tool cards after, the closing line last.
    let call = 0;
    const scripted = {
        id: 'stub/premessage',
        budget: 4096,
        complete: async (_m: any, { onToken }: any): Promise<any> => {
            call += 1;
            if (call === 1) {
                onToken?.('I will fix the door now.');
                return {
                    content: [
                        { type: 'text', text: 'I will fix the door now.' },
                        { type: 'tool_use', id: 'ask-1', name: 'recall', input: { query: 'the door' } },
                    ],
                    stop_reason: 'tool_use',
                };
            }
            onToken?.('done.');
            return { content: [{ type: 'text', text: 'done.' }], stop_reason: 'end_turn' };
        },
    };
    const journal = join(mkdtempSync(join(tmpdir(), 'backlog-')), 'archive.jsonl');
    const session = openSession({ ...hardware, model: scripted, store: new FsStore(journal), policy: { BURSTS: 8 } });
    const frames: any[] = [];
    const off = session.stream((frame: any) => frames.push(frame));
    try {
        session.send('fix the door');
        for (let i = 0; i < 150 && !frames.some(f => f.type === 'event' && f.event === 'park'); i++) {
            await new Promise(resolve => setTimeout(resolve, 20));
        }
        const past = await session.backlog();
        const pre = past.findIndex((entry: any) => entry.role === 'assistant' && String(entry.text ?? '').includes('I will fix the door now.'));
        const op = past.findIndex((entry: any) => entry.role === 'op' && entry.name === 'recall');
        const closing = past.findIndex((entry: any) => entry.role === 'assistant' && String(entry.text ?? '').includes('done.'));
        assert.notEqual(pre, -1, 'the pre-message is on the journal and replays as speech, never swallowed');
        assert.notEqual(op, -1, 'the tool crossing replays as its card');
        assert.notEqual(closing, -1, 'the closing line replays');
        assert.ok(pre < op && op < closing, 'the order the reader watched: words, tools, words');
    } finally {
        off();
        await session.close();
    }
});

test('backlog: the compaction seed stays home — a chat view, not a context view (the TUI law)', async () => {
    const journal = [
        { kind: 'message', agent: 1, seq: 1, role: 'user', content: 'what is the weather?' },
        { kind: 'message', agent: 1, seq: 2, role: 'assistant', content: '19°C, overcast' },
        // the compaction's seed, rebased in as a leading assistant message —
        // working notes with the machine's provenance suffix
        {
            kind: 'message',
            agent: 1,
            seq: 3,
            role: 'assistant',
            content: 'working notes on the conversation\n…\n(episode 14 committed whole to memory)',
        },
        { kind: 'message', agent: 1, seq: 4, role: 'user', content: 'thanks' },
        // a pin-note echo: the model re-types the ephemeral memory rider
        // as its whole answer — context wearing the
        // assistant tag, exactly like the seed
        {
            kind: 'message',
            agent: 1,
            seq: 5,
            role: 'assistant',
            content: '[memory — the 3 nearest compacted line(s) of 165 episode(s), newest first:]\n— episode 143 (sim 0.51): notes',
        },
        { kind: 'message', agent: 1, seq: 6, role: 'user', content: 'and now?' },
    ];
    const store: any = {
        async *replay() {
            yield* journal;
        },
    };
    const session = openSession({ ...hardware, store, policy: {} });
    const past = await session.backlog();
    await session.close();
    assert.deepEqual(
        past,
        [
            { seq: 1, role: 'user', text: 'what is the weather?' },
            { seq: 2, role: 'assistant', text: '19°C, overcast' },
            { seq: 3, role: 'glass', event: 'compact', episode: 14 },
            { seq: 4, role: 'user', text: 'thanks' },
            { seq: 5, role: 'glass', event: 'echo' },
            { seq: 6, role: 'user', text: 'and now?' },
        ],
        'the seed words and the echoed note never reach the feed — glass marks stand where they fell, and the dialogue reads on',
    );
});

test('backlog: journaled tool_use/tool_result pairs come back RAW, in order', async () => {
    const journal = [
        { kind: 'message', agent: 1, seq: 1, role: 'user', content: 'search the models' },
        {
            kind: 'message',
            agent: 1,
            seq: 2,
            role: 'assistant',
            content: [
                { type: 'tool_use', id: 't1', name: 'call', input: { name: 'web-search' } },
                { type: 'tool_use', id: 't2', name: 'call', input: { command: 'slow-tool' } },
            ],
        },
        {
            kind: 'message',
            agent: 1,
            seq: 3,
            role: 'user',
            content: [
                { type: 'tool_result', tool_use_id: 't1', content: '--- call: web-search@v9, exit 0, 2177 ms ---\n1. result' },
            ],
        },
        {
            kind: 'message',
            agent: 1,
            seq: 4,
            role: 'user',
            content: [
                {
                    type: 'tool_result',
                    tool_use_id: 't2',
                    content: '[call killed: CALL_TIMEOUT (30000 ms) fired; partial output below]\n--- call: slow-tool, killed, 30001 ms ---',
                },
            ],
        },
        { kind: 'message', agent: 1, seq: 5, role: 'assistant', content: 'found five models' },
    ];
    const store: any = {
        async *replay() {
            yield* journal;
        },
    };
    const session = openSession({ ...hardware, store, policy: {} });
    const past = await session.backlog();
    await session.close();
    // Every pair comes back as { role:'op', name, input, content } — the tool's
    // name, the ask's input, the result verbatim. No per-door parsing (no
    // label/exit/ms extracted from the content), model or world: one raw shape.
    assert.deepEqual(past, [
        { seq: 1, role: 'user', text: 'search the models' },
        { seq: 3, role: 'op', name: 'call', input: { name: 'web-search' }, content: '--- call: web-search@v9, exit 0, 2177 ms ---\n1. result' },
        {
            seq: 4,
            role: 'op',
            name: 'call',
            input: { command: 'slow-tool' },
            content: '[call killed: CALL_TIMEOUT (30000 ms) fired; partial output below]\n--- call: slow-tool, killed, 30001 ms ---',
        },
        { seq: 5, role: 'assistant', text: 'found five models' },
    ]);
});

test('backlog: EVERY tool_use/tool_result pair comes back RAW — refusals included, no per-door parsing', async () => {
    const ask = (id: any, name: any, input: any) => ({ type: 'tool_use', id, name, input });
    const answered = (id: any, content: any) => ({ type: 'tool_result', tool_use_id: id, content });
    const journal = [
        { kind: 'message', agent: 1, seq: 1, role: 'user', content: 'set up the research desk' },
        {
            kind: 'message',
            agent: 1,
            seq: 2,
            role: 'assistant',
            content: [
                ask('t1', 'record', { name: 'web-search', body: '#!/usr/bin/env node\n…' }),
                ask('t2', 'lookup', { name: '/registry' }),
                ask('t3', 'lookup', { name: 'web-search' }),
                ask('t4', 'spawn', { name: 'researcher', input: 'dig into the models' }),
                ask('t5', 'recall', { query: 'the pricing table' }),
                ask('t6', 'post', { agent: 3, text: 'start with the incumbents' }),
                ask('t7', 'subscribe', { query: 'model pricing' }),
                ask('t8', 'publish', { text: 'the desk is open' }),
                ask('t9', 'retire', { name: 'scratch-notes' }),
                ask('t10', 'lookup', { name: 'never-recorded' }), // refused: draws nothing, like the live glass
            ],
        },
        {
            kind: 'message',
            agent: 1,
            seq: 3,
            role: 'user',
            content: [
                answered('t1', '[recorded web-search@v9 — code: call(name) executes it, lookup shows its source.]'),
                answered('t2', '[the registry holds 3 name(s):\n  web-search@v9 — code\n…]'),
                answered('t3', '--- web-search@v9 ---\n#!/usr/bin/env node\n…'),
                answered('t4', '[spawned agent 3 under "researcher" in the background — the world\'s focus stays here.]'),
                answered('t5', '--- recall: episode 2, similarity 0.81 ---\nthe pricing table\n--- end of episode 2 ---'),
                answered('t6', '[posted to agent 3 — it reads the line at its next boundary, on its own clock]'),
                answered('t7', '[subscribed — sibling publications matching "model pricing" will arrive as mail]'),
                answered('t8', '[published — reached 1 agent(s) as mail]'),
                answered('t9', '[retired scratch-notes — the name no longer resolves. Nothing is erased: versions v1..v4 still answer lookup by an explicit version pin.]'),
                answered('t10', '[nothing recorded under "never-recorded" — lookup("/registry") lists every recorded name]'),
            ],
        },
        { kind: 'message', agent: 1, seq: 4, role: 'assistant', content: 'the desk is ready' },
    ];
    const store: any = {
        async *replay() {
            yield* journal;
        },
    };
    const session = openSession({ ...hardware, store, policy: {} });
    const past = await session.backlog();
    await session.close();
    // the human line and the assistant line bookend the pairs, unchanged
    assert.deepEqual(past[0], { seq: 1, role: 'user', text: 'set up the research desk' });
    assert.deepEqual(past[past.length - 1], { seq: 4, role: 'assistant', text: 'the desk is ready' });
    const ops = past.filter((f: any) => f.role === 'op');
    // EVERY pair comes back — the refused lookup (t10) is a pair like any other,
    // never filtered out: one raw shape, no per-door curation.
    assert.deepEqual(
        ops.map((o: any) => o.name),
        ['record', 'lookup', 'lookup', 'spawn', 'recall', 'post', 'subscribe', 'publish', 'retire', 'lookup'],
    );
    // every frame is { role:'op', name, input, content } and NOTHING else —
    // no label, no exit, no note parsed out of the content
    for (const o of ops) assert.deepEqual(Object.keys(o).sort(), ['content', 'input', 'name', 'role', 'seq']);
    // the input rides RAW — the ask's own arguments, verbatim
    assert.deepEqual(ops[0].input, { name: 'web-search', body: '#!/usr/bin/env node\n…' });
    assert.deepEqual(ops[3].input, { name: 'researcher', input: 'dig into the models' });
    // the content rides RAW — the tool_result verbatim, whatever the door said
    assert.equal(ops[0].content, '[recorded web-search@v9 — code: call(name) executes it, lookup shows its source.]');
    // the refusal is drawn, not hidden — its words are the content
    assert.equal(ops[9].name, 'lookup');
    assert.equal(ops[9].content, '[nothing recorded under "never-recorded" — lookup("/registry") lists every recorded name]');
});

test('backlog: agents are isolated — only the FOREGROUND conversation replays', async () => {
    const journal = [
        { kind: 'message', agent: 1, seq: 1, role: 'user', content: 'to the foreground' },
        { kind: 'message', agent: 2, seq: 2, role: 'user', content: 'to a sibling' },
        { kind: 'message', agent: 2, seq: 3, role: 'assistant', content: 'the sibling spoke' },
        { kind: 'message', agent: 1, seq: 4, role: 'assistant', content: 'the foreground spoke' },
    ];
    const store: any = {
        async *replay() {
            yield* journal;
        },
    };
    const session = openSession({ ...hardware, store, policy: {} });
    const past = await session.backlog();
    await session.close();
    assert.deepEqual(
        past.map((entry: any) => entry.text),
        ['to the foreground', 'the foreground spoke'],
        'a sibling context never leaks into another window',
    );
});

test('backlog: pages BEFORE a seq, whole records only — the infinite scroll contract', async () => {
    const journal = [
        { kind: 'message', agent: 1, seq: 1, role: 'user', content: 'one' },
        {
            kind: 'message',
            agent: 1,
            seq: 2,
            role: 'assistant',
            content: [
                { type: 'text', text: 'reading the notes' },
                { type: 'tool_use', id: 't1', name: 'lookup', input: { name: 'notes' } },
                { type: 'tool_use', id: 't2', name: 'call', input: { name: 'web-search' } },
            ],
        },
        {
            kind: 'message',
            agent: 1,
            seq: 3,
            role: 'user',
            content: [
                { type: 'tool_result', tool_use_id: 't1', content: '--- notes@v2 ---\nthe notes' },
                { type: 'tool_result', tool_use_id: 't2', content: '--- call: web-search@v9, exit 0, 90 ms ---\n1. hit' },
            ],
        },
        { kind: 'message', agent: 1, seq: 4, role: 'assistant', content: 'here is what the notes say' },
        { kind: 'message', agent: 1, seq: 5, role: 'user', content: 'thanks' },
        { kind: 'message', agent: 1, seq: 6, role: 'assistant', content: 'any time' },
    ];
    const store: any = {
        async *replay() {
            yield* journal;
        },
    };
    const session = openSession({ ...hardware, store, policy: {} });

    // no cursor: the tail, exactly as /stream replays it
    const tail = await session.backlog(3);
    assert.deepEqual(tail, [
        { seq: 4, role: 'assistant', text: 'here is what the notes say' },
        { seq: 5, role: 'user', text: 'thanks' },
        { seq: 6, role: 'assistant', text: 'any time' },
    ]);

    // the cursor is the oldest seq the window holds: the page before it
    const page = await session.backlog(3, tail[0]!.seq);
    assert.deepEqual(page, [
        { seq: 2, role: 'assistant', text: 'reading the notes' },
        { seq: 3, role: 'op', name: 'lookup', input: { name: 'notes' }, content: '--- notes@v2 ---\nthe notes' },
        { seq: 3, role: 'op', name: 'call', input: { name: 'web-search' }, content: '--- call: web-search@v9, exit 0, 90 ms ---\n1. hit' },
    ]);

    // a page never splits one record's frames: limit 1 still returns
    // seq 3 whole — the seam would lose the remainder forever
    const whole = await session.backlog(1, 4);
    assert.deepEqual(
        whole.map((frame: any) => frame.seq),
        [3, 3],
        'the page runs past the limit rather than short of a record',
    );

    // the pages walk all the way back; the journal has a beginning, and
    // the scroll has an end
    const dawn = await session.backlog(3, page[0]!.seq);
    assert.deepEqual(dawn, [{ seq: 1, role: 'user', text: 'one' }]);
    assert.deepEqual(await session.backlog(3, dawn[0]!.seq), []);
    await session.close();
});

test('backlog: no archive, no past — the absent-plane convention', async () => {
    const volatile = openSession({ ...hardware, policy: { BURSTS: 8 } });
    assert.equal(volatile.backlog, undefined);
    await volatile.close();
});

test('the stream door: the look back rides BEFORE the live wire, as past frames', async () => {
    const spoken = [];
    const session = {
        send: (line: any) => spoken.push(line),
        stream: (listener: any) => {
            listener({ type: 'event', event: 'boundary' }); // the live wire begins
            return () => {};
        },
        stats: () => ({}),
        backlog: async () => [
            { role: 'user', text: 'yesterday' },
            { role: 'assistant', text: 'echo: yesterday' },
        ],
    };
    const server = await serve({ session, metrics: new Metrics(), tokens: ['t1'], port: 0 });
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
        const res = await fetch(`${base}/stream`, { headers: { authorization: 'Bearer t1' } });
        const reader = res.body!.getReader();
        let wire = '';
        while (!wire.includes('boundary')) {
            const { value, done } = await reader.read();
            if (done) break;
            wire += new TextDecoder().decode(value);
        }
        await reader.cancel();
        const frames = [...wire.matchAll(/^data: (.*)$/gm)].map(m => JSON.parse(m[1]!));
        assert.deepEqual(frames[0], { type: 'event', event: 'backlog', n: 2 });
        assert.deepEqual(frames[1], { type: 'past', role: 'user', text: 'yesterday' });
        assert.deepEqual(frames[2], { type: 'past', role: 'assistant', text: 'echo: yesterday' });
        assert.equal(frames[3].event, 'boundary', 'the live wire follows the past');
    } finally {
        server.close();
    }
});

test('the backlog door: older pages over the wire, cursor and limit honored', async () => {
    const asked: any[] = [];
    const session = {
        send: () => {},
        stream: () => () => {},
        stats: () => ({}),
        backlog: async (limit: any, before: any) => {
            asked.push({ limit, before });
            return before === null ? [{ seq: 9, role: 'user', text: 'the tail' }] : [{ seq: 4, role: 'assistant', text: 'an older line' }];
        },
    };
    const server = await serve({ session, metrics: new Metrics(), tokens: ['t1'], port: 0 });
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
        const res = await fetch(`${base}/backlog?before=9&limit=20`, { headers: { authorization: 'Bearer t1' } });
        assert.equal(res.status, 200);
        assert.deepEqual(await res.json(), [{ seq: 4, role: 'assistant', text: 'an older line' }]);
        // no cursor: the tail — the same view /stream replays
        const tail = await fetch(`${base}/backlog`, { headers: { authorization: 'Bearer t1' } });
        assert.deepEqual(await tail.json(), [{ seq: 9, role: 'user', text: 'the tail' }]);
        assert.deepEqual(asked, [
            { limit: 20, before: 9 },
            { limit: 50, before: null },
        ]);
        // the door is a door: no token, no past
        assert.equal((await fetch(`${base}/backlog?before=9`)).status, 401);
    } finally {
        server.close();
    }
});

test('backlog: a letter comes back as a pair — a user-role line is not always the human', async () => {
    const journal = join(mkdtempSync(join(tmpdir(), 'backlog-mail-')), 'archive.jsonl');
    const session = openSession({ ...hardware, store: new FsStore(journal), policy: { BURSTS: 20 } });
    // the live 'op' event — the machine's ONE fact per tool_use/tool_result
    // pair, fired for a letter the world lands exactly as for a door the
    // model crosses. No 'mail' event, no letters: the pair rides RAW.
    const ops: any[] = [];
    session.stream((f: any) => f.type === 'event' && f.event === 'op' && ops.push(f));
    session.send('hello there');
    await new Promise(resolve => setTimeout(resolve, 300));
    // a sibling posts to the boot agent — the delivery lands as a pair on the
    // letter door, the provenance in the input, the words as the content
    await session.spawn('init', 'stub:post {"agent":1,"text":"the oven is hot"}');
    await new Promise(resolve => setTimeout(resolve, 400));
    session.focus(1); // spawn moved the foreground to the newborn; the look back reads the receiver
    const past = await session.backlog();
    await session.close();

    // the live event carried the pair RAW: name 'letter', the provenance input,
    // the words as content — the same shape a door crossing carries
    assert.ok(
        ops.some(o => o.name === 'letter' && o.input?.via === 'post' && o.input?.from === 'agent:2' && o.content === 'the oven is hot'),
        'the op event carried the letter as a raw pair',
    );
    // the world's own line stayed the human's
    assert.ok(past.some((f: any) => f.role === 'user' && f.text === 'hello there'));
    // the look back replays the identical pair frame a model's door crossing
    // wears — role 'op', name 'letter', the provenance in input, the words in
    // content. No second "mail" kind, no per-door parsing.
    const letter = past.find((f: any) => f.role === 'op' && f.name === 'letter');
    assert.ok(letter !== undefined, 'the delivered post came back as a pair (name letter)');
    assert.equal(letter.input.via, 'post');
    assert.equal(letter.input.from, 'agent:2');
    assert.equal(letter.content, 'the oven is hot');
    // and never as the operator speaking — the post is a letter, drawn from
    // its tool_result, never a bare user line
    assert.ok(!past.some((f: any) => f.role === 'user' && f.text === 'the oven is hot'));
});

test('backlog: a journaled burst FAULT replays as the glass line the live viewer saw — a silence is explained, in order', async () => {
    const journal = [
        { kind: 'message', agent: 1, seq: 1, role: 'user', content: 'tell me a story' },
        // the model refused the turn (the driver journals the fault as
        // control plane — nothing landed on M) and the agent parked owed
        { kind: 'fault', agent: 1, seq: 2, message: '402 the monthly cap is spent (25000000 tokens — resets with the calendar month; a top-up raises it today)' },
        // a sibling's fault stays home — the feed is the foreground's
        { kind: 'fault', agent: 2, seq: 3, message: 'a background fault' },
        { kind: 'message', agent: 1, seq: 4, role: 'user', content: 'try again' },
        { kind: 'message', agent: 1, seq: 5, role: 'assistant', content: 'once upon a time' },
    ];
    const store: any = {
        async *replay() {
            yield* journal;
        },
    };
    const session = openSession({ ...hardware, store, policy: {} });
    const past = await session.backlog();
    await session.close();
    assert.deepEqual(past, [
        { seq: 1, role: 'user', text: 'tell me a story' },
        { seq: 2, role: 'glass', event: 'burst-fault', message: '402 the monthly cap is spent (25000000 tokens — resets with the calendar month; a top-up raises it today)' },
        { seq: 4, role: 'user', text: 'try again' },
        { seq: 5, role: 'assistant', text: 'once upon a time' },
    ]);
});
