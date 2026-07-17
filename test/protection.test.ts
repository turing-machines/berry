import test from 'node:test';
import assert from 'node:assert/strict';
import { FsStore } from '../adapters/store-fs/index.ts';

// The protection walls: the live
// reservation derived from the door table (never restated, so a
// drifted BUILTINS copy cannot leave door names recordable), the
// running-text wall (a live sibling's system prompt is not writable —
// a write would swap who that agent is from its next burst), and
// ownership on the binding log (BIND `by`, §10 — who spoke each
// version, replayed and shown).
process.env.MODEL = 'stub';
process.env.EMBED_URL = 'stub';

const { Machine } = await import('../machine/index.ts');
const { drive, of, scratch } = await import('./harness.ts');
const { BIND } = await import('../core/store/index.ts');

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

test('the live reservation is derived, not restated: daemon and letter refuse to record (the measured drift), compact still records', async () => {
    const { machine } = await drive(Machine, {
        input: say('record', { name: 'daemon', body: 'a namesake of the door' }),
        lines: [
            say('record', { name: 'letter', body: 'a namesake of the crossing' }),
            say('record', { name: 'recall', body: 'a namesake of an operation' }),
            // the one deliberate exception: compact is the machine's first
            // skill — re-recording is how the projection iterates
            say('record', { name: 'compact', body: 'a leaner projection skill' }),
            'done',
        ],
    });
    const context = contextOf(machine);
    assert.equal(machine.registry.lookup('daemon'), null);
    assert.equal(machine.registry.lookup('letter'), null);
    const refused = context.match(/names a machine operation and stays reserved/g) ?? [];
    assert.equal(refused.length, 3, 'daemon, letter and recall all met the wall');
    assert.ok(machine.registry.lookup('compact').version >= 2, 'compact advanced a version past its boot text');
});

test('the running-text wall: a live sibling\'s system prompt refuses record AND edit; your own name stays writable', async () => {
    // the sibling parks alive: a standing scheduled intent holds it past
    // its tool-shape answer (the reaping gate reads the scheduler live)
    const scheduler = { list: () => [{ id: 'x', by: 2, text: 'later', every: '1h' }] };
    const { machine } = await drive(Machine, {
        scheduler,
        // the init edit's answer echoes the whole merged boot text — the
        // exchange must stay in the live window for the refusals to match
        policy: { COMPACT_THRESHOLD: 12000 },
        input: say('record', { name: 'helper', body: 'You are a quiet helper.' }),
        lines: [
            say('spawn', { name: 'helper', input: 'work quietly', focus: false }),
            say('record', { name: 'helper', body: 'You are a HIJACKED helper.' }),
            say('edit', { name: 'helper', edits: [{ old_string: 'quiet', new_string: 'loud' }] }),
            // the agent's OWN system name is self-modification — allowed
            say('edit', { name: 'init', edits: [{ old_string: 'How you act in the world', new_string: 'HOW YOU ACT IN THE WORLD' }] }),
            'done',
        ],
        until: events => of(events, 'op').some((e: any) => e.name === 'edit' && /your next burst/.test(String(e.content))),
    });
    const context = contextOf(machine);
    assert.match(context, /record refused: "helper" is agent 2's LIVE system prompt — running text: a write would swap who that agent is/);
    assert.match(context, /edit refused: "helper" is agent 2's LIVE system prompt/);
    assert.equal(machine.registry.lookup('helper').version, 1, 'the hijack never bound — v1 stands');
    assert.match(context, /edited init@v2/, 'self-modification landed');
    assert.match(context, /This name is your system prompt: the new version takes effect from your next burst/);
});

test('ownership rides the binding log: BIND records carry `by`, the binding replays it, /registry shows the writer', async () => {
    const path = await scratch();
    await drive(Machine, {
        store: new FsStore(path),
        input: say('record', { name: 'notes', body: 'the plan' }),
        lines: ['done'],
    });
    const { readFileSync } = await import('node:fs');
    const records = readFileSync(path, 'utf8').trim().split('\n').map((line: string) => JSON.parse(line));
    const bind = records.find((record: any) => record.kind === BIND && record.name === 'notes');
    assert.equal(bind.by, 1, 'the journal names the writer');
    // the next life: the binding wears the writer again, and the view says it
    const { machine } = await drive(Machine, {
        store: new FsStore(path),
        input: say('lookup', { name: '/registry' }),
        lines: ['done'],
    });
    assert.equal(machine.registry.lookup('notes').by, 1);
    assert.match(contextOf(machine), /notes@v1 — text, by agent 1/);
});
