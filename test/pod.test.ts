import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The pod (cmd/pod.ts): several machines in ONE process, each stood
// from its own env file onto its own port, parked and re-stood over
// the control door. What this pins is the host contract — isolation
// by archive and port survives sharing a runtime.
const freePort = () =>
    new Promise<number>(done => {
        const probe = createServer();
        probe.listen(0, () => {
            const port = (probe.address() as any).port;
            probe.close(() => done(port));
        });
    });

const machineDir = (root: string, name: string, port: number) => {
    const dir = join(root, name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
        join(dir, 'env'),
        [
            `PORT=${port}`,
            'HOST=127.0.0.1',
            `RATCHET_TOKENS=tok-${name}`,
            'MODEL=stub',
            'EMBED_URL=stub',
            'COMPUTER=off',
            `STORE=${join(dir, 'archive.jsonl')}`,
        ].join('\n') + '\n',
    );
    return dir;
};

test('the pod: two machines in one process — own ports, own tokens, own archives; park frees, re-stand replays', { timeout: 60_000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'ratchet-pod-'));
    const control = await freePort();
    const portA = await freePort();
    const portB = await freePort();
    const dirA = machineDir(root, 'a', portA);
    const dirB = machineDir(root, 'b', portB);

    const pod: ChildProcess = spawn(process.execPath, ['cmd/pod.ts'], {
        env: { ...process.env, POD_PORT: String(control), POD_TOKEN: 'pt', EMBED_URL: 'stub', MODEL: 'stub' },
        stdio: ['ignore', 'inherit', 'inherit'],
    });
    const ctl = (path: string, body: any) =>
        fetch(`http://127.0.0.1:${control}${path}`, {
            method: 'POST',
            headers: { authorization: 'Bearer pt', 'content-type': 'application/json' },
            body: JSON.stringify(body),
        });
    try {
        for (let i = 0; i < 100; i++) {
            try {
                if ((await (await fetch(`http://127.0.0.1:${control}/healthz`)).text()) === 'ratchet-pod') break;
            } catch {}
            await new Promise(r => setTimeout(r, 100));
        }
        // the control door answers its holder only
        assert.equal((await fetch(`http://127.0.0.1:${control}/machines`)).status, 404);

        assert.deepEqual(await (await ctl('/stand', { dir: dirA })).json(), { dir: dirA, port: portA });
        assert.deepEqual(await (await ctl('/stand', { dir: dirB })).json(), { dir: dirB, port: portB });
        // each machine answers on ITS port with ITS token — isolation
        // by archive and credential, not by process
        const whoami = async (port: number, token: string) => fetch(`http://127.0.0.1:${port}/whoami`, { headers: { authorization: `Bearer ${token}` } });
        assert.deepEqual(await (await whoami(portA, 'tok-a')).json(), { principal: 'operator', role: 'admin' });
        assert.equal((await whoami(portA, 'tok-b')).status, 401, "b's token opens nothing on a's machine");
        assert.deepEqual(await (await whoami(portB, 'tok-b')).json(), { principal: 'operator', role: 'admin' });

        // speak to A — the stub answers through the shared runtime
        const spoke = await fetch(`http://127.0.0.1:${portA}/input`, {
            method: 'POST',
            headers: { authorization: 'Bearer tok-a', 'content-type': 'application/json' },
            body: '{"text":"hello pod"}',
        });
        assert.equal(spoke.status, 202);

        // park A: its port frees, B never blinks
        assert.deepEqual(await (await ctl('/park', { dir: dirA })).json(), { parked: true });
        await assert.rejects(whoami(portA, 'tok-a'), "a parked machine's port is closed");
        assert.equal((await whoami(portB, 'tok-b')).status, 200);

        // re-stand A: the archive replays — the machine remembers it lived
        assert.deepEqual(await (await ctl('/stand', { dir: dirA })).json(), { dir: dirA, port: portA });
        assert.equal((await whoami(portA, 'tok-a')).status, 200);

        // the switch window: a park with an IMMEDIATE re-stand on its
        // heels (a plan change is exactly this — the fleet parks, the
        // next request re-stands) must serialize, never race — the old
        // life fully closes before the new one takes the port and the
        // journal. Several rounds, because a race needs shaking.
        for (let round = 0; round < 3; round++) {
            const [parked, stood] = await Promise.all([ctl('/park', { dir: dirA }), ctl('/stand', { dir: dirA })]);
            assert.equal(parked.status, 200, `round ${round}: the park answered`);
            assert.equal(stood.status, 200, `round ${round}: the re-stand answered — not an EADDRINUSE from racing the close`);
            assert.deepEqual(await stood.json(), { dir: dirA, port: portA });
            // whatever the arrival order, the door converges: one more
            // stand is idempotent and the machine answers with its life
            assert.deepEqual(await (await ctl('/stand', { dir: dirA })).json(), { dir: dirA, port: portA });
            assert.equal((await whoami(portA, 'tok-a')).status, 200, `round ${round}: the re-stood life answers`);
        }
    } finally {
        pod.kill('SIGTERM');
        await new Promise(r => setTimeout(r, 500));
        pod.kill('SIGKILL');
    }
});

test('the data-plane hop: X-Machine rides the pod\'s one port to the machine, the caller\'s Authorization untouched', { timeout: 60_000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'ratchet-pod-hop-'));
    const control = await freePort();
    const portA = await freePort();
    const dirA = machineDir(root, 'a', portA);
    const pod: ChildProcess = spawn(process.execPath, ['cmd/pod.ts'], {
        env: { ...process.env, POD_PORT: String(control), POD_TOKEN: 'pt', EMBED_URL: 'stub', MODEL: 'stub' },
        stdio: ['ignore', 'inherit', 'inherit'],
    });
    const base = `http://127.0.0.1:${control}`;
    try {
        for (let i = 0; i < 100; i++) {
            try {
                if ((await (await fetch(`${base}/healthz`)).text()) === 'ratchet-pod') break;
            } catch {}
            await new Promise(r => setTimeout(r, 100));
        }
        await fetch(`${base}/stand`, {
            method: 'POST',
            headers: { authorization: 'Bearer pt', 'content-type': 'application/json' },
            body: JSON.stringify({ dir: dirA }),
        });
        // a hopped /healthz answers as the MACHINE, never as the pod
        const health = await fetch(`${base}/healthz`, { headers: { 'x-machine': dirA, 'x-pod-token': 'pt' } });
        assert.equal((await health.text()).trim(), 'ratchet', 'the hop reached the machine behind the one port');
        // the caller's own bearer rides through — the machine re-authorizes it
        const who = await fetch(`${base}/whoami`, { headers: { 'x-machine': dirA, 'x-pod-token': 'pt', authorization: 'Bearer tok-a' } });
        assert.equal(who.status, 200);
        assert.equal(((await who.json()) as any).role, 'admin', "the machine's own token law decided, not the hop");
        // the hop wears its own gate: no pod token, no hop — 404, not a proxy
        assert.equal((await fetch(`${base}/healthz`, { headers: { 'x-machine': dirA } })).status, 404);
        // a dir nothing stands under refuses in words
        assert.equal((await fetch(`${base}/whoami`, { headers: { 'x-machine': join(root, 'ghost'), 'x-pod-token': 'pt' } })).status, 503);
    } finally {
        pod.kill('SIGTERM');
        await new Promise(r => setTimeout(r, 500));
        pod.kill('SIGKILL');
    }
});
