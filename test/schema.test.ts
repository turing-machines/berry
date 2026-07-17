import test from 'node:test';
import assert from 'node:assert/strict';
import { conform, coerce, kindOf } from '../core/schema/index.ts';

// core/schema — the contract reflex. Two properties under test, and the
// second is the load-bearing one:
//   1. a PROVABLE mismatch is named, at its exact path;
//   2. what the module cannot prove PASSES (fail-open) — the server is
//      the final judge of its own inputs, and a valid call must never
//      be refused over a keyword this subset does not speak.

test('kindOf speaks the schema vocabulary — integer is a kind, number subsumes it', () => {
    assert.equal(kindOf(null), 'null');
    assert.equal(kindOf([1]), 'array');
    assert.equal(kindOf(3), 'integer');
    assert.equal(kindOf(3.5), 'number');
    assert.equal(kindOf('x'), 'string');
    assert.equal(kindOf(true), 'boolean');
    assert.equal(kindOf({}), 'object');
    assert.deepEqual(conform(3, { type: 'number' }), []); // integer conforms to number
    assert.equal(conform(3.5, { type: 'integer' }).length, 1); // never the reverse
});

test('the MCP shape: required, typed properties, exact paths', () => {
    const schema = {
        type: 'object',
        required: ['file', 'chat'],
        properties: {
            file: { type: 'string' },
            chat: { type: 'integer' },
            caption: { type: 'string' },
        },
    };
    assert.deepEqual(conform({ file: '/a.mp3', chat: 5 }, schema), []);
    const faults = conform({ chat: 'five', caption: 7 }, schema);
    assert.ok(faults.some(f => f === 'input.file: required but absent'));
    assert.ok(faults.some(f => f.startsWith('input.chat: expected integer, got string')));
    assert.ok(faults.some(f => f.startsWith('input.caption: expected string, got integer')));
});

test('nesting: objects in arrays in objects, each fault at its coordinate', () => {
    const schema = {
        type: 'object',
        properties: {
            items: { type: 'array', items: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } } },
        },
    };
    assert.deepEqual(conform({ items: [{ id: 'a' }, { id: 'b' }] }, schema), []);
    const faults = conform({ items: [{ id: 'a' }, { id: 2 }, {}] }, schema);
    assert.ok(faults.some(f => f.startsWith('input.items[1].id: expected string, got integer')));
    assert.ok(faults.some(f => f === 'input.items[2].id: required but absent'));
});

test('enum, const, and a type union', () => {
    assert.deepEqual(conform('mp3', { enum: ['mp3', 'wav'] }), []);
    assert.equal(conform('ogg', { enum: ['mp3', 'wav'] }).length, 1);
    assert.deepEqual(conform(2, { const: 2 }), []);
    assert.equal(conform(3, { const: 2 }).length, 1);
    assert.deepEqual(conform(null, { type: ['string', 'null'] }), []);
    assert.equal(conform(4, { type: ['string', 'null'] }).length, 1);
});

test('a closed schema names the stray key; an open one passes it (the note, not the wall, owns that case)', () => {
    const closed = { type: 'object', properties: { a: { type: 'string' } }, additionalProperties: false };
    const open = { type: 'object', properties: { a: { type: 'string' } } };
    assert.ok(conform({ a: 'x', b: 1 }, closed).some(f => f.startsWith('input.b: not declared')));
    assert.deepEqual(conform({ a: 'x', b: 1 }, open), []);
    // additionalProperties as a schema conforms the extras against it
    const typedExtras = { type: 'object', additionalProperties: { type: 'string' } };
    assert.deepEqual(conform({ any: 'x' }, typedExtras), []);
    assert.equal(conform({ any: 1 }, typedExtras).length, 1);
});

test('anyOf/oneOf read as any-match; allOf concatenates', () => {
    const either = { anyOf: [{ type: 'string' }, { type: 'integer' }] };
    assert.deepEqual(conform('x', either), []);
    assert.deepEqual(conform(2, either), []);
    assert.equal(conform(true, either).length, 1);
    const one = { oneOf: [{ type: 'string' }, { type: 'integer' }] };
    assert.deepEqual(conform(2, one), []); // oneOf deliberately reads as anyOf — fail-open
    const both = { allOf: [{ type: 'object', required: ['a'] }, { type: 'object', required: ['b'] }] };
    assert.equal(conform({}, both).length, 2);
});

test('coerce: unambiguous scalars re-read toward the declared type — exact or nothing', () => {
    // the measured case: n:"6" against a declared number
    assert.equal(coerce('6', { type: 'number' }), 6);
    assert.equal(coerce('6', { type: 'integer' }), 6);
    assert.equal(coerce('-2.5e3', { type: 'number' }), -2500);
    assert.equal(coerce('true', { type: 'boolean' }), true);
    assert.equal(coerce(42, { type: 'string' }), '42');
    assert.equal(coerce(false, { type: 'string' }), 'false');
    // exact or nothing: no eager Number() readings, no lossy narrowing
    assert.equal(coerce('6.5', { type: 'integer' }), '6.5'); // integers do not swallow fractions
    assert.equal(coerce('six', { type: 'number' }), 'six');
    assert.equal(coerce('0x10', { type: 'number' }), '0x10');
    assert.equal(coerce('', { type: 'number' }), ''); // Number('') is 0 — never that eager
    assert.equal(coerce('Infinity', { type: 'number' }), 'Infinity');
    assert.equal(coerce('True', { type: 'boolean' }), 'True'); // JSON spells it lowercase
    assert.deepEqual(coerce([1], { type: 'string' }), [1]); // structures have no scalar reading
});

test('coerce: normalizes INSIDE declared shapes, identity when nothing moves', () => {
    const schema = {
        type: 'object',
        properties: {
            n: { type: 'number' },
            tags: { type: 'array', items: { type: 'string' } },
            nested: { type: 'object', properties: { deep: { type: 'boolean' } } },
        },
    };
    assert.deepEqual(coerce({ n: '6', tags: [1, 'x'], nested: { deep: 'true' } }, schema), {
        n: 6,
        tags: ['1', 'x'],
        nested: { deep: true },
    });
    // already-typed input returns the SAME reference — the common path is free
    const typed = { n: 6, tags: ['a'], nested: { deep: true } };
    assert.equal(coerce(typed, schema), typed);
    // undeclared keys ride untouched (the note, not the wall, owns them)
    assert.deepEqual(coerce({ extra: '6' }, schema), { extra: '6' });
});

test('coerce: unions — a conforming value is never touched, else the first readable branch wins', () => {
    assert.equal(coerce(null, { type: ['string', 'null'] }), null);
    assert.equal(coerce('x', { anyOf: [{ type: 'number' }, { type: 'string' }] }), 'x');
    assert.equal(coerce('6', { anyOf: [{ type: 'number' }, { type: 'boolean' }] }), 6);
    // what no branch reads stays as given — conform names the mismatch
    assert.equal(coerce('six', { anyOf: [{ type: 'number' }, { type: 'boolean' }] }), 'six');
    // fail-open shapes pass through whole
    assert.equal(coerce('6', { $ref: '#/x' }), '6');
    assert.equal(coerce('6', true), '6');
    assert.equal(coerce('6', undefined), '6');
});

test('coerce then conform: the composed reflex ends in zero faults', () => {
    const schema = { type: 'object', required: ['query'], properties: { query: { type: 'string' }, n: { type: 'number' }, topic: { type: 'string' } } };
    const sent = coerce({ query: 'Достоевский о страдании', n: '6', topic: 'general' }, schema);
    assert.deepEqual(conform(sent, schema), []);
    assert.equal((sent as any).n, 6);
});

test('FAIL-OPEN: what the subset does not speak, passes — the server adjudicates', () => {
    // unimplemented keywords carry no refusal
    assert.deepEqual(conform('anything', { type: 'string', format: 'uri', pattern: '^https://', minLength: 99 }), []);
    // $ref is unresolved indirection — pass whole
    assert.deepEqual(conform({ x: 1 }, { $ref: '#/definitions/thing' }), []);
    // boolean and degenerate schemas
    assert.deepEqual(conform({ x: 1 }, true), []);
    assert.deepEqual(conform({ x: 1 }, undefined), []);
    assert.deepEqual(conform({ x: 1 }, null), []);
    assert.equal(conform({ x: 1 }, false).length, 1); // false accepts nothing — that IS provable
    // tuple-form items (an array) is outside the subset — pass
    assert.deepEqual(conform([1, 'x'], { type: 'array', items: [{ type: 'string' }] as any }), []);
});
