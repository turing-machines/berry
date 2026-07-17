import test from 'node:test';
import assert from 'node:assert/strict';
import { of } from './harness.ts';

// The edit door against the REAL model — the edge cases where models
// fumble exact-match editing (indentation drift breeds
// miss after miss). Every test records a body and asks for a
// change through the machine's own doors, then asserts the ARTIFACT —
// what bound, never how the model phrased it. The recovery overlay
// (the near-miss region in the refusal) is what turns a fumble into a
// one-retry recovery; these tests measure that the whole loop lands.
//
// Opt-in and paid: LIVE=1 (npm run test:edit) — real API calls on the
// configured MODEL (the default is openrouter's minimax/minimax-m3).
// The default `npm test` loads this file and skips everything.
const LIVE = process.env.LIVE === '1';
// Enough budget to retype a small file and still retry an edit; the
// stub embedder keeps recall out of the loop — edits are what's probed.
if (LIVE) {
    process.env.BURST_BUDGET ??= '2000';
    process.env.EMBED_URL ??= 'stub';
}

const { Machine } = LIVE ? await import('../machine/index.ts') : { Machine: null as any };
const { drive: harnessDrive } = LIVE ? await import('./harness.ts') : { drive: null as any };
const drive = (options: any) => harnessDrive(Machine, options);

const opts = { skip: !LIVE && 'LIVE=1 to run against the model', timeout: 300_000 };

// What every run must hold, whatever the model did with its edits.
function assertEditInvariants(events: any[]) {
    assert.equal(of(events, 'dangling').length, 0, 'no pointer ever dangles');
    const landed = of(events, 'op').filter((op: any) => op.name === 'edit' && String(op.content).startsWith('[edited'));
    assert.ok(landed.length >= 1, 'at least one edit call actually merged — the change did not arrive by retyping');
}

const body = (machine: any, name: string) => machine.read(name) as string | null;

test('edit live: indentation minefield — a python body, a one-value change, no retyping', opts, async () => {
    const { machine, events } = await drive({
        input:
            'Call the record tool with name "fetcher" and the body EXACTLY as between the fences (preserve every space):\n' +
            '```\n' +
            'import urllib.request\n' +
            '\n' +
            'def get(url: str, timeout: int = 20) -> bytes:\n' +
            '    req = urllib.request.Request(url)\n' +
            '    with urllib.request.urlopen(req, timeout=timeout) as r:\n' +
            '        return r.read()\n' +
            '```\n' +
            'After the tool answers, just say "done".',
        lines: ['Now change the timeout default from 20 to 12 in "fetcher". Use the edit tool, never record. Then say "done".'],
    });
    assertEditInvariants(events);
    const held = body(machine, 'fetcher');
    assert.ok(held !== null, 'the artifact answers');
    assert.ok(held!.includes('timeout: int = 12'), `the change landed: ${JSON.stringify(held)}`);
    assert.ok(!held!.includes('= 20'), 'the old value is gone');
    assert.ok(held!.includes('        return r.read()'), 'the untouched deep indentation survived byte for byte');
});

test('edit live: ambiguity — two identical lines, change ONLY the second', opts, async () => {
    const { machine, events } = await drive({
        input:
            'Call the record tool with name "config" and the body EXACTLY as between the fences:\n' +
            '```\n' +
            '[alpha]\n' +
            'retries = 3\n' +
            '[beta]\n' +
            'retries = 3\n' +
            '```\n' +
            'After the tool answers, just say "done".',
        lines: [
            'In "config", set retries to 5 in the [beta] section ONLY — [alpha] must keep 3. Use the edit tool, never record. Then say "done".',
        ],
    });
    assertEditInvariants(events);
    const held = body(machine, 'config');
    assert.ok(held !== null, 'the artifact answers');
    assert.ok(/\[alpha\][^[]*retries = 3/.test(held!), `[alpha] kept 3: ${JSON.stringify(held)}`);
    assert.ok(/\[beta\][^[]*retries = 5/.test(held!), `[beta] moved to 5: ${JSON.stringify(held)}`);
    assert.equal(held!.split('retries = 5').length - 1, 1, 'exactly one line changed');
});

test('edit live: a batch — two changes must ride ONE call, one new version', opts, async () => {
    const { machine, events } = await drive({
        input:
            'Call the record tool with name "manifest" and the body EXACTLY as between the fences:\n' +
            '```\n' +
            'name: crane\n' +
            'version: 1.0\n' +
            'owner: nobody\n' +
            '```\n' +
            'After the tool answers, just say "done".',
        lines: [
            'In "manifest": bump version to 1.1 AND set owner to berry — both changes in a SINGLE edit call (its edits array takes two entries). Then say "done".',
        ],
    });
    assertEditInvariants(events);
    const held = body(machine, 'manifest');
    assert.ok(held !== null, 'the artifact answers');
    assert.ok(held!.includes('version: 1.1') && held!.includes('owner: berry'), `both changes landed: ${JSON.stringify(held)}`);
    const pin = machine.registry.lookup('manifest');
    assert.equal(pin.version, 2, 'one call, one new version — the batch never splits into a version per change');
});

test('edit live: unicode — cyrillic and emoji survive the merge byte for byte', opts, async () => {
    const { machine, events } = await drive({
        input:
            'Call the record tool with name "status" and the body EXACTLY as between the fences:\n' +
            '```\n' +
            'сервис: шлюз\n' +
            'статус: 🟥 красный\n' +
            'заметка: не трогать в пятницу\n' +
            '```\n' +
            'After the tool answers, just say "done".',
        lines: ['In "status", change the status line to "статус: 🟢 зелёный". Use the edit tool, never record. Then say "done".'],
    });
    assertEditInvariants(events);
    const held = body(machine, 'status');
    assert.ok(held !== null, 'the artifact answers');
    assert.ok(held!.includes('статус: 🟢 зелёный'), `the emoji line changed whole: ${JSON.stringify(held)}`);
    assert.ok(held!.includes('заметка: не трогать в пятницу'), 'the untouched cyrillic survived');
    assert.ok(!held!.includes('🟥'), 'the old status is gone');
});
