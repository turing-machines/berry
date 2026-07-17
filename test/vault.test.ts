import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openVaults } from '../adapters/secret/index.ts';

process.env.MODEL = 'stub';
process.env.EMBED_URL = 'stub';

const { serve } = await import('../actors/index.ts');
const { Metrics } = await import('../core/metrics/index.ts');

// The per-principal vaults — the owner axis over the keyring port
// (adapters/secret/vaults.js) and its doors on the server. The law
// under test: every principal manages exactly their own vault; the
// wire's intake seals a pasted NAME=value and quarantines a bare
// credential BEFORE the line becomes machine state; values are
// write-only over the wire.

const freshVaults = async () => openVaults({ dir: await mkdtemp(join(tmpdir(), 'ratchet-vaults-')), passphrase: 'correct horse' });

test('vaults: seal/forget are principal-scoped; the ring unions every vault live', async () => {
    const vaults = await freshVaults();
    vaults.seal('alice', 'ALPHA', 'a-value');
    vaults.seal('bob', 'BETA', 'b-value');
    assert.deepEqual([...vaults.names('alice')], ['ALPHA']); // bob's name is not alice's
    assert.deepEqual([...vaults.names('bob')], ['BETA']);
    assert.deepEqual([...vaults.ring.names].sort(), ['ALPHA', 'BETA']); // the exec-side union sees both
    assert.equal(await vaults.ring.get('ALPHA'), 'a-value');
    assert.equal(await vaults.ring.get('NOWHERE'), undefined);
    vaults.forget('alice', 'ALPHA');
    assert.deepEqual([...vaults.names('alice')], []);
    assert.throws(() => vaults.seal('alice', 'lower', 'x'), /UPPER_SNAKE/);
    assert.throws(() => vaults.seal('..', 'ALPHA', 'x'), /cannot name a vault/); // a principal never walks the path
});

test('vaults: quarantine mints ids, adopt seals under a name, discard forgets unsealed', async () => {
    const vaults = await freshVaults();
    const first = vaults.quarantine('alice', 'sk-proj-abcdefghijklmnop1234');
    assert.equal(first.id, 'Q1');
    assert.equal(first.hint, '…1234');
    const second = vaults.quarantine('alice', 'another-bare-credential-value');
    assert.equal(second.id, 'Q2'); // monotonic over the directory
    assert.deepEqual(await vaults.quarantined('alice'), [
        { id: 'Q1', hint: '…1234' },
        { id: 'Q2', hint: '…alue' },
    ]);
    assert.deepEqual(await vaults.quarantined('bob'), []); // scoped like everything else
    await vaults.adopt('alice', 'Q1', 'OPENAI_KEY');
    assert.deepEqual([...vaults.names('alice')], ['OPENAI_KEY']);
    assert.equal(await vaults.ring.get('OPENAI_KEY'), 'sk-proj-abcdefghijklmnop1234');
    assert.deepEqual(await vaults.quarantined('alice'), [{ id: 'Q2', hint: '…alue' }]); // adopted leaves the room
    await assert.rejects(() => vaults.adopt('alice', 'Q1', 'AGAIN'), /nothing quarantined/);
    vaults.discard('alice', 'Q2');
    assert.deepEqual(await vaults.quarantined('alice'), []);
});

test('vaults: intake seals NAME=value, quarantines the shapeless bare, and rewrites the line', async () => {
    const vaults = await freshVaults();
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abcdef123456';
    const taken = vaults.intake('alice', `use TAVILY_API_KEY=tvly-dev-EXAMPLEexampleEXAMPLEexample1234 and also ${jwt}`);
    assert.deepEqual(taken.sealed, ['TAVILY_API_KEY']);
    assert.deepEqual(taken.quarantined, [{ id: 'Q1', hint: '…3456' }]); // a JWT names no service — quarantine
    assert.ok(!taken.text.includes('tvly-dev-')); // no value survives into machine state
    assert.ok(!taken.text.includes('eyJhbGci'));
    assert.match(taken.text, /sealed to the keyring as TAVILY_API_KEY/);
    assert.match(taken.text, /quarantined as Q1/);
    // the markers are DIRECTIVES, not descriptions: sealed says "act"
    // (provisioning complete, proceed), quarantined says "wait" (a human
    // names it) — the distinction a dithering agent needs read off the line
    assert.match(taken.text, /Provisioning is COMPLETE[\s\S]*use \$TAVILY_API_KEY and proceed/);
    assert.match(taken.text, /WAITS on a human/);
    assert.equal(await vaults.ring.get('TAVILY_API_KEY'), 'tvly-dev-EXAMPLEexampleEXAMPLEexample1234');
    // a bare paste whose shape names its service seals under the name a
    // human would write — and the ring projects it the same instant:
    // the sealed marker's "COMPLETE" is mechanism, never hope
    const tg = '8012345678:AAEexampleExampleExampleExample123';
    const bare = vaults.intake('alice', `Use this token to access the HTTP API:\n${tg}`);
    assert.deepEqual(bare.sealed, ['TELEGRAM_BOT_TOKEN']);
    assert.match(bare.text, /sealed to the keyring as TELEGRAM_BOT_TOKEN/);
    assert.ok([...vaults.ring.names].includes('TELEGRAM_BOT_TOKEN'));
    assert.equal(await vaults.ring.get('TELEGRAM_BOT_TOKEN'), tg);
    // a clean line passes untouched — same reference, no copies made
    const clean = vaults.intake('alice', 'no credentials here at all');
    assert.equal(clean.text, 'no credentials here at all');
    assert.deepEqual(clean.sealed, []);
});

test('the vault doors: intake at /input, member-scoped manage, values write-only', async () => {
    const vaults = await freshVaults();
    const spoken: any[] = [];
    const session = { send: (line: any) => spoken.push(line), stream: () => () => {}, stats: () => ({}) };
    const server = await serve({
        session,
        metrics: new Metrics(),
        tokens: ['root-tok', 'alice-tok=alice', 'bob-tok=bob'],
        vaults,
        port: 0,
    });
    const base = `http://127.0.0.1:${server.address().port}`;
    const as = (token: any) => ({ authorization: `Bearer ${token}`, 'content-type': 'application/json' });
    try {
        // a pasted credential never reaches the journal: the door answers
        // what it caught, and the machine receives the rewritten line
        let res = await fetch(`${base}/input`, {
            method: 'POST',
            headers: as('alice-tok'),
            body: JSON.stringify({ text: 'TAVILY_API_KEY=tvly-dev-EXAMPLEexampleEXAMPLEexample1234 please use it' }),
        });
        assert.equal(res.status, 202);
        assert.deepEqual(((await res.json()) as any).sealed, ['TAVILY_API_KEY']);
        assert.ok(!spoken[0].includes('tvly-dev-'));
        assert.match(spoken[0], /sealed to the keyring as TAVILY_API_KEY/);
        // the manager door lists NAMES for its own principal only
        assert.deepEqual(await (await fetch(`${base}/vault`, { headers: as('alice-tok') })).json(), {
            names: ['TAVILY_API_KEY'],
            quarantine: [],
        });
        assert.deepEqual(((await (await fetch(`${base}/vault`, { headers: as('bob-tok') })).json()) as any).names, []);
        // seal over the door (write-only: no door ever answers a value back)
        res = await fetch(`${base}/vault/GH_TOKEN`, { method: 'PUT', headers: as('bob-tok'), body: '{"value":"ghp_x"}' });
        assert.equal(res.status, 201);
        assert.deepEqual(((await (await fetch(`${base}/vault`, { headers: as('bob-tok') })).json()) as any).names, ['GH_TOKEN']);
        assert.equal((await fetch(`${base}/vault/BAD_JSON`, { method: 'PUT', headers: as('bob-tok'), body: 'nope' })).status, 400);
        // the quarantine flow over the doors: a shapeless bare paste
        // (a JWT names no service), then its owner names it
        await fetch(`${base}/input`, {
            method: 'POST',
            headers: as('alice-tok'),
            body: JSON.stringify({ text: 'here eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abcdef123456' }),
        });
        const held: any = await (await fetch(`${base}/vault`, { headers: as('alice-tok') })).json();
        assert.equal(held.quarantine.length, 1);
        res = await fetch(`${base}/vault/quarantine/${held.quarantine[0].id}`, {
            method: 'POST',
            headers: as('alice-tok'),
            body: '{"name":"GATEWAY_JWT"}',
        });
        assert.equal(res.status, 201);
        assert.deepEqual(((await (await fetch(`${base}/vault`, { headers: as('alice-tok') })).json()) as any).names.sort(), [
            'GATEWAY_JWT',
            'TAVILY_API_KEY',
        ]);
        // forget over the door
        assert.equal((await fetch(`${base}/vault/GH_TOKEN`, { method: 'DELETE', headers: as('bob-tok') })).status, 204);
        assert.deepEqual(((await (await fetch(`${base}/vault`, { headers: as('bob-tok') })).json()) as any).names, []);
        // no token, no vault
        assert.equal((await fetch(`${base}/vault`)).status, 401);
    } finally {
        server.close();
    }
});

test('the shelf wall: VAULT_QUOTA refuses NEW names in words; rotation and the intake ride past it', async () => {
    const vaults = openVaults({ dir: await mkdtemp(join(tmpdir(), 'ratchet-vaults-')), passphrase: 'correct horse', quota: 1 });
    vaults.seal('alice', 'ALPHA', 'a-1');
    assert.throws(() => vaults.seal('alice', 'BETA', 'b'), /the VAULT_QUOTA wall/);
    vaults.seal('alice', 'ALPHA', 'a-2'); // re-sealing a standing name is rotation, never a new shelf line
    assert.equal(await vaults.ring.get('ALPHA'), 'a-2');
    // the intake is SAFETY, not provisioning comfort: a caught credential
    // seals past the wall — it must never ride to the journal over a count
    const taken = vaults.intake('alice', 'use TAVILY_API_KEY=tvly-dev-EXAMPLEexampleEXAMPLEexample1234 please');
    assert.deepEqual(taken.sealed, ['TAVILY_API_KEY']);
    assert.ok(!taken.text.includes('tvly-dev-'), 'the value left the line before the line became machine state');
    assert.equal(await vaults.ring.get('TAVILY_API_KEY'), 'tvly-dev-EXAMPLEexampleEXAMPLEexample1234');
    // quotas walls the door, principals stay scoped: bob's shelf is his own
    vaults.seal('bob', 'GAMMA', 'g');
    assert.deepEqual([...vaults.names('bob')], ['GAMMA']);
});
