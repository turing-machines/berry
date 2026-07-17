import test from 'node:test';
import assert from 'node:assert/strict';
import { Messages } from '../core/messages/index.ts';
import { tiktokenMeter } from '../adapters/meter-tiktoken/index.ts';
const tokens = (text: any) => tiktokenMeter.tokens(text);

test('append accumulates and read returns the whole log', () => {
    const m = new Messages();
    m.append('user', 'hello');
    m.append('assistant', 'world');
    const log = m.read();
    assert.equal(log.length, 2);
    assert.deepEqual(log[0], { role: 'user', content: 'hello' });
    assert.deepEqual(log[1], { role: 'assistant', content: 'world' });
});

test('read returns a copy — M leaves the class read-only', () => {
    const m = new Messages();
    m.append('user', 'one');
    const view = m.read();
    view.push({ role: 'user', content: 'smuggled' });
    assert.equal(m.read().length, 1);
});

test('the pawl: appended messages are frozen', () => {
    const m = new Messages();
    m.append('user', 'locked');
    const [message] = m.read();
    assert.throws(() => {
        message.content = 'rewritten';
    }, TypeError);
});

test('the pawl reaches nested state: blocks and their insides are frozen', () => {
    const m = new Messages();
    m.append('assistant', [{ type: 'tool_use', id: 't1', name: 'bind', input: { name: 'x', body: 'b' } }]);
    const [message] = m.read();
    const block = message.content[0];
    assert.throws(() => {
        block.name = 'other';
    }, TypeError);
    assert.throws(() => {
        block.input.body = 'rewritten';
    }, TypeError);
});

test("size measures in tokens by the rod's block table: text by content, the rest by serialized form", () => {
    // the context measures with WHATEVER meter it is handed — here the
    // real rod, so the assertions speak tiktoken's numbers
    const m = new Messages(null, null, tiktokenMeter as any);
    m.append('user', 'one two three four five');
    assert.equal(m.size, tokens('one two three four five'));
    m.append('assistant', [{ type: 'text', text: 'hi' }]);
    assert.equal(m.size, tokens('one two three four five') + tokens('hi'));
    const call = { type: 'tool_use', id: 't1', name: 'load', input: { name: 'x' } };
    m.append('assistant', [call]);
    assert.equal(m.size, tokens('one two three four five') + tokens('hi') + tokens(JSON.stringify(call)));
});

test('size is a running total: each append only adds', () => {
    const m = new Messages();
    let last = 0;
    // a non-Latin fixture, built from code points — never spelled in source
    const nonLatin = String.fromCodePoint(0x043f, 0x0440, 0x0438, 0x0432, 0x0435, 0x0442); // "privet" in Cyrillic
    for (const text of ['a', nonLatin, 'a longer english sentence with several words']) {
        m.append('user', text);
        assert.ok(m.size > last);
        last = m.size;
    }
});

test('the rod never throws on special-token spellings in content', () => {
    // "<|endoftext|>" inside a body is data to count, not protocol.
    assert.ok(tokens('a <|endoftext|> b') > 0);
});

test('the clock stamps a trajectory coordinate per append', () => {
    let n = 0;
    const m = new Messages(() => ++n);
    m.append('user', 'one');
    m.append('assistant', 'two');
    assert.equal(m.seq(0), 1);
    assert.equal(m.seq(1), 2);
    assert.deepEqual(m.seqs(), [1, 2]);
    assert.equal(m.indexOf(2), 1);
    assert.equal(m.indexOf(99), -1);
    assert.equal(m.indexOf(null), -1);
});

test('verbatim transport carries the coordinate: a message keeps its seq for life', () => {
    let n = 0;
    const clock = () => ++n;
    const old = new Messages(clock);
    old.append('user', 'input'); // seq 1
    old.append('assistant', 'answer'); // seq 2
    // the compaction's swap: seed is a NEW message, the tail crosses verbatim
    const next = new Messages(clock);
    next.append('assistant', 'the notes'); // seq 3 — fresh
    next.append(old.read()[1].role, old.read()[1].content, old.seq(1)); // seq 2 — carried
    assert.deepEqual(next.seqs(), [3, 2]); // context order is not a chronology; the trajectory is
    assert.equal(next.indexOf(2), 1);
});

test('rebase moves the window, never the identity: prefix out, seed on top, tail in place', () => {
    let n = 0;
    const m = new Messages(() => ++n);
    m.append('user', 'input'); // seq 1
    m.append('assistant', 'work'); // seq 2
    m.append('user', 'mail'); // seq 3
    m.append('assistant', 'answer'); // seq 4
    const before = m;
    m.rebase('the notes', 2); // the first two messages departed to memory
    assert.equal(m, before); // same context — a burst in flight would land safely
    const log = m.read();
    assert.equal(log.length, 3);
    assert.deepEqual(log[0], { role: 'assistant', content: 'the notes' });
    assert.equal(log[1].content, 'mail');
    assert.equal(log[2].content, 'answer');
    assert.deepEqual(m.seqs(), [5, 3, 4]); // seed is a fresh message; the tail keeps its coordinates
    assert.equal(m.indexOf(4), 2);
    assert.equal(m.indexOf(1), -1); // the departed prefix left the window
    // size re-derives from what the window now shows
    const rebuilt = new Messages();
    rebuilt.append('assistant', 'the notes');
    rebuilt.append('user', 'mail');
    rebuilt.append('assistant', 'answer');
    assert.equal(m.size, rebuilt.size);
    // and the context keeps working after the seam
    m.append('user', 'more'); // seq 6
    assert.equal(m.seq(3), 6);
});

test('a clockless context stamps nothing — the bare-floor demos', () => {
    const m = new Messages();
    m.append('user', 'hello');
    assert.equal(m.seq(0), null);
    assert.equal(m.indexOf(1), -1);
});

test('the write tap (CANON §8) sees every entry — appends and the rebase seed, after coordinates', () => {
    let clock = 0;
    const seen: any[] = [];
    const m = new Messages(() => ++clock, (role: any, content: any, seq: any) => seen.push({ role, content, seq }));
    m.append('user', 'hello');
    m.append('assistant', 'hi');
    m.rebase('the notes', 1); // 'hello' departs, the seed lands on top
    assert.deepEqual(seen.map(e => [e.role, e.seq]), [
        ['user', 1],
        ['assistant', 2],
        ['assistant', 3], // the seed — a fresh message of the trajectory
    ]);
    assert.equal(seen[2].content, 'the notes');
    // replayed history must not re-journal: the restore path builds with
    // the tap off and attaches it after
    const silent = new Messages(() => ++clock);
    silent.append('user', 'replayed', 9);
    silent.observe((role: any, content: any, seq: any) => seen.push({ role, content, seq }));
    silent.append('user', 'live', null);
    assert.equal(seen.length, 4);
    assert.equal(seen[3].content, 'live');
});
