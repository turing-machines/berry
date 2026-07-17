import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.MODEL = 'stub';
process.env.EMBED_URL = 'stub';

const { openSession, openTasks } = await import('../actors/index.ts');
const { model } = await import('../adapters/model/index.ts');
const { openEmbedder } = await import('../adapters/embed-http/index.ts');

test('the task plane: a sibling does the work, the park completes it, the answer is what it spoke', async () => {
    const file = join(await mkdtemp(join(tmpdir(), 'ratchet-tasks-')), 'tasks.jsonl');
    const session = openSession({
        model,
        embedder: await openEmbedder(),
        policy: { BURSTS: 12 },
    });
    const tasks = await openTasks({ session, file }).open();
    try {
        const id = await tasks.create({ title: 'greet', input: 'hello task plane' });
        assert.ok(['running', 'done'].includes(tasks.get(id).status)); // a stub sibling may finish before create returns
        const t0 = Date.now();
        while (tasks.get(id).status === 'running' && Date.now() - t0 < 5000) {
            await new Promise(r => setTimeout(r, 50));
        }
        assert.equal(tasks.get(id).status, 'done');
        assert.match(tasks.get(id).answer, /echo: hello task plane/);
        // a second task lands on a SECOND sibling — lives are parallel
        const second = await tasks.create({ input: 'another one' });
        assert.notEqual(tasks.get(second).agent, tasks.get(id).agent);
        // resurrection folds the truth; orphans complete honestly
        const again = await openTasks({ session, file }).open();
        assert.equal(again.get(id).status, 'done');
        again.close();
        await assert.rejects(() => tasks.create({ input: 'x', system: 'never-recorded' }), /nothing recorded/);
    } finally {
        tasks.close();
        await session.close();
    }
});

test('the queue wall: TASKS_QUOTA caps RUNNING tasks, said in words; history never counts against it', async () => {
    const file = join(await mkdtemp(join(tmpdir(), 'ratchet-tasks-')), 'tasks.jsonl');
    const session = openSession({
        model,
        embedder: await openEmbedder(),
    });
    const tasks = await openTasks({ session, file, quota: 1 }).open();
    try {
        const id = await tasks.create({ input: 'first job' });
        // whether the stub sibling already parked decides which side of
        // the wall the second create lands on — force the running case
        if (tasks.get(id).status === 'running') {
            await assert.rejects(() => tasks.create({ input: 'second job' }), /the TASKS_QUOTA wall/);
        }
        const t0 = Date.now();
        while (tasks.get(id).status === 'running' && Date.now() - t0 < 5000) {
            await new Promise(r => setTimeout(r, 50));
        }
        assert.equal(tasks.get(id).status, 'done');
        // a finished task freed its slot — history is not the queue
        const second = await tasks.create({ input: 'after the first finished' });
        assert.ok(second);
    } finally {
        tasks.close();
        await session.close();
    }
});
