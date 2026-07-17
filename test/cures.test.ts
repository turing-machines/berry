import test from 'node:test';
import assert from 'node:assert/strict';

// CANON §16 — the cause and the cure. Every door answer splits into an
// eternal CAUSE (the act, the measurement — no other author exists) and
// a mortal CURE (a recipe a stronger model regrows), joined at ONE seam
// (machine/door.ts cure) under the CURES knob. This suite is the law's
// standing conformance: the bare machine (CURES=0) still names every
// cause — §5 holds on causes alone — and the dressed machine (default)
// still speaks the cures. A cause that vanishes at CURES=0 is a
// misclassified substring: truth was filed as teaching.
process.env.MODEL = 'stub';
process.env.EMBED_URL = 'stub';

const { Machine } = await import('../machine/index.ts');
const { drive } = await import('./harness.ts');

// Every tool_result text the focused context holds, joined — the door
// answers as the model read them.
const doorAnswers = (machine: any) =>
    machine.agents
        .get(machine.fg)
        .m.read()
        .flatMap((message: any) => (Array.isArray(message.content) ? message.content : []))
        .filter((block: any) => block.type === 'tool_result')
        .map((block: any) => String(block.content))
        .join('\n');

test('CURES default: a foreign prior answers cause AND cure', async () => {
    const { machine } = await drive(Machine, { input: 'stub:read {}' });
    const answers = doorAnswers(machine);
    assert.ok(answers.includes('no such operation: "read"'), 'the cause names the miss');
    assert.ok(answers.includes("a computer file is exec's to read"), 'the cure names the door that does the job');
    assert.ok(answers.includes('The operations are'), 'the operation listing (dictionary) rides the cause side');
});

test('CURES=0: the bare machine keeps the cause, drops the cure', async () => {
    const { machine } = await drive(Machine, { input: 'stub:read {}', policy: { CURES: 0 } });
    const answers = doorAnswers(machine);
    assert.ok(answers.includes('no such operation: "read"'), 'the cause survives bare');
    assert.ok(answers.includes('The operations are'), 'the listing survives bare — it is read from T, not taught');
    assert.ok(!answers.includes("a computer file is exec's to read"), 'the redirect is mortal and stripped');
});

test('CURES=0: a walled door still refuses in words (§5 on causes alone)', async () => {
    const { machine } = await drive(Machine, { input: 'stub:spawn {}', policy: { CURES: 0 } });
    const answers = doorAnswers(machine);
    assert.ok(answers.includes('[spawn failed: name and input are both required]'), 'the cause is whole and closes its own bracket');
    assert.ok(!answers.includes('a recorded name and a non-empty first message'), 'the elaboration is mortal and stripped');
});

test('CURES default is byte-identical to an explicit CURES=1', async () => {
    const dressed = await drive(Machine, { input: 'stub:spawn {}' });
    const explicit = await drive(Machine, { input: 'stub:spawn {}', policy: { CURES: 1 } });
    assert.equal(doorAnswers(dressed.machine), doorAnswers(explicit.machine));
});
