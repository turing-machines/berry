import test from 'node:test';
import assert from 'node:assert/strict';
import { landPercept, post, sealPercept, PERCEPT } from '../machine/index.ts';
import { Agent } from '../core/agent/index.ts';

// Mail delivery (machine/mail.ts) — the receive canon's transport half,
// pinned as a unit: the percept pair is minted at ONE site, its id IS
// the trajectory coordinate, and a batch splits by author as it lands
// (the operator rides bare, every other sender rides the seal).

const ctxOf = (events: any[], start = 0) => {
    let seq = start;
    return { tick: () => ++seq, on: (event: string, data?: any) => events.push({ event, ...data }), store: undefined };
};

test('landPercept: the pair is minted whole — tool_use the machine seals, id = the trajectory coordinate', () => {
    const events: any[] = [];
    const ctx = ctxOf(events, 10);
    const agent: any = new Agent('init');
    agent.id = 1;
    landPercept(ctx as any, agent, { via: 'post', from: 'agent:2', name: 'answer' }, 'the oven is hot');
    const [call, result] = agent.m.read();
    assert.equal(call.role, 'assistant');
    assert.deepEqual(call.content, [{ type: 'tool_use', id: 'percept-11', name: PERCEPT, input: { via: 'post', from: 'agent:2', name: 'answer' } }]);
    assert.equal(agent.m.seq(0), 11, 'the id and the coordinate are one number — collision-free across power-off');
    assert.equal(result.role, 'user');
    assert.deepEqual(result.content, [{ type: 'tool_result', tool_use_id: 'percept-11', content: 'the oven is hot' }]);
    // one 'op' event, the raw pair, trust derived by the one trustOf
    assert.deepEqual(events, [{ event: 'op', agent: 1, name: PERCEPT, input: { via: 'post', from: 'agent:2', name: 'answer' }, content: 'the oven is hot', trust: 'peer' }]);
});

test('landPercept: successive mints never reuse an id — the coordinate advances', () => {
    const ctx = ctxOf([], 0);
    const agent: any = new Agent('init');
    agent.id = 1;
    landPercept(ctx as any, agent, { via: 'machine' }, 'first');
    landPercept(ctx as any, agent, { via: 'machine' }, 'second');
    const ids = agent.m
        .read()
        .filter((m: any) => m.role === 'assistant')
        .map((m: any) => m.content[0].id);
    assert.deepEqual(ids, ['percept-1', 'percept-2']);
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
    assert.equal(events.length, 0, 'a bare line fires no pair event');
});

test("post: an upload's block array rides as-is — a modality, not a percept", async () => {
    const agent: any = new Agent('init');
    agent.id = 1;
    await post(ctxOf([]) as any, agent, [[{ type: 'text', text: 'the attached body' }]]);
    assert.deepEqual(agent.m.read()[0].content, [{ type: 'text', text: 'the attached body' }]);
});

test('post: a mixed batch splits by author IN ORDER — order is meaning on this log (§8)', async () => {
    const events: any[] = [];
    const agent: any = new Agent('init');
    agent.id = 1;
    await post(ctxOf(events) as any, agent, ['before', sealPercept({ via: 'post', from: 'agent:2' }, 'ping'), 'after']);
    const read = agent.m.read();
    assert.deepEqual(
        read.map((m: any) => m.role),
        ['user', 'assistant', 'user', 'user'],
    );
    assert.deepEqual(read[0].content, [{ type: 'text', text: 'before' }]); // the bare run before the seal closed first
    assert.equal(read[1].content[0].name, PERCEPT);
    assert.equal(read[2].content[0].content, 'ping');
    assert.deepEqual(read[3].content, [{ type: 'text', text: 'after' }]);
    assert.equal(events.filter(e => e.event === 'op').length, 1, 'one pair, one card');
});
