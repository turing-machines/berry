import test from 'node:test';
import assert from 'node:assert/strict';
import { pin, sentry, crossingNote, PIN_NOTE, landPercept } from '../machine/index.ts';
import { Agent } from '../core/agent/index.ts';
import { Memory } from '../core/memory/index.ts';
import { charsMeter } from '../core/meter/index.ts';
import { trigramEmbedder, trigram } from '../core/embed/index.ts';

// The reflex riders (machine/pin.ts) — floor 2's immune arc, pinned as
// units: the sentry (a credential in the incoming line), the crossing
// note (what the last compaction owes the model), and the pin (the
// line's nearest memory — hit, miss and unsearchable ALL speak, §7).
// The riders are ephemeral: these tests assert what rides the request,
// and that M itself is never written by any of them.

const ctxOf = (events: any[], embedder: any = trigramEmbedder) => ({
    embedder,
    memory: new Memory(),
    meter: charsMeter,
    on: (event: string, data?: any) => events.push({ event, ...data }),
    journal: () => {},
    down: () => false,
    repairing: null,
});

const worldSaid = (text: string) => {
    const agent: any = new Agent('init');
    agent.id = 1;
    agent.m.append('user', text);
    return agent;
};

test('sentry: a credential in a bare world line fires the rider; a clean line rides nothing', () => {
    const events: any[] = [];
    const agent = worldSaid('here you go: ANTHROPIC_API_KEY=abcdEFGH1234567890xyz');
    const rider = sentry(ctxOf(events) as any, agent);
    assert.ok(rider !== null && /credential/.test(rider), 'the scent is adjudicated by the machine');
    assert.ok(events.some(e => e.event === 'sentry'));
    assert.equal(agent.m.read().length, 1, 'the rider never lands on M');
    assert.equal(sentry(ctxOf([]) as any, worldSaid('no secrets here, just prose')), null);
});

test('sentry: a percept delivery is outside bytes too — the second estate fires the same reflex', () => {
    const events: any[] = [];
    const agent: any = new Agent('init');
    agent.id = 2;
    let seq = 0;
    landPercept({ tick: () => ++seq, on: () => {}, store: undefined } as any, agent, { via: 'resident', from: 'tg-bot' }, 'your token: sk-abcdefghijklmnop1234');
    const rider = sentry(ctxOf(events) as any, agent);
    assert.ok(rider !== null && /credential/.test(rider));
});

test("sentry: a tool result the model itself fetched is its own act — no rider", () => {
    const agent: any = new Agent('init');
    agent.id = 3;
    agent.m.append('user', 'read the config');
    agent.m.append('assistant', [{ type: 'tool_use', id: 't1', name: 'exec', input: { command: 'cat .env' } }]);
    agent.m.append('user', [{ type: 'tool_result', tool_use_id: 't1', content: 'API_KEY=abcdEFGH1234567890xyz' }]);
    assert.equal(sentry(ctxOf([]) as any, agent), null);
});

test('crossingNote: the queued notes ride the first bare world line and clear; each kind speaks its own loss', () => {
    const events: any[] = [];
    const agent = worldSaid('and what happened before?');
    agent.crossing = {
        notes: [
            { episode: 3, kind: 'empty' },
            { episode: 5, kind: 'loss', lost: ['7712', '9:30'], more: false },
        ],
        dropped: 2,
    };
    const rider = crossingNote(ctxOf(events) as any, agent);
    assert.ok(rider !== null);
    assert.match(rider!, /episode 3 condensed to memory without notes/);
    assert.match(rider!, /7712, 9:30/);
    assert.match(rider!, /2 earlier crossing note\(s\) folded/); // the fold past the bound is itself said (§5)
    assert.equal(agent.crossing, null, 'delivered notes never ride twice');
    assert.equal(events.filter(e => e.event === 'crossing').length, 2);
});

test('crossingNote: without a bare world line the notes WAIT — nothing delivered, nothing lost', () => {
    const agent: any = new Agent('init');
    agent.id = 4;
    agent.m.append('user', 'go on');
    agent.m.append('assistant', 'working...');
    const crossing = { notes: [{ episode: 7, kind: 'empty' }], dropped: 0 };
    agent.crossing = crossing;
    assert.equal(crossingNote(ctxOf([]) as any, agent), null);
    assert.equal(agent.crossing, crossing, 'the queue survives until a bare line can carry it');
});

test('pin: a hit rides the nearest memory, wears its own signature, and M stays untouched', async () => {
    const events: any[] = [];
    const ctx = ctxOf(events);
    const said = 'the gate code for the garage is 7712';
    ctx.memory.commit(1, [{ role: 'user', content: said }], [trigram(said)]);
    const agent = worldSaid('what is the gate code for the garage?');
    const rider = await pin(ctx as any, agent);
    assert.ok(rider !== null);
    assert.match(rider!, /^\[memory — the \d+ nearest/);
    assert.match(rider!, /episode 1/);
    assert.ok(PIN_NOTE.test(rider!), 'the note matches its own signature — the echo filter can recognize it');
    assert.ok(events.some(e => e.event === 'pin' && e.n === 1));
    assert.equal(agent.m.read().length, 1, 'ephemeral: the pin never lands on M');
});

test('pin: a miss SPEAKS and carries the index — a silent miss would read as coverage (§7)', async () => {
    const events: any[] = [];
    const ctx = ctxOf(events);
    const said = 'the gate code for the garage is 7712';
    ctx.memory.commit(1, [{ role: 'user', content: said }], [trigram(said)]);
    const rider = await pin(ctx as any, worldSaid('wombats juggle ferns in silent moonlight'));
    assert.ok(rider !== null);
    assert.match(rider!, /^\[memory: nothing near this line/);
    assert.match(rider!, /episode/); // the table of contents rides with the miss
    assert.ok(events.some(e => e.event === 'pin-miss'));
});

test('pin: an unreachable embedder answers UNSEARCHABLE — the third outcome speaks too', async () => {
    const events: any[] = [];
    const down = {
        id: 'down/1',
        embed: async () => {
            throw new Error('connection refused');
        },
        embedAll: async (texts: string[]) => texts.map(() => null),
    };
    const ctx = ctxOf(events, down);
    ctx.memory.commit(1, [{ role: 'user', content: 'something lived here' }], [trigram('something lived here')]);
    const rider = await pin(ctx as any, worldSaid('anything about that?'));
    assert.ok(rider !== null && /cannot be searched right now/.test(rider!));
    assert.ok(events.some(e => e.event === 'embed-down'));
});

test('pin: an echoed pin note is exhaust, never a scent — served back it would close the mimicry cascade', async () => {
    const events: any[] = [];
    const ctx = ctxOf(events);
    const echo = '[memory — the 3 nearest compacted line(s) of 9 episode(s), newest first' + ' about the garage gate code 7712]';
    ctx.memory.commit(1, [{ role: 'assistant', content: echo }], [trigram(echo)]);
    const rider = await pin(ctx as any, worldSaid('memory nearest compacted garage gate code 7712'));
    assert.equal(rider, null, 'the only near hit is an echo — filtered, and no fabricated hit replaces it');
    assert.equal(events.filter(e => e.event === 'pin').length, 0);
});

test('pin: an empty memory pins nothing — the context above IS the whole past', async () => {
    assert.equal(await pin(ctxOf([]) as any, worldSaid('anything?')), null);
});
