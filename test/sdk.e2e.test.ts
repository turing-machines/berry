import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.MODEL = 'stub';
process.env.EMBED_URL = 'stub';

const { client } = await import('../sdk/client.ts');
const { openSession, openTasks, serve } = await import('../actors/index.ts');
const { Metrics } = await import('../core/metrics/index.ts');
const { model } = await import('../adapters/model/index.ts');
const { openEmbedder } = await import('../adapters/embed-http/index.ts');

test('the full stack over one token: send and task — every SDK door against a served machine', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ratchet-e2e-'));
    const session = openSession({ model, embedder: await openEmbedder(), policy: { BURSTS: 30 } });
    const tasks = await openTasks({ session, file: join(dir, 'tasks.jsonl') }).open();
    const server = await serve({ session, metrics: new Metrics(), tokens: ['t1'], tasks, port: 0 });
    const ratchet: any = client(`http://127.0.0.1:${server.address().port}`, 't1');
    try {
        const id = await ratchet.task({ input: 'do the thing' });
        const t0 = Date.now();
        while ((await ratchet.taskStatus(id))?.status === 'running' && Date.now() - t0 < 5000) {
            await new Promise(r => setTimeout(r, 50));
        }
        const done = await ratchet.taskStatus(id);
        assert.equal(done.status, 'done');
        assert.match(done.answer, /echo: do the thing/);
        assert.equal(await ratchet.cancelTask(id), false); // done tasks refuse cancellation
        assert.ok((await ratchet.tasks()).length === 1);
    } finally {
        tasks.close();
        server.close();
        await session.close();
    }
});
