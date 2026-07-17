import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import tls from 'node:tls';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// M5 — transparent egress capture. A foreign harness that IGNORES base_url
// and dials a provider host directly (Codex → api.openai.com) is captured
// at its TLS egress: the MITM terminates TLS with a leaf under a CA the
// caller trusts, forwards the decrypted request to the machine's own
// harness socket, and the harness runs on the MACHINE's model — having
// never reached the provider. The client here does the CONNECT + TLS by
// hand, trusting the minted CA — exactly what a proxy-honoring harness
// (Codex) does with HTTPS_PROXY + a trusted CA, and no internet is dialed
// (the CONNECT is intercepted). The fully-hostile case (a harness that
// ignores the proxy too) needs TPROXY/REDIRECT — host nftables,
// infra/egress, out of this suite.
process.env.MODEL = 'stub';
process.env.EMBED_URL = 'stub';

const { openHarness, openSession, serve } = await import('../actors/index.ts');
const { openMitm } = await import('../adapters/egress-mitm/index.ts');
const { Metrics } = await import('../core/metrics/index.ts');
const { model } = await import('../adapters/model/index.ts');
const { openEmbedder } = await import('../adapters/embed-http/index.ts');
const embedder = await openEmbedder();
const { charsMeter } = await import('../core/meter/index.ts');
const { FsStore } = await import('../adapters/store-fs/index.ts');

// one CA for the whole file — minted once, reloaded per boot, so the
// heavy RSA keygen does not run three times (kinder to the suite's CPU)
const caDir = await mkdtemp(join(tmpdir(), 'ratchet-mitm-ca-'));

const boot = async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ratchet-mitm-'));
    const store = new FsStore(join(dir, 'archive.jsonl'));
    const session = openSession({ model, embedder, store, policy: { BURSTS: 8 } });
    const harness = openHarness({ model, store, meter: charsMeter });
    const server = await serve({ session, metrics: new Metrics(), tokens: ['hk-1'], harness, port: 0 });
    const base = `http://127.0.0.1:${server.address().port}`;
    const mitm = openMitm({ target: base, token: 'hk-1', hosts: ['api.anthropic.com', 'api.openai.com'], dir: caDir });
    await mitm.listen(0, '127.0.0.1');
    return { store, session, server, mitm, mitmPort: (mitm.address() as any).port };
};

const drain = async (store: any) => {
    const r = [];
    for await (const x of store.replay()) r.push(x);
    return r;
};

// A harness that ignores base_url and dials the provider directly, but
// honors the proxy + trusts the CA: CONNECT through the MITM, then a real
// TLS handshake (verified against the minted CA, hostname-checked), then
// the raw HTTP request over it. Returns the parsed JSON body.
const throughMitm = (mitmPort: number, ca: string, host: string, path: string, bodyObj: any): Promise<any> =>
    new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('mitm client timeout')), 8000);
        const raw = net.connect(mitmPort, '127.0.0.1', () => {
            raw.write(`CONNECT ${host}:443 HTTP/1.1\r\nHost: ${host}:443\r\n\r\n`);
        });
        let preface = '';
        const onData = (chunk: Buffer) => {
            preface += chunk.toString('latin1');
            if (!preface.includes('\r\n\r\n')) return;
            raw.removeListener('data', onData);
            if (!/^HTTP\/1\.1 200/.test(preface)) {
                clearTimeout(timer);
                return reject(new Error(`CONNECT refused: ${preface.split('\r\n')[0]}`));
            }
            // the harness now believes it is talking to the provider — a
            // real TLS handshake against the leaf, VERIFIED against our CA
            const secure = tls.connect({ socket: raw, servername: host, ca: [ca] }, () => {
                const body = JSON.stringify(bodyObj);
                secure.write(
                    `POST ${path} HTTP/1.1\r\nHost: ${host}\r\ncontent-type: application/json\r\nx-api-key: sk-dummy\r\ncontent-length: ${Buffer.byteLength(body)}\r\nconnection: close\r\n\r\n${body}`,
                );
            });
            let resp = '';
            secure.on('data', d => (resp += d.toString()));
            secure.on('end', () => {
                clearTimeout(timer);
                const split = resp.indexOf('\r\n\r\n');
                const head = resp.slice(0, split);
                let body = resp.slice(split + 4);
                // the MITM streams the reply, so it comes back chunked —
                // de-frame it before parsing (the harness's HTTP client
                // would do this itself)
                if (/transfer-encoding:\s*chunked/i.test(head)) {
                    let out = '';
                    let i = 0;
                    for (;;) {
                        const nl = body.indexOf('\r\n', i);
                        if (nl < 0) break;
                        const size = parseInt(body.slice(i, nl), 16);
                        if (!Number.isFinite(size) || size === 0) break;
                        out += body.slice(nl + 2, nl + 2 + size);
                        i = nl + 2 + size + 2;
                    }
                    body = out;
                }
                try {
                    resolve(JSON.parse(body));
                } catch {
                    reject(new Error(`bad body: ${resp.slice(0, 200)}`));
                }
            });
            secure.on('error', err => {
                clearTimeout(timer);
                reject(err);
            });
        };
        raw.on('data', onData);
        raw.on('error', err => {
            clearTimeout(timer);
            reject(err);
        });
    });

test('capture (Anthropic dialect): a harness dialing api.anthropic.com directly runs on the MACHINE model', { timeout: 20_000 }, async () => {
    const { store, session, server, mitm, mitmPort } = await boot();
    try {
        const reply = await throughMitm(mitmPort, mitm.caPem, 'api.anthropic.com', '/v1/messages', {
            model: 'claude-3-5-haiku-latest',
            max_tokens: 50,
            messages: [{ role: 'user', content: 'hello via mitm' }],
        });
        assert.equal(reply.type, 'message');
        assert.match(reply.content[0].text, /echo: hello via mitm/); // the MACHINE model answered, never real Anthropic

        const foreign = (await drain(store)).filter((r: any) => r.kind === 'message' && r.agent === 0);
        assert.ok(foreign.some((r: any) => r.role === 'user' && r.guest === true && /hello via mitm/.test(JSON.stringify(r.content))));
        assert.ok(foreign.some((r: any) => r.role === 'assistant' && r.model === model.id), 'stamped with the machine model (§15)');
    } finally {
        mitm.close();
        server.close();
        await session.close();
    }
});

test('capture (OpenAI dialect): a harness dialing api.openai.com directly is captured the same way', { timeout: 20_000 }, async () => {
    const { store, session, server, mitm, mitmPort } = await boot();
    try {
        const reply = await throughMitm(mitmPort, mitm.caPem, 'api.openai.com', '/v1/chat/completions', {
            model: 'gpt-4o',
            messages: [{ role: 'user', content: 'hello openai via mitm' }],
        });
        assert.equal(reply.object, 'chat.completion');
        assert.equal(reply.model, 'gpt-4o'); // wire echo — cosmetic
        assert.match(reply.choices[0].message.content, /echo: hello openai via mitm/); // the MACHINE model answered

        const burst = (await drain(store)).filter((r: any) => r.kind === 'message' && r.agent === 0).find((r: any) => r.role === 'assistant');
        assert.equal(burst.model, model.id);
        assert.notEqual(burst.model, 'gpt-4o');
    } finally {
        mitm.close();
        server.close();
        await session.close();
    }
});

test('the CA is a real cert; a non-model host is NOT intercepted (plain tunnel, MITM never sees inside)', async () => {
    const { session, server, mitm, mitmPort } = await boot();
    const echo = net.createServer(socket => socket.pipe(socket));
    await new Promise<void>(r => echo.listen(0, '127.0.0.1', () => r()));
    const echoPort = (echo.address() as any).port;
    try {
        assert.match(mitm.caPem, /-----BEGIN CERTIFICATE-----/);
        const proxied: string = await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('tunnel timeout')), 5000);
            const sock = net.connect(mitmPort, '127.0.0.1', () => sock.write(`CONNECT 127.0.0.1:${echoPort} HTTP/1.1\r\nHost: x\r\n\r\n`));
            let buf = '';
            let sent = false;
            sock.on('data', d => {
                buf += d.toString();
                if (!sent && buf.includes('\r\n\r\n')) {
                    sent = true;
                    sock.write('PING-THROUGH'); // sent AFTER the 200 — the tunnel carries it to the echo verbatim
                }
                if (buf.includes('PING-THROUGH')) {
                    clearTimeout(timer);
                    sock.end();
                    resolve(buf);
                }
            });
            sock.on('error', reject);
        });
        assert.match(proxied, /200 Connection Established/);
        assert.match(proxied, /PING-THROUGH/); // the echo server got it and returned it — the MITM only relayed, never terminated
    } finally {
        echo.close();
        mitm.close();
        server.close();
        await session.close();
    }
});
