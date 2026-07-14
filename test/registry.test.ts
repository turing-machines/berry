import test from 'node:test';
import assert from 'node:assert/strict';
import { Registry, NAME_RULE, BUILTINS, isCode, afterHead, asks, bindBody } from '../core/registry/index.ts';

test('bind versions forward; lookup returns latest or a pin', () => {
    const registry = new Registry();
    const v1 = registry.bind('skill', { seq: 7 });
    const v2 = registry.bind('skill', { seq: 19 });
    assert.equal(v1.version, 1);
    assert.equal(v2.version, 2);
    assert.equal(v1.seq, 7);
    assert.equal(v2.seq, 19); // a rebind moves the pointer; the old coordinate stays dereferencable via the pin
    assert.equal(registry.lookup('skill'), v2);
    assert.equal(registry.lookup('skill', 1), v1);
    assert.equal(registry.lookup('skill', 3), null);
    assert.equal(registry.lookup('ghost'), null);
    assert.equal(registry.count, 2); // the binding log, not the table
    assert.deepEqual(registry.names, ['skill']);
});

test('a blob binding points at the content plane: ref plus media type, seq null', () => {
    const registry = new Registry();
    const binding = registry.bind('logo', { blob: 'sha256:' + 'a'.repeat(64), media_type: 'image/png' });
    assert.equal(binding.seq, null);
    assert.equal(binding.blob, 'sha256:' + 'a'.repeat(64));
    assert.equal(binding.media_type, 'image/png');
    // rebinding the same name with a text body moves the pointer back
    // to the positional plane — one name, one current coordinate
    const v2 = registry.bind('logo', { seq: 9 });
    assert.equal(v2.version, 2);
    assert.equal(v2.blob, undefined);
});

test('boot bindings precede the trajectory: seq null', () => {
    const registry = new Registry();
    const binding = registry.bind('init');
    assert.equal(binding.seq, null);
    assert.throws(() => {
        (binding as any).version = 99; // bindings are frozen pointers
    }, TypeError);
});

test('NAME_RULE: the Agent Skills name law, whole', () => {
    assert.equal(NAME_RULE.test('haiku-mode'), true);
    assert.equal(NAME_RULE.test('a'), true);
    assert.equal(NAME_RULE.test('9lives'), true); // the standard allows a digit start
    assert.equal(NAME_RULE.test('3d-print'), true);
    assert.equal(NAME_RULE.test('a'.repeat(64)), true);
    assert.equal(NAME_RULE.test('CamelCase'), false);
    assert.equal(NAME_RULE.test('-lead'), false);
    assert.equal(NAME_RULE.test('ends-'), false); // never trailing
    assert.equal(NAME_RULE.test('pdf--processing'), false); // never doubled
    assert.equal(NAME_RULE.test('a'.repeat(65)), false);
    assert.equal(NAME_RULE.test(''), false);
});

test('BUILTINS hold only the legacy archaeology names — the LIVE set is derived at the doors, never restated here', () => {
    // core keeps only the dead wire names an archive may replay; the live
    // reservation reads the door table itself (machine/tools.ts reservedName)
    for (const name of ['bind', 'load', 'unbind', 'call', 'daemon']) assert.equal(BUILTINS.has(name), true);
    for (const name of ['recall', 'spawn', 'connect', 'exec', 'percept', 'compact']) assert.equal(BUILTINS.has(name), false);
});

test('isCode: dispatch-by-content via the shebang, read below the optional declaration head', () => {
    assert.equal(isCode('#!/usr/bin/env node\nconsole.log(1)'), true);
    assert.equal(isCode('plain skill text'), false);
    // the frontmatter head joins the kind law — the kind is the
    // body's below it, and afterHead is what every exec point runs
    assert.equal(isCode('---\ndescription: d\n---\n#!/bin/sh\necho hi'), true);
    assert.equal(isCode('---\ndescription: d\n---\nplain text below a head'), false);
    assert.equal(afterHead('---\ndescription: d\n---\n#!/bin/sh\necho hi'), '#!/bin/sh\necho hi');
    assert.equal(afterHead('no head at all'), 'no head at all');
    // a fence that never closes is no head — the whole record is the body
    assert.equal(afterHead('---\ndescription: dangling'), '---\ndescription: dangling');
    // below a head the body begins at the first NON-EMPTY line — an
    // author's blank line under the fence is spacing, not program
    assert.equal(isCode('---\ndescription: d\n---\n\n#!/bin/sh\necho hi'), true);
    assert.equal(afterHead('---\ndescription: d\n---\n\n\n#!/bin/sh'), '#!/bin/sh');
    // a HEADLESS body keeps the byte-0 law — a leading blank stays text
    assert.equal(isCode('\n#!/bin/sh'), false);
});

test('asks: every tool_use of the burst, in emission order', () => {
    const message = {
        content: [
            { type: 'text', text: 'thinking…' },
            { type: 'tool_use', id: 'a', name: 'bind', input: {} },
            { type: 'tool_use', id: 'b', name: 'load', input: {} },
        ],
    };
    assert.deepEqual(
        asks(message).map((b: any) => b.id),
        ['a', 'b'],
    );
});

test('bindBody: `use` dereferences the exact block; use-less falls to the first match (the old dialect)', () => {
    // A burst that writes one name twice: each bind addresses its OWN
    // tool_use block (`use`), so both versions dereference exactly. A
    // use-less binding is the old dialect — archives written under the
    // one-write-per-round wall — where the first match IS the write the
    // wall admitted: the aging reader, correct for the bytes it reads.
    const message = {
        role: 'assistant',
        content: [
            { type: 'tool_use', id: '1', name: 'bind', input: { name: 'x', body: 'first' } },
            { type: 'tool_use', id: '2', name: 'bind', input: { name: 'y', body: 'other' } },
            { type: 'tool_use', id: '3', name: 'bind', input: { name: 'x', body: 'second' } },
        ],
    };
    assert.equal(bindBody(message, 'x', null, '1'), 'first');
    assert.equal(bindBody(message, 'x', null, '3'), 'second', 'the sharper address reaches the later write');
    assert.equal(bindBody(message, 'x'), 'first', 'use-less: the old dialect reads the first match');
    assert.equal(bindBody(message, 'y'), 'other');
    assert.equal(bindBody(message, 'z'), null);
    assert.equal(bindBody({ role: 'user', content: 'plain text' }, 'x'), null);
});

test('bindBody: the pre-derivation edit dialect resolves — the aging reader lives as long as the bytes (§10)', () => {
    // Archives of the pre-derivation edit dialect bind the
    // pointer at the RESULT message: a tool_result opening with the
    // machine's "[edited name…]" header, the merged body verbatim after
    // it. That prose is the body's ONE home in those bytes — deleting
    // the parser with its writer leaves every archived edit head
    // DANGLING over an intact WAL (§10).
    const body = '# Her default TTS voice\n# reference_id = d61694f4\n';
    const carrier = {
        role: 'user',
        content: [
            {
                type: 'tool_result',
                tool_use_id: 'call_1',
                content: `[edited her-voice@v2 — replaced 1 occurrence; the body below is the new version, what lookup("her-voice") now answers.]\n${body}`,
            },
        ],
    };
    assert.equal(bindBody(carrier, 'her-voice'), body);
    // The version-less header variant (also on live archives).
    const bare = {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'call_2', content: '[edited web-fetch — replaced 1 occurrence; …]\n#!node\nfetch' }],
    };
    assert.equal(bindBody(bare, 'web-fetch'), '#!node\nfetch');
    // The name boundary holds: "web" never claims "web-fetch"'s carrier.
    assert.equal(bindBody(bare, 'web'), null);
    // Gated to use-less bindings: a sharp address never falls to prose.
    assert.equal(bindBody(carrier, 'her-voice', null, 'call_9'), null);
});

test('unbind: a tombstone retires the name; the data plane is untouched', () => {
    const registry = new Registry();
    const v1 = registry.bind('tool', { seq: 5 });
    const v2 = registry.bind('tool', { seq: 11 });
    const tomb = registry.unbind('tool');
    assert.equal(tomb!.tombstone, true);
    assert.equal(tomb!.version, null); // a tombstone consumes no version number
    assert.equal(registry.lookup('tool'), null); // the name no longer resolves...
    assert.equal(registry.lookup('tool', 1), v1); // ...but every pin still answers
    assert.equal(registry.lookup('tool', 2), v2);
    assert.deepEqual(registry.names, []); // gone from the listing
    assert.equal(registry.count, 3); // the log only ever grows
    assert.equal(registry.unbind('tool'), null); // retiring the retired is a no-op
    assert.equal(registry.unbind('ghost'), null); // as is retiring the unborn
});

test('rebinding a retired name continues the version line — no pin ever collides', () => {
    const registry = new Registry();
    registry.bind('tool', { seq: 5 });
    registry.bind('tool', { seq: 11 });
    registry.unbind('tool');
    const reborn = registry.bind('tool', { seq: 42 });
    assert.equal(reborn.version, 3); // v3 after a tombstoned v2, never a second v1
    assert.equal(registry.lookup('tool'), reborn);
    assert.equal(registry.lookup('tool', 1).seq, 5); // the old pin still names the old body
});

test('unbind is a reserved legacy name', () => {
    assert.ok(BUILTINS.has('unbind'));
});

test('bindBody dereferences both wire names: record (current) and bind (archived)', () => {
    const recorded = {
        role: 'assistant',
        content: [{ type: 'tool_use', id: 'r1', name: 'record', input: { name: 'skill', body: 'new world' } }],
    };
    const archived = {
        role: 'assistant',
        content: [{ type: 'tool_use', id: 'b1', name: 'bind', input: { name: 'skill', body: 'old world' } }],
    };
    assert.equal(bindBody(recorded, 'skill'), 'new world');
    assert.equal(bindBody(archived, 'skill'), 'old world'); // archives replay forever
});
