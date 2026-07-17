import test from 'node:test';
import assert from 'node:assert/strict';
import { nameProfile, parsePin, scopeOf, wearsServer, onWire, danglingText } from '../machine/index.ts';
import { Registry } from '../core/registry/index.ts';

// The name facets (machine/names.ts) — ONE computation of everything a
// name can be at once (view, bridge, resident, binding), the kit as the
// one source of what a wire wears, and the one dangling sentence. Every
// door leans on these derivations; this file pins them as units.

const helperHead = '---\ntools:\n  - srv/ping\n  - note\n---\nYou are helper.';
const noteBody = '---\ninputSchema: {"type":"object"}\n---\n#!/bin/sh\necho hi';
const wildHead = '---\ntools:\n  - srv/*\n---\nYou hear everything srv speaks.';

const stand = () => {
    const registry = new Registry();
    registry.bind('helper');
    registry.bind('wild');
    registry.bind('note');
    const bodies: Record<string, string> = { helper: helperHead, wild: wildHead, note: noteBody };
    return {
        registry,
        resolve: (binding: any) => bodies[binding.name] ?? null,
        bridge: (name: string) => (name === 'srv/ping' ? { name } : null),
        residents: new Map([['srv', { tools: [{ name: 'ping' }] }]]),
    };
};

test('parsePin: the citation form "name@vN" is the operand form — one parser', () => {
    assert.deepEqual(parsePin('skill@v3'), { base: 'skill', version: 3 });
    assert.deepEqual(parsePin('plain'), { base: 'plain', version: null });
    assert.deepEqual(parsePin('a@v'), { base: 'a@v', version: null }); // not a pin — no digits
    assert.deepEqual(parsePin('@v2'), { base: '@v2', version: null }); // a pin needs a name before it
});

test('danglingText: the one sentence, cure per plane — and the cure is mortal (§16)', () => {
    const dressed = { policy: {} } as any; // CURES defaults on
    const content = danglingText(dressed, 'vol/readme.md', { blob: 'sha256:abc', seq: null });
    assert.match(content, /content plane \(sha256:abc\)/);
    assert.match(content, /acquire the volume again/);
    const carrier = danglingText(dressed, 'note@v2', { seq: 41 });
    assert.match(carrier, /trajectory seq 41/);
    assert.match(carrier, /record the name again/);
    // the bare machine keeps the cause whole and drops the recipe
    const bare = danglingText({ policy: { CURES: 0 } } as any, 'note@v2', { seq: 41 });
    assert.match(bare, /trajectory seq 41, and no carrier holds it — the body was lost with its carrier$/);
});

test('nameProfile: every facet computed once — view, bridge, resident, binding', () => {
    const ctx = stand();
    const view = nameProfile(ctx as any, '/registry');
    assert.equal(view.view, true);
    assert.equal(view.binding, null); // '/' is outside the bindable namespace by construction
    const bridged = nameProfile(ctx as any, 'srv/ping');
    assert.ok(bridged.bridge !== null);
    assert.equal(bridged.server, 'srv');
    assert.ok(bridged.resident !== null);
    const bound = nameProfile(ctx as any, 'note');
    assert.ok(bound.binding !== null);
    assert.equal(bound.bridge, null);
    assert.equal(nameProfile(ctx as any, '').named, false);
});

test('scopeOf: the kit is the prompt head, read live — no kit key means the bare machine', () => {
    const ctx = stand();
    assert.deepEqual(scopeOf(ctx as any, { system: 'helper' }), ['srv/ping', 'note']);
    assert.equal(scopeOf(ctx as any, { system: 'note' }), null); // a head without tools: scoped to nothing extra
    assert.equal(scopeOf(ctx as any, { system: 'ghost' }), null); // an unbound system has no kit
});

test('wearsServer: any server/tool line makes the agent that server\'s client — the ears follow the kit', () => {
    const ctx = stand();
    assert.equal(wearsServer(ctx as any, { system: 'helper' }, 'srv'), true);
    assert.equal(wearsServer(ctx as any, { system: 'helper' }, 'other'), false);
    assert.equal(wearsServer(ctx as any, { system: 'wild' }, 'srv'), true); // 'srv/*' wears the whole server
});

test('onWire: worn AND standing — the kit lists it and the carrier holds it', () => {
    const ctx = stand();
    assert.equal(onWire(ctx as any, { system: 'helper' }, 'srv/ping'), true);
    assert.equal(onWire(ctx as any, { system: 'helper' }, 'srv/pong'), false); // worn by no tool the server holds
    assert.equal(onWire(ctx as any, { system: 'wild' }, 'srv/ping'), true); // the wildcard covers it
    assert.equal(onWire(ctx as any, { system: 'helper' }, 'note'), true); // a record whose head declares a tool
    assert.equal(onWire(ctx as any, { system: 'note' }, 'srv/ping'), false); // kit-less: nothing promoted rides
});
