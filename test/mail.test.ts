import test from 'node:test';
import assert from 'node:assert/strict';
import { landLetter, post, sealLetter, LETTER } from '../machine/index.ts';
import { Agent } from '../core/agent/index.ts';

// Mail delivery (machine/mail.ts) — the receive canon's transport half,
// pinned as a unit: a letter lands at ONE site as ONE user-tagged message
// (payload verbatim, provenance as META), and a batch splits by author as
// it lands (the operator rides bare and coalesces, every other sender is
// its own letter).

const ctxOf = (events: any[]) => ({ on: (event: string, data?: any) => events.push({ event, ...data }), store: undefined });

test('landLetter: ONE letter — payload verbatim, provenance as META, one op event', () => {
    const events: any[] = [];
    const agent: any = new Agent('init');
    agent.id = 1;
    landLetter(ctxOf(events) as any, agent, { via: 'post', from: 'agent:2', name: 'answer' }, 'the oven is hot');
    const read = agent.m.read();
    assert.equal(read.length, 1, 'a letter costs one message, not a pair');
    assert.equal(read[0].role, 'user');
    assert.deepEqual(read[0].content, [{ type: 'text', text: 'the oven is hot' }]);
    assert.deepEqual(read[0].meta, { letter: { via: 'post', from: 'agent:2', name: 'answer' } });
    // one 'op' event, the raw fact, trust derived by the one trustOf
    assert.deepEqual(events, [{ event: 'op', agent: 1, name: LETTER, input: { via: 'post', from: 'agent:2', name: 'answer' }, content: 'the oven is hot', trust: 'peer' }]);
});

test('landLetter: riders land beside the text — a delivery can SHOW media, not only name it', () => {
    const events: any[] = [];
    const agent: any = new Agent('init');
    agent.id = 1;
    const rider = { type: 'image', ref: 'sha256:abc', media_type: 'image/png' };
    landLetter(ctxOf(events) as any, agent, { via: 'resident', from: 'cam' }, 'a snapshot arrived', [rider]);
    const [letter] = agent.m.read();
    assert.deepEqual(letter.content, [{ type: 'text', text: 'a snapshot arrived' }, rider]);
    assert.equal(events[0].trust, 'external', 'a resident relay is marked untrusted');
    assert.deepEqual(events[0].media, [{ ref: 'sha256:abc', media_type: 'image/png' }], 'the carried rider rides the event as structure');
});

test('post: a bare batch coalesces into ONE user message — the operator is not a crossing', async () => {
    const events: any[] = [];
    const agent: any = new Agent('init');
    agent.id = 1;
    await post(ctxOf(events) as any, agent, ['first line', 'second line']);
    const read = agent.m.read();
    assert.equal(read.length, 1);
    assert.equal(read[0].role, 'user');
    assert.deepEqual(read[0].content, [
        { type: 'text', text: 'first line' },
        { type: 'text', text: 'second line' },
    ]);
    assert.equal(read[0].meta, undefined, 'the operator wears no letter meta');
    assert.equal(events.length, 0, 'a bare line fires no crossing event');
});

test("post: an upload's block array rides as-is — a modality, not a letter", async () => {
    const agent: any = new Agent('init');
    agent.id = 1;
    await post(ctxOf([]) as any, agent, [[{ type: 'text', text: 'the attached body' }]]);
    assert.deepEqual(agent.m.read()[0].content, [{ type: 'text', text: 'the attached body' }]);
});

test('post: a mixed batch splits by author IN ORDER — order is meaning on this log (§8)', async () => {
    const events: any[] = [];
    const agent: any = new Agent('init');
    agent.id = 1;
    await post(ctxOf(events) as any, agent, ['before', sealLetter({ via: 'post', from: 'agent:2' }, 'ping'), 'after']);
    const read = agent.m.read();
    assert.deepEqual(
        read.map((m: any) => m.role),
        ['user', 'user', 'user'],
    );
    assert.deepEqual(read[0].content, [{ type: 'text', text: 'before' }]); // the bare run before the letter closed first
    assert.deepEqual(read[1].content, [{ type: 'text', text: 'ping' }]); // the letter is its OWN message — the boundary is the container
    assert.deepEqual(read[1].meta, { letter: { via: 'post', from: 'agent:2' } });
    assert.deepEqual(read[2].content, [{ type: 'text', text: 'after' }]);
    assert.equal(read[0].meta, undefined, 'bare stays bare');
    assert.equal(read[2].meta, undefined, 'bare stays bare');
    assert.equal(events.filter(e => e.event === 'op').length, 1, 'one letter, one card');
});
