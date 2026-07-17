import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { keyring, layered, looksSecret, extractSecrets } from '../core/secret/index.ts';
import { envSecrets, FileSecrets } from '../adapters/secret/index.ts';

// The keyring port's conformance, run over every adapter (CANON §9:
// the port is a trait, the suite is its law, the reference keyring is
// its proof): names sync and value-free, get resolves at the point of
// use, undefined means unprovisioned, '' is a DEFINED value.
async function conform(open: any) {
    const ring = await open({ ALPHA: 'a-value', EMPTY: '' });
    assert.deepEqual([...ring.names].sort(), ['ALPHA', 'EMPTY']);
    assert.equal(await ring.get('ALPHA'), 'a-value');
    assert.equal(await ring.get('EMPTY'), ''); // defined, not absent
    assert.equal(await ring.get('MISSING'), undefined);
}

test('the reference keyring conforms', async () => {
    await conform(async (map: any) => keyring(map));
});

test('the env keyring conforms: the RATCHET_SECRET_ prefix is the provisioning', async () => {
    await conform(async (map: any) =>
        envSecrets(Object.fromEntries(Object.entries(map).map(([name, value]) => [`RATCHET_SECRET_${name}`, value])) as any),
    );
    // non-conforming names and unprefixed vars never provision
    const ring = envSecrets({ RATCHET_SECRET_lower: 'x', PATH: '/bin', RATCHET_SECRET_OK: 'y' });
    assert.deepEqual([...ring.names], ['OK']);
});

test('the vault keyring conforms, and survives a reopen under the same passphrase', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ratchet-keyring-'));
    await conform(async (map: any) => {
        const vault = new FileSecrets({ dir, passphrase: 'correct horse' });
        for (const [name, value] of Object.entries(map)) vault.put(name, value);
        return vault;
    });
    const reopened = new FileSecrets({ dir, passphrase: 'correct horse' });
    assert.equal(await reopened.get('ALPHA'), 'a-value'); // the salt persisted: same derived key
});

test('the vault refuses a wrong passphrase and a renamed envelope (the name is bound in)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ratchet-keyring-'));
    const vault = new FileSecrets({ dir, passphrase: 'right' });
    vault.put('ALPHA', 'sealed');
    const wrong = new FileSecrets({ dir, passphrase: 'wrong' });
    await assert.rejects(() => wrong.get('ALPHA')); // GCM refuses: wrong key
    // a swapped envelope: ALPHA's bytes under BETA's name must refuse,
    // never serve one name's secret under another
    await rename(join(dir, 'ALPHA.enc'), join(dir, 'BETA.enc'));
    await assert.rejects(() => vault.get('BETA'));
    assert.equal(vault.names.includes('BETA'), true); // listed (the medium cannot know) — but never served
    vault.forget('BETA');
    assert.deepEqual([...vault.names], []);
});

test('layered: first DEFINED wins, empty string included; names are the live union', async () => {
    const vault = keyring({ SHARED: 'vaulted', PASS: '' });
    const env = keyring({ SHARED: 'from-env', ONLY_ENV: 'x' });
    const ring = layered(vault, env, null); // null layers are skipped (an unmounted vault)
    assert.deepEqual([...ring.names].sort(), ['ONLY_ENV', 'PASS', 'SHARED']);
    assert.equal(await ring.get('SHARED'), 'vaulted'); // the deliberate medium shadows
    assert.equal(await ring.get('PASS'), ''); // '' is defined — honored, not skipped over
    assert.equal(await ring.get('ONLY_ENV'), 'x');
    assert.equal(await ring.get('NOWHERE'), undefined);
});

test('the credential scent: known shapes and NAME=<opaque> smell, prose does not', () => {
    assert.ok(looksSecret('TAVILY_API_KEY=tvly-dev-EXAMPLEexampleEXAMPLEexample1234'));
    assert.ok(looksSecret('here: sk-proj-abcdefghijklmnop1234'));
    assert.ok(looksSecret('token: ghp_AbCdEfGhIjKlMnOp1234'));
    assert.ok(looksSecret('password = "hunter2hunter2hunter2"'));
    assert.ok(looksSecret('use it: 8012345678:AAEexampleExampleExampleExample123')); // a telegram bot token, pasted bare
    assert.ok(!looksSecret('the key insight is that compactions are cursors'));
    assert.ok(!looksSecret('the ratio stands at 12345678:1 today')); // colon-joined digits alone do not smell
    assert.ok(!looksSecret('#!/bin/sh\necho hello'));
    assert.ok(!looksSecret('the token budget is 4096 tokens per call'));
    assert.ok(!looksSecret('tokens: ctx.meter.tokens(text)')); // code bodies must not smell
    assert.ok(!looksSecret('keyfile: /home/user/.ssh/known_hosts'));
    // a door link's query key is the link's own pass, not a credential:
    // a user pasting the handed URL back must keep their link whole
    assert.ok(!looksSecret('open http://m-0.m.localhost:9700/?key=c5c06ce938e1f5b1ccb4096d38845d7c'));
    assert.ok(!looksSecret('http://m-0.m.localhost:9700/page?session=1&token=abcdef1234567890abcdef'));
});

test('the extraction: the text names its secret, else the shape does, else unnamed', () => {
    assert.deepEqual(extractSecrets('TAVILY_API_KEY=tvly-dev-EXAMPLEexampleEXAMPLEexample1234'), [
        { name: 'TAVILY_API_KEY', value: 'tvly-dev-EXAMPLEexampleEXAMPLEexample1234' },
    ]);
    // a bare paste of a shape that names its service seals under the
    // shape's own name — the name a human would write on the vault
    assert.deepEqual(extractSecrets('here is my key: sk-proj-abcdefghijklmnop1234'), [
        { name: 'OPENAI_API_KEY', value: 'sk-proj-abcdefghijklmnop1234' },
    ]);
    assert.deepEqual(extractSecrets('sk-ant-abcdefghijklmnop1234'), [{ name: 'ANTHROPIC_API_KEY', value: 'sk-ant-abcdefghijklmnop1234' }]);
    // a generic identifier (token:) says less than the shape does
    assert.deepEqual(extractSecrets('token: ghp_AbCdEfGhIjKlMnOp1234'), [{ name: 'GITHUB_TOKEN', value: 'ghp_AbCdEfGhIjKlMnOp1234' }]);
    // a lawful, specific identifier before a known prefix wins over the
    // shape — the text named it deliberately; camelCase normalizes
    assert.deepEqual(extractSecrets('OPENAI_API=sk-proj-abcdefghijklmnop1234'), [
        { name: 'OPENAI_API', value: 'sk-proj-abcdefghijklmnop1234' },
    ]);
    assert.deepEqual(extractSecrets('apiKey: "abcdefghijklmnop"'), [{ name: 'API_KEY', value: 'abcdefghijklmnop' }]);
    // a JWT after NAME= yields the WHOLE token, not the assignment
    // pattern's dot-clipped half (the prefix pass runs first)
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abcdef123456';
    assert.deepEqual(extractSecrets(`AUTH_TOKEN=${jwt}`), [{ name: 'AUTH_TOKEN', value: jwt }]);
    // a JWT names no single service — bare, it travels unnamed (the
    // quarantine's case: its owner names it)
    assert.deepEqual(extractSecrets(`take ${jwt}`), [{ name: null, value: jwt }]);
    // a telegram bot token is colon-joined — the prefix arm must take
    // it WHOLE (the assignment pattern's value class stops at ':')
    const tg = '8012345678:AAEexampleExampleExampleExample123';
    assert.deepEqual(extractSecrets(`TG_TOKEN=${tg}`), [{ name: 'TG_TOKEN', value: tg }]);
    assert.deepEqual(extractSecrets(`use the token!!! ${tg}`), [{ name: 'TELEGRAM_BOT_TOKEN', value: tg }]);
    // the world's boilerplate must not name the vault: "HTTP API:"
    // precedes every BotFather token and API says as little as KEY —
    // the SHAPE names it instead, exactly as a human would
    assert.deepEqual(extractSecrets(`Use this token to access the HTTP API:\n${tg}`), [{ name: 'TELEGRAM_BOT_TOKEN', value: tg }]);
    // dedup: the same value pasted twice is one finding
    assert.equal(extractSecrets('sk-proj-abcdefghijklmnop1234 and again sk-proj-abcdefghijklmnop1234').length, 1);
    // prose stays clean — the extraction is exactly as conservative as the scent
    assert.deepEqual(extractSecrets('the key insight is that compactions are cursors'), []);
    assert.deepEqual(extractSecrets('tokens: ctx.meter.tokens(text)'), []);
});
