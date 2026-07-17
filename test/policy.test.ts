import test from 'node:test';
import assert from 'node:assert/strict';
import { compactThreshold, CONTEXT_WINDOW_DEFAULT, KNOBS, knob } from '../machine/index.ts';

// The compaction watermark derivation (machine/policy.ts) — the ONE
// home of the low-watermark law. eval/run.ts imports it and cmd roots
// mount it; this file pins the numbers so a re-spelled copy anywhere
// can be caught against the law itself.

test('compactThreshold: half the window minus room for two bursts', () => {
    assert.equal(compactThreshold(131072, 8192), 57344); // (131072 - 2*8192) / 2
    assert.equal(compactThreshold(100000, 10000), 40000);
});

test('compactThreshold: floored at a quarter of the window — a huge budget never starves compaction', () => {
    assert.equal(compactThreshold(12000, 5000), 3000); // the derivation would go negative; the floor holds
    assert.equal(compactThreshold(12000, 4000), 3000); // exactly at the floor
    assert.equal(compactThreshold(12000, 3000), 3000); // (12000-6000)/2 == the floor
});

test('compactThreshold: the production default leaves the stall gap two bursts wide', () => {
    const threshold = compactThreshold(CONTEXT_WINDOW_DEFAULT, 8192);
    assert.ok(threshold < CONTEXT_WINDOW_DEFAULT, 'the threshold sits under the window');
    // the gap between the low watermark and the physical wall must cover
    // the tokens one projection burst takes (machine.ts, the stall path)
    assert.ok(CONTEXT_WINDOW_DEFAULT - threshold >= 2 * 8192, 'the gap covers a projection burst');
});

test('knob: the operator overrides, the table answers the default, 0 disarms as 0', () => {
    assert.equal(knob({}, 'AGENTS'), KNOBS.AGENTS);
    assert.equal(knob({ AGENTS: 5 }, 'AGENTS'), 5);
    assert.equal(knob({ AGENTS: 0 }, 'AGENTS'), 0); // 0 is a value (disarm), never "absent"
    assert.equal(knob({ AGENTS: '7' }, 'AGENTS'), 7); // env strings coerce to the number they spell
});

test('the wall table: every knob is a finite number — a wall that cannot be read is no wall', () => {
    for (const [name, value] of Object.entries(KNOBS)) {
        assert.ok(Number.isFinite(value), `${name} is finite`);
        assert.equal(knob({}, name as keyof typeof KNOBS), value);
    }
});
