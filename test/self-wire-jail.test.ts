import test from 'node:test';
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// M2 on the JAIL: the docker path of the self-wire, run for real (not
// reviewed). The computer injects ANTHROPIC_BASE_URL/KEY into the
// container AND adds the host-gateway hosts entry, so a foreign harness
// INSIDE the jail dials the machine's socket through host.docker.internal
// and lands on the foreign plane. The reachability requirement made
// honest: the socket must bind an address the jail can reach (0.0.0.0,
// not loopback) — the test binds it so and proves the crossing.
//
// Needs a docker daemon and a sandbox image (node + coreutils); skipped
// honestly where the medium is absent (the host adapter's suite exercises
// the same injection either way). One jail boot pays the cold docker cost
// once; the per-test timeout overrides the suite's default to absorb it.
process.env.MODEL = 'stub';
process.env.EMBED_URL = 'stub';

const image = process.env.COMPUTER_IMAGE ?? 'berry-exec-open:1';
let medium = false;
try {
    medium = execSync(`docker images -q ${image}`, { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() !== '';
} catch {}
const opts = medium ? { timeout: 40_000 } : { skip: 'no docker daemon or sandbox image — the jailed self-wire path needs its medium' };

const { DockerComputer } = await import('../adapters/computer-docker/index.ts');
const { openHarness, openSession, serve } = await import('../actors/index.ts');
const { Metrics } = await import('../core/metrics/index.ts');
const { model } = await import('../adapters/model/index.ts');
const { openEmbedder } = await import('../adapters/embed-http/index.ts');
const { charsMeter } = await import('../core/meter/index.ts');
const { FsStore } = await import('../adapters/store-fs/index.ts');

const drain = async (store: any) => {
    const records = [];
    for await (const record of store.replay()) records.push(record);
    return records;
};

// A foreign harness (a plain node script) that dials the model using ONLY
// the injected env — no base_url, no key of its own anywhere in the body.
const dialBody = (line: string) =>
    '#!/bin/sh\n' +
    "node -e '" +
    'fetch(process.env.ANTHROPIC_BASE_URL + "/v1/messages", {' +
    'method:"POST",' +
    'headers:{"x-api-key":process.env.ANTHROPIC_API_KEY,"content-type":"application/json"},' +
    `body:JSON.stringify({model:"claude-x",max_tokens:50,messages:[{role:"user",content:"${line}"}]})` +
    '}).then(r=>r.json()).then(m=>console.log(m.content[0].text)).catch(e=>{console.error(String(e));process.exit(1)})' +
    "'";

const bootMachine = async () => {
    const embedder = await openEmbedder();
    const path = join(await mkdtemp(join(tmpdir(), 'ratchet-jailwire-')), 'archive.jsonl');
    const store = new FsStore(path);
    const session = openSession({ model, embedder, store, policy: { BURSTS: 8 } });
    const harness = openHarness({ model, store, meter: charsMeter });
    // bind 0.0.0.0 so the jail can reach the socket through the bridge
    // gateway — a loopback bind is unreachable from the container, and
    // that IS the fleet reachability requirement, made explicit
    const server = await serve({ session, metrics: new Metrics(), tokens: ['hk-1'], harness, host: '0.0.0.0', port: 0 });
    return { store, session, server, port: server.address().port };
};

test('self-wire jail (default bridge): injection + host.docker.internal reachability + round-trip to the foreign plane', opts, async () => {
    const { store, session, server, port } = await bootMachine();
    const computer = new DockerComputer({ image, idleMs: 60_000, selfWire: `http://host.docker.internal:${port}`, selfWireKey: 'hk-1' });
    try {
        // (1) the injection reaches INTO the jail — exactly as the proxy
        // names do, over the client env, never argv
        const env = await computer.exec('#!/bin/sh\necho "url=$ANTHROPIC_BASE_URL key=$ANTHROPIC_API_KEY"', { timeout: 20_000 });
        assert.equal(env.exit, 0, env.err);
        assert.match(env.out, new RegExp(`url=http://host\\.docker\\.internal:${port} key=hk-1`));

        // (2) a harness INSIDE the jail dials with ONLY the injected env —
        // the reply proves host.docker.internal routed to the 0.0.0.0 socket
        const r = await computer.exec(dialBody('hello from the jail'), { timeout: 20_000 });
        assert.equal(r.exit, 0, r.err);
        assert.match(r.out, /echo: hello from the jail/);

        // (3) the jail's crossing landed on the foreign plane, stamped
        const foreign = (await drain(store)).filter((rec: any) => rec.kind === 'message' && rec.agent === 0);
        assert.ok(
            foreign.some((rec: any) => rec.role === 'user' && rec.guest === true && /hello from the jail/.test(JSON.stringify(rec.content))),
            'the jailed worker prompt lands as a guest user turn',
        );
        assert.ok(
            foreign.some((rec: any) => rec.role === 'assistant' && rec.model === model.id),
            'the burst the machine spoke lands stamped with its model (§15)',
        );
    } finally {
        await computer.close();
        server.close();
        await session.close();
    }
});

// The fleet topology is a jail on its OWN network (COMPUTER_NET=own), not
// the daemon's default bridge — the host-gateway reachability entry must
// route there too, or a fleet worker's self-wire is dead. (A fail-closed
// egress net that forces ALL traffic through a filtering proxy is a
// further step: there the self-wire needs a firewall allow-rule for the
// host-gateway or a route through the proxy — a documented infra follow-up,
// STATION-PLAN.md M2. This test covers the own-network path itself.)
test('self-wire jail (own network): host-gateway routes on a user-defined network too', opts, async () => {
    const { store, session, server, port } = await bootMachine();
    const computer = new DockerComputer({ image, idleMs: 60_000, network: 'own', selfWire: `http://host.docker.internal:${port}`, selfWireKey: 'hk-1' });
    try {
        const r = await computer.exec(dialBody('hello from an own-net jail'), { timeout: 20_000 });
        assert.equal(r.exit, 0, r.err);
        assert.match(r.out, /echo: hello from an own-net jail/);
        const foreign = (await drain(store)).filter((rec: any) => rec.kind === 'message' && rec.agent === 0);
        assert.ok(foreign.some((rec: any) => rec.role === 'assistant' && rec.model === model.id), 'the burst crossed and landed on the foreign plane');
    } finally {
        await computer.close();
        server.close();
        await session.close();
    }
});

// The CLAMPED-NET url form: on a shared egress net the wire cannot ride
// host.docker.internal (it resolves to the default bridge, which the clamp
// refuses); the operator points it at the egress GATEWAY (a plain IP) and
// admits that one port with a wall exception. This proves the reachability
// the wall then GUARDS — a jail on a user-defined bridge reaches the host
// at that bridge's gateway with a bare gateway-IP wire and no host-gateway
// alias. (The nftables clamp+exception itself is host tables, verified by
// infra/egress/README.md's recipe — privileged, so out of this suite, as
// all of infra/egress is.)
test('self-wire jail (clamped-net form): a bare gateway-IP wire reaches the machine', opts, async () => {
    const net = `ratchet-selfwire-${process.pid}`;
    const gw = '10.199.0.1';
    try {
        execSync(`docker network rm ${net}`, { stdio: 'ignore' });
    } catch {}
    execSync(`docker network create --subnet=10.199.0.0/24 --gateway=${gw} ${net}`, { stdio: 'ignore' });
    const { store, session, server, port } = await bootMachine();
    const computer = new DockerComputer({ image, idleMs: 60_000, network: net, selfWire: `http://${gw}:${port}`, selfWireKey: 'hk-1' });
    try {
        const r = await computer.exec(dialBody('hello from a clamped-form jail'), { timeout: 20_000 });
        assert.equal(r.exit, 0, r.err);
        assert.match(r.out, /echo: hello from a clamped-form jail/);
        const foreign = (await drain(store)).filter((rec: any) => rec.kind === 'message' && rec.agent === 0);
        assert.ok(foreign.some((rec: any) => rec.role === 'assistant' && rec.model === model.id), 'the bare gateway-IP wire reached the machine — no host.docker.internal');
    } finally {
        await computer.close();
        server.close();
        await session.close();
        try {
            execSync(`docker network rm ${net}`, { stdio: 'ignore' });
        } catch {}
    }
});
