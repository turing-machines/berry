import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { skillId, compactKey, spanKey, PROJECTION_ID } from '../machine/index.ts';

// The derivation keys (CANON §4) — a compaction's full key is DECLARED
// before its burst, and a key has ONE byte-form ever (core/std
// canonical): the realisation table and the adopt index dereference by
// these exact bytes across the power boundary. This file pins the
// byte-forms so an accidental re-ordering or re-spelling reddens here,
// not silently as a cache that stopped hitting.

test('compactKey: one byte-form — sorted keys, no whitespace, seqs verbatim', () => {
    assert.equal(compactKey('compact/1', 'm1', [4, 5, 6]), '{"model":"m1","seqs":[4,5,6],"skill":"compact/1"}');
    // the SYSTEM digest is the fourth coordinate; absent reads as the
    // old key form (§10 growth) — old journal rows keep realising under
    // the key they declared
    assert.equal(compactKey('compact/1', 'm1', [4, 5, 6], 'sys-digest'), '{"model":"m1","seqs":[4,5,6],"skill":"compact/1","system":"sys-digest"}');
    assert.equal(compactKey('compact/1', 'm1', [4, 5, 6], null), compactKey('compact/1', 'm1', [4, 5, 6]));
    assert.equal(compactKey('compact/1', 'm1', null), '{"model":"m1","seqs":[],"skill":"compact/1"}');
});

test('spanKey: prose case/whitespace never fork a span — the digest reads the normalized text', () => {
    const a = spanKey('compact/1', 'm1', [{ role: 'user', content: 'Remember   The GATE code 7712' }]);
    const b = spanKey('compact/1', 'm1', [{ role: 'user', content: 'remember the gate code 7712' }]);
    assert.equal(a, b);
    const parsed = JSON.parse(a);
    assert.deepEqual(Object.keys(parsed), ['model', 'skill', 'span']); // canonical order
    assert.match(parsed.span, /^[0-9a-f]{64}$/); // the whole span, digested
});

test('spanKey: tool traffic is identity — two spans differing only in a call are two worlds', () => {
    const call = (input: any) => [{ role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'exec', input }] }];
    const a = spanKey('compact/1', 'm1', call({ command: 'ls' }));
    const b = spanKey('compact/1', 'm1', call({ command: 'rm -rf /' }));
    assert.notEqual(a, b);
    // and the (skill, model, system) world is part of the key
    assert.notEqual(spanKey('compact/1', 'm1', call({})), spanKey('compact/1', 'm2', call({})));
    assert.notEqual(spanKey('compact/1', 'm1', call({})), spanKey('compact/1', 'm1', call({}), 'sys'));
});

test('skillId: the running text speaks its own ledger; a dangling binding degrades to the shipped identity', () => {
    const ctx = (body: string | null, version = 1) => ({
        registry: { lookup: (name: string) => (name === 'compact' ? { name, version } : null) },
        resolve: () => body,
    });
    // a head that declares an identity is that identity
    const declared = '---\nmetadata:\n  identity: compact/9\n---\nProject the departing prefix.';
    assert.equal(skillId(ctx(declared) as any), 'compact/9');
    // a head that declares none is identified by its content digest — a
    // digest cannot be forgotten to bump (§4)
    const bare = 'Project the departing prefix, past tense.';
    assert.equal(skillId(ctx(bare) as any), `compact#${createHash('sha256').update(bare).digest('hex').slice(0, 12)}`);
    // a runtime rebind is a different skill and says so by version
    assert.equal(skillId(ctx(bare, 3) as any), 'compact@v3');
    // a dangling binding degrades to the shipped projection's own ledger
    assert.equal(skillId(ctx(null) as any), PROJECTION_ID);
});
