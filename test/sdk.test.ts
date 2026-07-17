import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.MODEL = 'stub';
process.env.EMBED_URL = 'stub';

const { client } = await import('../sdk/client.ts');
const { openSession, serve, openScheduler } = await import('../actors/index.ts');
const { Metrics } = await import('../core/metrics/index.ts');
const { model } = await import('../adapters/model/index.ts');
const { openEmbedder } = await import('../adapters/embed-http/index.ts');
const embedder = await openEmbedder();

test('the SDK speaks every door: send, stream, schedule, metrics, health', async () => {
    const session = openSession({ model, embedder, policy: { BURSTS: 8 } });
    const scheduler = await openScheduler({
        session,
        file: join(await mkdtemp(join(tmpdir(), 'ratchet-sdk-')), 'intents.jsonl'),
    }).open();
    const metrics = new Metrics();
    const server = await serve({ session, metrics, tokens: ['sdk-1'], scheduler, port: 0, harness: undefined });
    const ratchet: any = client(`http://127.0.0.1:${server.address().port}`, 'sdk-1');
    try {
        assert.equal(await ratchet.healthy(), true);
        assert.equal(ratchet.pulse(), 0, 'no stream yet — no pulse');
        const spoken: any[] = [];
        const off = await ratchet.stream((frame: any) => frame.type === 'token' && spoken.push(frame.token));
        assert.ok(ratchet.pulse() > 0, 'the headers landed — the wire lives');
        await ratchet.send('hello sdk');
        const t0 = Date.now();
        while (!spoken.join('').includes('echo: hello sdk') && Date.now() - t0 < 5000) {
            await new Promise(r => setTimeout(r, 50));
        }
        assert.ok(spoken.join('').includes('echo: hello sdk'));
        const carried = ratchet.pulse();
        assert.ok(carried > 1, 'frames moved the pulse');
        off();
        const id = await ratchet.schedule({ text: 'later', every: '1h' });
        assert.equal((await ratchet.schedules()).length, 1);
        assert.equal(await ratchet.retire(id), true);
        assert.match(await ratchet.metrics(), /ratchet_events_total/);
        await assert.rejects(() => (client(`http://127.0.0.1:${server.address().port}`, 'wrong') as any).send('x'), /401/);
    } finally {
        scheduler.close();
        server.close();
        await session.close();
    }
});
