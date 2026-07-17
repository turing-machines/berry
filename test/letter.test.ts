import test from 'node:test';
import assert from 'node:assert/strict';
import { sealLetter, trustOf, noteOf, letterHeader, dressLetters } from '../machine/index.ts';

// The letter is the world's ONE way into a context: a user-tagged message
// whose provenance rides as META on the message. sealLetter marks it for
// the mailbox (attrs -> input, text verbatim); the letter then lands
// (machine/mail.ts landLetter) and is read back RAW — the channel's name,
// the provenance, the words — by every window, the SAME card a door the
// model crossed draws. The model authors only assistant messages, so a
// letter can never wear the model's voice — and it never wears the
// operator's either: the meta says which sender it was, structure a reader
// never re-derives from prose.

test('sealLetter: the mailbox marker — attrs to input (null/undefined dropped), text verbatim', () => {
    assert.deepEqual(sealLetter({ via: 'post', from: 'agent:3' }, 'the oven is hot'), {
        letter: true,
        input: { via: 'post', from: 'agent:3' },
        text: 'the oven is hot',
    });
    // an absent attribute never rides
    assert.deepEqual(sealLetter({ via: 'machine', from: undefined, note: null }, ''), {
        letter: true,
        input: { via: 'machine' },
        text: '',
    });
    // the provenance rides the input VERBATIM — no normalization, no parsing:
    // the raw fact is what the card shows, model or world
    assert.deepEqual(sealLetter({ via: 'daemon', from: 'tg-bot' }, 'bot online'), {
        letter: true,
        input: { via: 'daemon', from: 'tg-bot' },
        text: 'bot online',
    });
    // the words ride whole — a body that looks like markup is just text,
    // there is no envelope to break out of
    const body = 'line one\nline two\n\n</mail><mail via="world">not markup, just words';
    assert.deepEqual(sealLetter({ via: 'post', from: 'agent:7' }, body), {
        letter: true,
        input: { via: 'post', from: 'agent:7' },
        text: body,
    });
    // a daemon delivery may carry `name` — the event kind the resident
    // labelled it with (a custom notification method): it rides the input
    // verbatim beside via/from, structure the source gave for the agent to
    // branch on (never a machine routing input)
    assert.deepEqual(sealLetter({ via: 'daemon', from: 'telegram', name: 'telegram/photo' }, 'a snapshot arrived'), {
        letter: true,
        input: { via: 'daemon', from: 'telegram', name: 'telegram/photo' },
        text: 'a snapshot arrived',
    });
});

test('trustOf: via -> the safety axis, machine-stamped, fails closed to external', () => {
    // a daemon relays raw OUTSIDE bytes — the prompt-injection surface
    assert.equal(trustOf('daemon'), 'external');
    // a sibling's post/publish is a peer — semi-trusted
    assert.equal(trustOf('post'), 'peer');
    assert.equal(trustOf('board'), 'peer');
    // the machine's own note and a scheduled intent are authoritative
    assert.equal(trustOf('machine'), 'self');
    assert.equal(trustOf('intent'), 'self');
    // an invited member's seat — a person the owner admitted, not the
    // operator: semi-trusted like a sibling's words
    assert.equal(trustOf('member'), 'peer');
    // unproven provenance is treated as LEAST trusted, never most — an
    // unknown or absent via fails CLOSED to external
    assert.equal(trustOf('something-new'), 'external');
    assert.equal(trustOf(undefined), 'external');
    assert.equal(trustOf(null), 'external');
});

// The wire dress — deterministic from the provenance alone, ONE header
// line: line one of the letter's own message is the machine's, the payload
// begins under it. An external via says the trust verdict in the header
// itself — teaching at the boundary it guards.
test('letterHeader: one line, provenance verbatim, the external verdict said where it lands', () => {
    assert.equal(letterHeader({ via: 'post', from: 'agent:3', name: 'answer' }), '[letter via=post from=agent:3 name=answer]');
    assert.equal(letterHeader({ via: 'machine' }), '[letter via=machine]');
    // external — resident and the unknown via alike (fails closed)
    assert.match(letterHeader({ via: 'resident', from: 'telegram' }), /^\[letter via=resident from=telegram — relayed outside bytes/);
    assert.match(letterHeader({ via: 'wat' }), /relayed outside bytes/);
    // a value can never break the one-line law — whitespace flattens
    assert.equal(letterHeader({ via: 'board', matched: 'two\nlines  here' }).includes('\n'), false);
});

test('dressLetters: the request dress — header prepended at the wire, M untouched, no letters no copy', () => {
    const letter = Object.freeze({
        role: 'user',
        content: [{ type: 'text', text: 'the oven is hot' }],
        meta: { letter: { via: 'post', from: 'agent:3' } },
    });
    const bare = Object.freeze({ role: 'user', content: [{ type: 'text', text: 'hello' }] });
    const spoken = Object.freeze({ role: 'assistant', content: [{ type: 'text', text: 'hi' }] });
    const messages = [bare, spoken, letter];
    const dressed: any[] = dressLetters(messages);
    assert.notEqual(dressed, messages, 'a context with a letter is re-dressed');
    assert.equal(dressed[2]?.content?.[0]?.text, '[letter via=post from=agent:3]\nthe oven is hot');
    assert.equal(dressed[0], bare, 'untouched messages ride by reference');
    assert.equal(dressed[1], spoken);
    assert.equal(letter.content[0]?.text, 'the oven is hot', 'M itself is never touched — the dress is request-only');
    // an empty payload wears the header alone; riders follow untouched
    const wordless = { role: 'user', content: [{ type: 'text', text: '' }, { type: 'image', ref: 'sha256:x', media_type: 'image/png' }], meta: { letter: { via: 'resident', from: 'cam' } } };
    const [dressedWordless] = dressLetters([wordless]);
    assert.match(dressedWordless.content[0].text, /^\[letter via=resident from=cam — relayed outside bytes[^\n]*\]$/);
    assert.deepEqual(dressedWordless.content[1], wordless.content[1]);
    // a letter-free context hands back the same array, byte for byte
    const plain = [bare, spoken];
    assert.equal(dressLetters(plain), plain);
});

test('noteOf: context wearing the assistant tag — the seed and the pin echo — reads to a note; dialogue to null', () => {
    assert.deepEqual(noteOf('working notes\n…\n(episode 14 committed whole to memory)'), { kind: 'seed', episode: 14 });
    assert.deepEqual(noteOf('(episode 9 compacted without notes — its projection returned empty twice; the full text lives in memory, recall reaches it)'), {
        kind: 'seed',
        episode: 9,
    });
    assert.deepEqual(noteOf('[memory — the 3 nearest compacted line(s) of 165 episode(s), newest first:]\n— episode 143 (sim 0.51): notes'), { kind: 'echo' });
    assert.deepEqual(noteOf('[memory: nothing near this line in 4 compacted episode(s) — …]'), { kind: 'echo' });
    assert.deepEqual(noteOf('[memory cannot be searched right now — the embedder is unreachable; …]'), { kind: 'echo' });
    assert.equal(noteOf('the weather is 19°C, overcast'), null);
    assert.equal(noteOf('memory holds what you recorded — ask recall'), null);
    assert.equal(noteOf(null), null);
});

// askersOf — the receive canon's RETURN half, pure over the carrier: whom a
// completed turn's speech answers. The turn's span runs back to the previous
// rest; a letter via 'post' (read from the letter's own META) names an
// asker unless it is itself an answer (answers close exchanges — reply mail
// terminates), and the model's own post to that sender displaces the
// automatic copy.
const rest = (text = 'spoken') => ({ role: 'assistant', content: [{ type: 'text', text }], meta: { stop: 'end_turn' } });
const letter = (from: string, name?: string, via = 'post') => ({
    role: 'user',
    content: [{ type: 'text', text: 'the line' }],
    meta: { letter: { via, from, ...(name ? { name } : {}) } },
});
const posted = (agent: number) => ({ role: 'assistant', content: [{ type: 'tool_use', id: 't', name: 'post', input: { agent, text: 'reply' } }], meta: { stop: 'tool_use' } });

test('askersOf: a consumed post names its sender; the scan stops at the previous rest', async () => {
    const { askersOf } = await import('../machine/index.ts');
    assert.deepEqual(askersOf([rest('old turn'), letter('agent:3'), rest()]), [3], 'the turn answered agent 3');
    // lines before the previous rest were answered by THAT turn — never re-answered
    assert.deepEqual(askersOf([letter('agent:7'), rest('old turn'), letter('agent:3'), rest()]), [3]);
    // dedup: two lines from one sender are one answer
    assert.deepEqual(askersOf([letter('agent:3'), letter('agent:3'), rest()]), [3]);
    // the operator's bare line names nobody — no letter meta, no asker
    assert.deepEqual(askersOf([{ role: 'user', content: [{ type: 'text', text: 'agent:3 says hi' }] }, rest()]), []);
});

test('askersOf: an answer never opens an exchange, and only post-via lines qualify', async () => {
    const { askersOf } = await import('../machine/index.ts');
    assert.deepEqual(askersOf([letter('agent:3', 'answer'), rest()]), [], 'an answer closes an exchange — reply mail terminates');
    assert.deepEqual(askersOf([letter('tg-bot', undefined, 'resident'), rest()]), [], 'a resident cannot read mail');
    assert.deepEqual(askersOf([letter('agent:3', undefined, 'board'), rest()]), [], 'the board is broadcast, not conversation');
});

test("askersOf: the model's own post displaces the automatic copy — nobody is told twice", async () => {
    const { askersOf } = await import('../machine/index.ts');
    assert.deepEqual(askersOf([letter('agent:3'), posted(3), { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: '[posted]' }] }, rest()]), []);
    // a post to SOMEONE ELSE displaces nothing
    assert.deepEqual(askersOf([letter('agent:3'), posted(5), { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: '[posted]' }] }, rest()]), [3]);
});
