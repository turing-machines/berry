import test from 'node:test';
import assert from 'node:assert/strict';

// The machine spec's fold (cmd/resources.ts armResources): spec keys
// win over env, null disarms, unknown keys come back to be said. The
// boot-order side effect (spec before any adapter import) is the
// composition root's line to hold; the fold itself is pure and tested
// here.
const { armResources } = await import('../cmd/resources.ts');

test('the spec folds into env: named keys win, null disarms, unknown keys are returned to be said', () => {
    const env: Record<string, any> = { TURNS: '100', CALL_TIMEOUT: '30000' };
    const unknown = armResources(env, {
        compute: { model: 'minimax/minimax-m2.5', turns: 40, agents: 4, tasks: null },
        // `sessions` is a RETIRED knob — an old spec naming it must not
        // break the fold: it comes back as an unknown key, said, never
        // fatal (the ground made sessions vestigial and they were cut)
        computer: { mode: 'off', memory_mb: 1024, sessions: 4 },
        schedule: { intents: 2, floor: '6h' },
        wire: { streams: 2, attach_mb: 5 },
        vault: { entries: 16 },
        registry: { artifacts: 100 },
        mail: { depth: 64 },
        gpu: { count: 1 }, // not a knowable group — must come back, never vanish (§5)
        embed: { volume: 1 }, // knowable group, unknown key — likewise
    });
    assert.equal(env.MODEL, 'minimax/minimax-m2.5', 'the model rides the spec like any other resource');
    assert.equal(env.TURNS, '40', 'the spec wins over env');
    assert.equal(env.AGENTS, '4');
    assert.equal(env.TASKS_QUOTA, '0', 'null is unlimited — the knob\'s own disarm');
    assert.equal(env.COMPUTER, 'off');
    assert.equal(env.COMPUTER_MEMORY_MB, '1024');
    assert.equal(env.COMPUTER_SESSIONS, undefined, 'a retired knob folds nothing');
    assert.equal(env.SCHEDULE_QUOTA, '2');
    assert.equal(env.SCHEDULE_FLOOR, '6h');
    assert.equal(env.STREAMS, '2');
    assert.equal(env.ATTACH_MB, '5');
    assert.equal(env.VAULT_QUOTA, '16');
    assert.equal(env.ARTIFACTS, '100');
    assert.equal(env.MAILBOX_DEPTH, '64');
    assert.equal(env.CALL_TIMEOUT, '30000', 'an unnamed knob keeps its env value');
    assert.deepEqual(unknown, ['computer.sessions', 'gpu', 'embed.volume']);
});

test('an empty or absent spec folds nothing', () => {
    const env: Record<string, any> = { AGENTS: '8' };
    assert.deepEqual(armResources(env, {}), []);
    assert.deepEqual(armResources(env, null), []);
    assert.equal(env.AGENTS, '8');
});

test('the ingress dial folds: host ports as a comma list, urls beside them; null disarms', () => {
    const env: Record<string, any> = {};
    const unknown = armResources(env, { computer: { ingress: [18012, 18013], ingress_url: ['https://m-3.m.berry.dev', 'https://m-3-8081.m.berry.dev'] } });
    assert.deepEqual(unknown, []);
    assert.equal(env.COMPUTER_INGRESS, '18012,18013', 'an array folds to the knob comma list');
    assert.equal(env.INGRESS_URL, 'https://m-3.m.berry.dev,https://m-3-8081.m.berry.dev');
    const off: Record<string, any> = {};
    armResources(off, { computer: { ingress: null } });
    assert.equal(off.COMPUTER_INGRESS, '0', 'null lands as the disarm');
});

test('the wire dials fold: net and proxy land on their knobs', () => {
    const env: Record<string, any> = {};
    const unknown = armResources(env, { computer: { net: 'ratchet-egress', proxy: 'http://egress:3128' } });
    assert.deepEqual(unknown, []);
    assert.equal(env.COMPUTER_NET, 'ratchet-egress');
    assert.equal(env.COMPUTER_PROXY, 'http://egress:3128');
});

test('a spec-declared door reaches the jail surface whole: resources → the stand seam → the shape says PUBLIC', async () => {
    // the pod's machines each carry their OWN env table — the adapter's
    // process.env fallback is blind there, so the stand seam must hand
    // the doors over itself; this pins the full chain without a docker
    const { ingressOf } = await import('../cmd/stand.ts');
    const { DockerComputer } = await import('../adapters/computer-docker/index.ts');
    const env: Record<string, any> = {};
    armResources(env, { computer: { ingress: [18004, 18005], ingress_url: ['http://m-1.m.localhost:9700', 'http://m-1-8081.m.localhost:9700'] } });
    const doors = ingressOf(env);
    assert.deepEqual(doors.ingress, [18004, 18005]);
    assert.deepEqual(doors.ingressUrls, ['http://m-1.m.localhost:9700', 'http://m-1-8081.m.localhost:9700']);
    const computer = new DockerComputer({ ...doors });
    assert.match(computer.shape, /jail port 8080 is PUBLIC at http:\/\/m-1\.m\.localhost:9700/);
    assert.match(computer.shape, /jail port 8081 is PUBLIC at http:\/\/m-1-8081\.m\.localhost:9700/);
    // the disarm keeps the surface honest the other way
    const dark = new DockerComputer({ ...ingressOf({ COMPUTER_INGRESS: '0' }) });
    assert.match(dark.shape, /No ingress: nothing outside can reach a port in the jail/);
});
