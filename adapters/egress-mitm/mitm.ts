import http from 'node:http';
import net from 'node:net';
import tls from 'node:tls';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';

// The egress MITM — the transparent-capture face of the harness socket
// (STATION-PLAN M5). A foreign harness that IGNORES base_url and dials a
// provider directly (Codex → api.openai.com) is captured at its TLS
// egress: the proxy terminates TLS for the model hosts with a leaf minted
// under a CA the jail trusts, and FORWARDS the decrypted HTTP to the
// machine's own harness socket — so the same decode / mounted-model /
// foreign-plane path (M1-M4) runs, and the harness gets a reply in the
// provider's dialect, on the MACHINE's model, having never reached the
// provider. Every OTHER host tunnels through untouched (a plain CONNECT
// relay) — the MITM sees only the model hosts it is told to intercept.
//
// It is a THIN front: it adds no decode/encode of its own — it hands the
// plaintext to the local socket, which already speaks both wire faces,
// streams, resolves the foreign plane, and runs the mounted model. The
// secret stays at the machine: the harness carries a dummy key, the MITM
// injects the real socket token at the wire.
//
// node-forge (driver-only, lazy — like pg for the postgres wire) mints
// the CA + per-host leaves in memory. No ambient time: the validity
// window is fixed and the serial is a counter (a serial is not state).

export function openMitm({ target, token, hosts = ['api.anthropic.com', 'api.openai.com'], dir, log }: { target: string; token?: string; hosts?: string[]; dir?: string; log?: any }) {
    const forge = createRequire(import.meta.url)('node-forge');
    const base = target.replace(/\/+$/, '');
    const intercept = new Set(hosts);

    // The CA — its cert is what the jail must TRUST, so it must be STABLE
    // across restarts: a fresh CA every boot would break every jail's
    // trust store. With `dir` it is minted ONCE and reloaded thereafter;
    // without, it lives for the process (a dev machine, a test). Leaves
    // stay in-memory (minted on demand under the stable CA) — the client
    // only checks a leaf is signed by the trusted CA and names the host.
    let caKeys: any;
    let caCert: any;
    const caCertPath = dir !== undefined ? join(dir, 'mitm-ca.crt') : null;
    const caKeyPath = dir !== undefined ? join(dir, 'mitm-ca.key') : null;
    if (caCertPath !== null && caKeyPath !== null && existsSync(caCertPath) && existsSync(caKeyPath)) {
        caCert = forge.pki.certificateFromPem(readFileSync(caCertPath, 'utf8'));
        caKeys = { privateKey: forge.pki.privateKeyFromPem(readFileSync(caKeyPath, 'utf8')), publicKey: caCert.publicKey };
    } else {
        caKeys = forge.pki.rsa.generateKeyPair(2048);
        caCert = forge.pki.createCertificate();
        caCert.publicKey = caKeys.publicKey;
        caCert.serialNumber = '01';
        caCert.validity.notBefore = new Date(0);
        caCert.validity.notAfter = new Date(4102444800000); // ~2100
        const caName = [{ name: 'commonName', value: 'berry egress MITM CA' }];
        caCert.setSubject(caName);
        caCert.setIssuer(caName);
        caCert.setExtensions([{ name: 'basicConstraints', cA: true }, { name: 'keyUsage', keyCertSign: true, digitalSignature: true }]);
        caCert.sign(caKeys.privateKey, forge.md.sha256.create());
        if (caCertPath !== null && caKeyPath !== null) {
            mkdirSync(dir!, { recursive: true });
            writeFileSync(caCertPath, forge.pki.certificateToPem(caCert));
            writeFileSync(caKeyPath, forge.pki.privateKeyToPem(caKeys.privateKey), { mode: 0o600 }); // the signing key never leaves the machine
        }
    }
    const caPem: string = forge.pki.certificateToPem(caCert);

    const leaves = new Map<string, { key: string; cert: string }>();
    const leafFor = (host: string) => {
        let held = leaves.get(host);
        if (held !== undefined) return held;
        const keys = forge.pki.rsa.generateKeyPair(2048);
        const cert = forge.pki.createCertificate();
        cert.publicKey = keys.publicKey;
        cert.serialNumber = (leaves.size + 2).toString(16);
        cert.validity.notBefore = new Date(0);
        cert.validity.notAfter = new Date(4102444800000);
        cert.setSubject([{ name: 'commonName', value: host }]);
        cert.setIssuer(caCert.subject.attributes);
        cert.setExtensions([{ name: 'subjectAltName', altNames: [{ type: 2, value: host }] }]); // type 2 = DNS
        cert.sign(caKeys.privateKey, forge.md.sha256.create());
        held = { key: forge.pki.privateKeyToPem(keys.privateKey), cert: forge.pki.certificateToPem(cert) };
        leaves.set(host, held);
        return held;
    };

    // ONE inner server handles every decrypted request, host-agnostic: it
    // forwards by PATH to the local socket (which resolves the dialect and
    // the plane itself), injecting the socket token and passing the plane
    // header through. The response — JSON or an SSE stream — pipes back
    // verbatim through the TLS the harness thinks is the provider's.
    const inner = http.createServer((creq, cres) => {
        const chunks: Buffer[] = [];
        creq.on('data', chunk => chunks.push(chunk));
        creq.on('end', async () => {
            const body = Buffer.concat(chunks);
            const headers: Record<string, string> = {};
            for (const [key, value] of Object.entries(creq.headers)) {
                if (typeof value !== 'string') continue;
                if (key === 'host' || key === 'content-length' || key === 'connection' || key === 'accept-encoding') continue;
                headers[key] = value;
            }
            if (token !== undefined) headers['x-api-key'] = token; // the real key injected at the wire; the harness carried a dummy
            try {
                const upstream = await fetch(`${base}${creq.url}`, {
                    method: creq.method ?? 'POST',
                    headers,
                    ...(creq.method === 'GET' || creq.method === 'HEAD' ? {} : { body }),
                });
                const out: Record<string, string> = {};
                upstream.headers.forEach((value, key) => {
                    if (key === 'content-length' || key === 'transfer-encoding') return;
                    out[key] = value;
                });
                cres.writeHead(upstream.status, out);
                if (upstream.body !== null) {
                    const reader = upstream.body.getReader();
                    for (;;) {
                        const { done, value } = await reader.read();
                        if (done) break;
                        cres.write(Buffer.from(value));
                    }
                }
                cres.end();
            } catch (fault) {
                log?.emit?.('warn', 'mitm-forward-failed', { reason: String(fault) });
                if (!cres.headersSent) cres.writeHead(502, { 'content-type': 'application/json' });
                cres.end('{"error":"the machine wire did not answer"}');
            }
        });
    });

    const proxy = http.createServer((_req, res) => {
        res.writeHead(405, { 'content-type': 'text/plain' });
        res.end('egress-mitm: HTTPS via CONNECT only');
    });
    proxy.on('connect', (req, clientSocket) => {
        clientSocket.on('error', () => {});
        const [rawHost, portStr] = (req.url ?? '').split(':');
        const host = rawHost ?? '';
        const port = Number(portStr || 443);
        if (!intercept.has(host)) {
            // NOT a model host — a plain relay, the MITM never sees inside
            const up = net.connect(port, host, () => {
                clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
                up.pipe(clientSocket);
                clientSocket.pipe(up);
            });
            up.on('error', () => clientSocket.destroy());
            return;
        }
        // a model host — terminate TLS with its leaf and forward decrypted
        clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        const { key, cert } = leafFor(host);
        const tlsSocket = new tls.TLSSocket(clientSocket, { isServer: true, key, cert });
        tlsSocket.on('error', () => {});
        inner.emit('connection', tlsSocket);
    });

    return {
        caPem, // the CA the jail must trust (mounted / NODE_EXTRA_CA_CERTS)
        listen(listenPort: number, listenHost?: string): Promise<any> {
            return new Promise(resolve => proxy.listen(listenPort, listenHost, () => resolve(proxy)));
        },
        address() {
            return proxy.address();
        },
        close() {
            proxy.close();
            inner.close();
        },
    };
}
