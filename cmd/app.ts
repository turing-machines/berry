#!/usr/bin/env node
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';

// The app's stand — a static file server over the exported web build
// (npx expo export --platform web), and NOTHING else: no proxying, no
// thinking, a pane of glass on a port (GOAL.md: the wire renders, it
// never thinks). The window it serves already knows how to find the
// machine (localhost:9420 by default, editable in its own settings
// card) and the identity service beside it (:8788) — this process
// serves bytes. Installed as a service by cmd/install.ts; run by hand:
//
//   APP_DIST=app/dist node cmd/app.ts
const dist = process.env.APP_DIST ?? 'app/dist';
const port = Number(process.env.APP_PORT ?? 8080);
const host = process.env.APP_HOST ?? '127.0.0.1';

const MIME: Record<string, string> = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
    '.json': 'application/json', '.map': 'application/json', '.ico': 'image/x-icon', '.png': 'image/png',
    '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.woff': 'font/woff', '.woff2': 'font/woff2',
    '.ttf': 'font/ttf', '.txt': 'text/plain; charset=utf-8', '.wasm': 'application/wasm',
};

// One wall: the request may only name files INSIDE the dist —
// normalize first, so no ../ walks out of it.
const server = createServer(async (req, res) => {
    const path = (req.url ?? '/').split('?')[0] ?? '/';
    if (path === '/healthz') {
        // Named, not bare: the installer's probe tells OUR app from any
        // other server squatting the port (the machine's own precedent).
        res.writeHead(200);
        res.end('ratchet-app');
        return;
    }
    const clean = normalize(path).replace(/^(\.\.[/\\])+/, '');
    let file = join(dist, clean);
    try {
        if ((await stat(file)).isDirectory()) file = join(file, 'index.html');
    } catch {
        file = join(dist, 'index.html'); // the SPA fallback: unknown routes are the app's own affair
    }
    try {
        const body = await readFile(file);
        res.writeHead(200, { 'content-type': MIME[extname(file).toLowerCase()] ?? 'application/octet-stream' });
        res.end(body);
    } catch {
        res.writeHead(404);
        res.end('not found');
    }
});

server.listen(port, host, () => {
    console.error(`app: serving ${dist} on http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`);
});
