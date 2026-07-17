import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { FsStore } from '../adapters/store-fs/index.ts';

// The MCP SERVER — the resident's protocol kind (docs/TRANSPORT.md;
// its raw sibling, the SERVICE, is test/service.test.ts): the machine
// speaks the JSON-RPC handshake, lists the server's tools as
// "name/tool" bindings — they RIDE the wire while the server stands
// (connect() is the consent) and are called directly as name__tool
// (the wire is the one invocation surface) — and routes its
// notifications to its WEARERS' mail (the ears follow the kit — a
// "name/*" kit line gives an agent hands AND ears; who called
// connect() is journal provenance, never routing). Residents are
// asynchronous PROCESSES, so these tests drive the world EVENT-DRIVEN (a
// resident's notification, a tool answer, or its death is the clock)
// rather than through the filler-park harness — hammering an agent with
// filler bursts starves the child's IO, exactly the poll-loop pathology
// the door abolishes. A real agent parks and idles; the tests model that.
process.env.MODEL = 'stub';
process.env.EMBED_URL = 'stub';

const { Machine } = await import('../machine/index.ts');
const { openSession } = await import('../actors/index.ts');
const { drive } = await import('./harness.ts');
const { HostComputer } = await import('../adapters/computer-host/index.ts');
const { DAEMON } = await import('../core/store/index.ts');
const { model } = await import('../adapters/model/index.ts');
const { openEmbedder } = await import('../adapters/embed-http/index.ts');
const { connectMcp } = await import('../adapters/mcp-sdk/index.ts');
const embedder = await openEmbedder();

import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const scratch = async () => join(await mkdtemp(join(tmpdir(), 'ratchet-mcp-test-')), 'archive.jsonl');
const journalOf = (path: any) => readFileSync(path, 'utf8').trim().split('\n').map((s: string) => JSON.parse(s));
const of = (events: any[], name: string) => events.filter(e => e.event === name);

// One minimal MCP server, its behaviour chosen by argv[2] (the connect
// door's `args`): it speaks the stdio JSON-RPC handshake, lists one tool
// (echo), and then —
//   persist    stays alive, answering tools/call (the default)
//   chirp      emits two notifications and exits 0 (its death is the clock)
//   exit3      emits one notification and exits 3 (a nonzero death letter)
//   custom     emits ONE notification on a CUSTOM method and exits 0 — its
//              method (minus notifications/) rides as the letter's name
//   show       emits ONE notification whose params.content carries a text
//              block AND an image block (the tools/call content dialect),
//              then stays alive — the media-letter case: the bytes land on
//              the blob plane and the wearer SEES the picture
//   resource   advertises resources.subscribe, lists one resource, and on
//              subscribe pushes resources/updated for the watched URI AND an
//              unwatched one — only the watched wakes the wearer (attention)
//   split      emits ONE notification whose frame is written in two stdout
//              chunks cut inside a 3-byte CJK character, then stays alive —
//              the multibyte-seam regression (the shared line framer holds it)
//   reroster   after answering its FIRST tools/call, grows a `fresh` tool and
//              sends notifications/tools/list_changed — the roster-follows-
//              the-protocol case (the machine must re-list, per MCP)
// The behaviour fires AFTER tools/list — the last handshake step — so the
// resident is fully stood before it chirps or dies.
const MCP_BODY = `#!/usr/bin/env node
const mode = process.argv[2] || 'persist';
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
const notify = (d) => send({ jsonrpc: '2.0', method: 'notifications/message', params: { data: d } });
const TOOLS = [
  { name: 'echo', description: 'echoes text', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } },
  { name: 'strict', description: 'needs a must', inputSchema: { type: 'object', required: ['must'], properties: { must: { type: 'string' } } } },
];
let buf = '';
process.stdin.on('data', (c) => {
  buf += c;
  for (;;) {
    const i = buf.indexOf('\\n'); if (i < 0) break;
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    if (!line) continue;
    let msg; try { msg = JSON.parse(line); } catch { continue; }
    if (msg.method === 'initialize') send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-06-18', capabilities: mode === 'resource' ? { tools: {}, resources: { subscribe: true } } : { tools: {} }, serverInfo: { name: 'fixture', version: '1' } } });
    else if (msg.method === 'tools/list') { send({ jsonrpc: '2.0', id: msg.id, result: { tools: TOOLS } }); if (mode === 'chirp') { notify('chirp-one'); notify('chirp-two'); process.exit(0); } if (mode === 'exit3') { notify('starting'); process.exit(3); } if (mode === 'custom') { send({ jsonrpc: '2.0', method: 'notifications/chat/attachment', params: { data: 'a snapshot arrived' } }); process.exit(0); } if (mode === 'show') { send({ jsonrpc: '2.0', method: 'notifications/chat/sticker', params: { content: [{ type: 'text', text: 'a sticker arrived' }, { type: 'image', data: Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').toString('base64'), mimeType: 'image/png' }] } }); } if (mode === 'split') { const t = '你好 🐾 世界'; const frame = Buffer.from(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/message', params: { data: t } }) + '\\n', 'utf8'); const at = frame.indexOf(Buffer.from('世', 'utf8')) + 1; process.stdout.write(frame.subarray(0, at)); setTimeout(() => process.stdout.write(frame.subarray(at)), 20); } }
    else if (msg.method === 'tools/call') { const a = (msg.params && msg.params.arguments) || {}; if (mode === 'reroster' && !globalThis.swapped) { globalThis.swapped = true; TOOLS.push({ name: 'fresh', description: 'born after the handshake', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } }); setTimeout(() => send({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' }), 5); } if (a.media) { send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'snapshot + chime' }, { type: 'image', data: Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').toString('base64'), mimeType: 'image/png' }, { type: 'audio', data: Buffer.from('494433', 'hex').toString('base64'), mimeType: 'audio/mpeg' }] } }); } else { send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'heard: ' + (a.text || '') }] } }); } }
    else if (msg.method === 'resources/list') send({ jsonrpc: '2.0', id: msg.id, result: { resources: [{ uri: 'file:///watched', name: 'watched' }] } });
    else if (msg.method === 'resources/subscribe') { send({ jsonrpc: '2.0', id: msg.id, result: {} }); setTimeout(() => { send({ jsonrpc: '2.0', method: 'notifications/resources/updated', params: { uri: 'file:///watched' } }); send({ jsonrpc: '2.0', method: 'notifications/resources/updated', params: { uri: 'file:///other' } }); }, 10); }
    else if (msg.method === 'ping') send({ jsonrpc: '2.0', id: msg.id, result: {} });
    else if (msg.id !== undefined && msg.id !== null) send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'unknown' } });
  }
});
`;

const recordMcp = (name: string) => 'stub:record ' + JSON.stringify({ name, body: MCP_BODY });
// a resident's tools are WORN, never automatic — the boot agent
// dresses itself with a kit line before calling server__tool.
const dressInit = (entry: string) => 'stub:record ' + JSON.stringify({ name: 'init', body: `---\ntools:\n  - ${entry}\n---\nYou are the boot agent.` });
const standMcp = (name: string, mode: string) => 'stub:connect ' + JSON.stringify({ name, args: [mode] });

// The network twin of MCP_BODY — a minimal remote MCP server over
// Streamable HTTP: it answers the handshake, lists one `echo` tool,
// replies to tools/call, and pushes one notification on the standalone
// GET (a remote bridge's wake). connect(name, url) rides the injected
// MCP client (adapters/mcp-sdk) to reach it — no recorded body, no local process.
function mcpHttpServer() {
    const open = new Set<any>();
    const server = createServer((req, res) => {
        if (req.method === 'GET') {
            res.writeHead(200, { 'content-type': 'text/event-stream' });
            open.add(res);
            res.on('close', () => open.delete(res));
            res.write(`data: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/message', params: { data: 'remote hello' } })}\n\n`);
            return;
        }
        if (req.method === 'DELETE') {
            res.writeHead(200);
            res.end();
            return;
        }
        let body = '';
        req.on('data', c => (body += c));
        req.on('end', () => {
            const msg = JSON.parse(body);
            if (msg.method === 'initialize') {
                res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'remote-sess' });
                res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'weather-http', version: '1' } } }));
            } else if (msg.method === 'tools/list') {
                res.writeHead(200, { 'content-type': 'application/json' });
                res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'echo', description: 'echoes text', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } }] } }));
            } else if (msg.method === 'tools/call') {
                res.writeHead(200, { 'content-type': 'application/json' });
                res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'heard: ' + (msg.params?.arguments?.text ?? '') }] } }));
            } else {
                res.writeHead(202);
                res.end();
            }
        });
    });
    return { server, open };
}

const closeServer = async (server: any, open: Set<any>) => {
    for (const r of open)
        try {
            r.end();
        } catch {
            /* already closing */
        }
    server.closeAllConnections?.();
    await new Promise<void>(r => server.close(() => r()));
};

// Record the MCP server, stand it in a mode, and let an event predicate
// close the world — the resident's own notifications, tool answers and
// death are the clock (no filler, no poll). A standing server's tools
// RIDE the wire from the next burst (connect() is the consent),
// so a close script keys its first phase on the connect event and calls
// server__tool directly.
// wear: true dresses the boot agent with "name/*" BEFORE standing the
// resident (the ears follow the kit) — the shape every test that
// expects a notification to LAND must take, because a resident may speak
// the moment it stands and ears resolve per delivery, never at attach.
async function residentRun({ name, mode, store, boot, computer = new HostComputer(), policy = {}, wear = false, close }: { name: string; mode: string; store?: any; boot?: any; computer?: any; policy?: any; wear?: boolean; close: any }) {
    const events: any[] = [];
    let stood = false;
    let dressed = false;
    // declared before construction: a mounted boot map may fire a
    // boot-fallback event from the constructor itself, before the
    // assignment lands — the handler must not trip over the TDZ
    let machine: any;
    machine = new Machine({
        model,
        embedder,
        computer,
        mcp: connectMcp,
        boot,
        store,
        sink: () => {},
        policy: { COMPACT_THRESHOLD: 4000, CONTEXT_WINDOW: 12000, BOOT_RESIDENTS: 0, ...policy },
        on: (event: any, d: any) => {
            events.push({ event, ...d });
            if (event === 'park' && d.agent === machine.fg && !stood) {
                stood = true;
                machine.port.put(wear ? dressInit(`${name}/*`) : standMcp(name, mode));
            } else if (wear && !dressed && event === 'bind' && d.binding?.name === 'init') {
                dressed = true;
                machine.port.put(standMcp(name, mode));
            } else if (close(event, d, events, machine)) {
                machine.port.close();
            }
        },
    });
    await machine.restore();
    // the deadman: a close predicate that never fires must FAIL the test
    // in seconds (its asserts see a truncated context), never hang the
    // suite — the per-test timeout is the outer belt, this is the inner
    const watchdog = setTimeout(() => machine.port.close(), 8000);
    (watchdog as any).unref?.();
    await machine.run(recordMcp(name));
    clearTimeout(watchdog);
    return { machine, events };
}

test('the door walls: a resident runs RECORDED code only', async () => {
    const { machine } = await drive(Machine, {
        computer: new HostComputer(),
        input: 'stub:connect {"name":"ghost"}', // nothing recorded under it
        lines: ['done'],
    });
    const context = JSON.stringify(machine.agents.get(machine.fg).m.read());
    assert.match(context, /nothing recorded under/);
    assert.match(context, /ghost/);
});

test('a recorded text (no #!) refuses to stand — a resident is a program', async () => {
    const { machine } = await drive(Machine, {
        computer: new HostComputer(),
        input: 'stub:record {"name":"prose","body":"just a note, not code"}',
        lines: ['stub:connect {"name":"prose"}', 'done'],
    });
    const context = JSON.stringify(machine.agents.get(machine.fg).m.read());
    assert.match(context, /is not code/);
});

test('a machine composed WITHOUT the MCP connector refuses connect by that name — never blamed on the server', async () => {
    // the one composition drive() does not make: no mcp dep at all
    const queue = [`stub:connect ${JSON.stringify({ name: 'srv' })}`, 'done'];
    const machine: any = new Machine({
        model,
        embedder,
        computer: new HostComputer(),
        sink: () => {},
        policy: { COMPACT_THRESHOLD: 4000, CONTEXT_WINDOW: 12000, BOOT_RESIDENTS: 0 },
        on: (event: any, d: any) => {
            if (event === 'park' && d.agent === machine.fg) {
                if (queue.length > 0) machine.port.put(queue.shift());
                else machine.port.close();
            }
        },
    });
    await machine.restore();
    await machine.run(`stub:record ${JSON.stringify({ name: 'srv', body: '#!/bin/sh\ncat' })}`);
    const context = JSON.stringify(machine.agents.get(machine.fg).m.read());
    // the cause is the MACHINE's own missing hardware, said as such — a
    // model told "the server did not start" debugs a healthy server
    assert.match(context, /no MCP connector mounted/);
    assert.doesNotMatch(context, /did not start/);
});

test("a server that dies during the handshake leaves its LAST WORDS in the refusal — evidence, not a shrug", async () => {
    const { machine } = await drive(Machine, {
        computer: new HostComputer(),
        input: `stub:record ${JSON.stringify({ name: 'deadborn', body: '#!/bin/sh\necho boom-evidence >&2\nexit 7' })}`,
        lines: [`stub:connect ${JSON.stringify({ name: 'deadborn' })}`, 'done'],
    });
    const context = JSON.stringify(machine.agents.get(machine.fg).m.read());
    assert.match(context, /connect failed/);
    assert.match(context, /boom-evidence/); // the server's own stderr rode the answer
    assert.match(context, /exit 7/); // and so did the honest exit
});

test("a resident's notifications arrive as its wearer's mail, and its exit tombstones + reports", async () => {
    const store = await scratch();
    const { machine, events } = await residentRun({
        name: 'chirper',
        mode: 'chirp',
        wear: true, // the ears follow the kit — dressed before the stand, or the chirps drop
        store: new FsStore(store),
        close: (event: any) => event === 'resident-exit',
    });
    const context = JSON.stringify(machine.agents.get(machine.fg).m.read());
    // the notifications rode as LETTERS on the letter door (the receive canon):
    // a tool_use naming the sender (via + from), its tool_result the words —
    // the one container the model cannot forge in its own answer
    assert.match(context, /"meta":\{"letter":\{"via":"resident","from":"chirper"\}\}/);
    assert.match(context, /"type":"text","text":"chirp-one"/);
    assert.match(context, /chirp-two/);
    // the death arrived as a letter too — the exit code named
    assert.match(context, /resident chirper@v1 exited \(exit 0\)/); // the letter names the VERSION that died — a late letter must not read as the next incarnation dying
    assert.ok(of(events, 'connect').length >= 1, 'the stand was glassed');
    assert.ok(of(events, 'resident-mail').length >= 2, 'both notifications glassed as mail');
    // the journal carries the self-exit tombstone and NO stand — a
    // recorded stdio MCP's existence is the kit's to govern, never a
    // journal fact (machine/reconcile.ts)
    const records = journalOf(store).filter(r => r.kind === DAEMON);
    assert.ok(!records.some(r => r.name === 'chirper' && !r.tombstone), 'a stdio MCP stand is not journaled — the kit governs');
    assert.ok(records.some(r => r.name === 'chirper' && r.tombstone), 'the exit tombstoned');
});

test('a custom notification method rides as the letter name — structure the source gave, no longer discarded', async () => {
    // The generic wake channel (notifications/message) carries no event kind;
    // a CUSTOM method names the event. The method rides (minus the
    // notifications/ namespace) as the letter's
    // `name`, so the agent can branch on the event kind. The method is
    // UNTRUSTED source data, never a machine routing input.
    const { machine } = await residentRun({
        name: 'tg',
        mode: 'custom',
        wear: true,
        close: (event: any) => event === 'resident-exit',
    });
    const context = JSON.stringify(machine.agents.get(machine.fg).m.read());
    // via/from are machine-stamped; name is the source's event kind, stripped
    // of the notifications/ namespace
    assert.match(context, /"meta":\{"letter":\{"via":"resident","from":"tg","name":"chat\/attachment"\}\}/);
    assert.match(context, /a snapshot arrived/); // the body rode as the content
});

test('a notification carrying media content blocks lands as a MEDIA letter — the wearer SEES what a bridge relays', async () => {
    // Media rides mail exactly as it rides a tool result: params.content
    // speaks the tools/call content dialect (core/mcp notifyContent), the
    // bytes land on the blob plane (landMedia — the one rite), and the
    // letter arrives with the label in its text and the ref block beside
    // its tool_result — no download-record-lookup dance on the reading side.
    const store = new FsStore(await scratch());
    const { machine, events } = await residentRun({
        name: 'shower',
        mode: 'show',
        wear: true,
        store,
        close: (event: any, d: any) => event === 'resident-mail' && d.name === 'shower',
    });
    const m = machine.agents.get(machine.fg).m.read();
    const context = JSON.stringify(m);
    // the letter names its sender and the source's event kind
    assert.match(context, /"meta":\{"letter":\{"via":"resident","from":"shower","name":"chat\/sticker"\}\}/);
    // the words AND the label ride the tool_result's text
    assert.match(context, /a sticker arrived/);
    assert.match(context, /\[image sha256:[0-9a-f]{64} · image\/png\]/);
    // the ref block rides BESIDE the tool_result — structure on M, not prose
    const rider = m
        .filter((msg: any) => Array.isArray(msg.content))
        .flatMap((msg: any) => msg.content)
        .find((b: any) => b.type === 'image' && typeof b.ref === 'string');
    assert.ok(rider !== undefined, 'the delivery carries a media ref block');
    // the bytes are ON the plane — the address dereferences
    assert.ok((await store.get(rider.ref)) != null, 'the blob plane holds the landed bytes');
    // the glass said the mail with its media (the window draws the picture)
    assert.ok(of(events, 'op').some((e: any) => e.name === 'letter' && Array.isArray(e.media) && e.media.length > 0), 'the op event carries the media as structure');
    machine.port.close();
});

test('resource subscription: resources/updated wakes ONLY for a subscribed URI — attention, not a blanket wake', async () => {
    // The "what wakes me" axis: the server advertises resources.subscribe, so
    // the machine lists its resources and subscribes (file:///watched). When
    // the resident then pushes an update for the watched URI it wakes the
    // wearer as a letter named by its method; an update for an UNsubscribed
    // URI (file:///other) is dropped — attention the machine never asked for
    // never becomes context weight.
    const { machine, events } = await residentRun({
        name: 'watcher',
        mode: 'resource',
        wear: true,
        close: (event: any, d: any) => event === 'resident-mail' && d.name === 'watcher',
    });
    const m = machine.agents.get(machine.fg).m.read();
    // the subscribed resource's change rode as a letter, named by its method
    assert.match(JSON.stringify(m), /"meta":\{"letter":\{"via":"resident","from":"watcher","name":"resources\/updated"\}\}/);
    // examine the DELIVERIES (the letters' payloads), not the whole blob —
    // the recorded server BODY names both URIs in its source, so a raw
    // string search would false-positive; a letter's URI rides its text
    const delivered = m
        .filter((msg: any) => msg.role === 'user' && msg.meta?.letter != null && Array.isArray(msg.content))
        .flatMap((msg: any) => msg.content)
        .filter((b: any) => b.type === 'text')
        .map((b: any) => String(b.text));
    assert.ok(delivered.some((c: any) => c.includes('file:///watched')), 'the watched resource change arrived as a letter');
    // the UNsubscribed resource's change never reached the author
    assert.ok(!delivered.some((c: any) => c.includes('file:///other')), 'an unsubscribed resource update is dropped — not a blanket wake');
    assert.ok(of(events, 'resident-mail').some((e: any) => e.name === 'watcher'), 'the watched update woke the wearer as mail');
    machine.port.close();
});

test('a resident notification survives a multibyte character split across chunk boundaries', async () => {
    // The fixture writes ONE notifications/message frame in TWO stdout
    // writes, cut inside a 3-byte CJK character — the exact shape a large
    // payload takes when the OS pipe splits it mid-character. The shared
    // line framer holds the seam; a per-chunk decode would rot
    // a split char to U+FFFD before it ever reached the wearer's mail.
    const { machine } = await residentRun({
        name: 'splitter',
        mode: 'split',
        wear: true,
        close: (event: any, d: any) => event === 'resident-mail' && d.name === 'splitter',
    });
    const context = JSON.stringify(machine.agents.get(machine.fg).m.read());
    assert.match(context, /你好 🐾 世界/); // intact — the characters survived the split
    assert.ok(!context.includes('�'), 'no U+FFFD replacement char reached the mail');
    machine.port.close();
});

test('a nonzero exit rides in the death letter', async () => {
    const { machine, events } = await residentRun({
        name: 'quitter',
        mode: 'exit3',
        wear: true, // the death letter goes where the life's letters went — the wearers
        close: (event: any) => event === 'resident-exit',
    });
    const context = JSON.stringify(machine.agents.get(machine.fg).m.read());
    assert.match(context, /resident quitter@v1 exited \(exit 3\)/);
    assert.equal(of(events, 'resident-exit')[0].exit, 3);
});

test('an explicit stop kills a live resident and tombstones it', async () => {
    const store = await scratch();
    let stopped = false;
    const { events } = await residentRun({
        name: 'talker',
        mode: 'persist',
        store: new FsStore(store),
        // the stand proves it is up (the handshake completed) → stop it once
        close: (event: any, _d: any, _events: any, machine: any) => {
            if (event === 'connect' && !stopped) {
                stopped = true;
                machine.port.put('stub:connect {"name":"talker","stop":true}');
                return false;
            }
            return event === 'resident-exit';
        },
    });
    const records = journalOf(store).filter(r => r.kind === DAEMON);
    assert.ok(!records.some(r => r.name === 'talker' && !r.tombstone), 'a stdio MCP stand is not journaled — the kit governs');
    assert.ok(records.some(r => r.name === 'talker' && r.tombstone), 'the stop tombstoned');
    assert.equal(of(events, 'resident-exit')[0].killed, 'stopped');
    // A death has ONE author — the close wire: exactly one tombstone,
    // one report, whichever hand sent the kill.
    assert.equal(records.filter(r => r.name === 'talker' && r.tombstone).length, 1, 'one tombstone per death');
    assert.equal(of(events, 'resident-exit').length, 1, 'one death report');
});

test("the request/response lane: a standing resident's tool RIDES the wire; the legacy call path redirects in words", async () => {
    let phase = 0;
    const { machine, events } = await residentRun({
        name: 'echo-srv',
        mode: 'persist',
        close: (event: any, d: any, _events: any, machine: any) => {
            if (event === 'connect' && phase === 0) {
                phase = 1; // standing — now WEAR its roster (the kit is the one path)
                machine.port.put(dressInit('echo-srv/*'));
                return false;
            }
            if (event === 'bind' && d.binding?.name === 'init' && phase === 1) {
                phase = 2; // worn — call it on the wire
                machine.port.put('stub:echo-srv__echo {"text":"ping"}');
                return false;
            }
            if (event === 'exec' && d.label === 'echo-srv/echo' && phase === 2) {
                phase = 3; // the wire answered — the legacy path must now redirect, not dispatch
                machine.port.put('stub:exec {"name":"echo-srv/echo","input":{"text":"ping"}}');
                return false;
            }
            return event === 'call-refused' && d.label === 'echo-srv/echo';
        },
    });
    const context = JSON.stringify(machine.agents.get(machine.fg).m.read());
    assert.match(context, /heard: ping/); // the worn tool answered as a tool_result
    assert.ok(of(events, 'exec').some(e => e.label === 'echo-srv/echo'), 'the tool call was glassed under its entry label');
    // the redirect names the kit path — one invocation surface
    assert.match(context, /worn through a kit line/);
    assert.match(context, /echo-srv__echo/);
    assert.equal((context.match(/heard: ping/g) ?? []).length, 1, 'the legacy path never dispatched a second call');
    machine.port.close();
});

test('the resident guard: calling a standing server by its BARE name redirects to its tools, never a second one-shot copy', async () => {
    let asked = false;
    const { machine, events } = await residentRun({
        name: 'echo-srv',
        mode: 'persist',
        // once it stands, call the SERVER name itself (not name/tool) — the
        // foot-gun a call by a bare recorded name would hit; the guard must
        // refuse and point at the real tool surface, never run a second copy
        close: (event: any, d: any, _events: any, machine: any) => {
            if (event === 'connect' && !asked) {
                asked = true;
                machine.port.put('stub:exec {"name":"echo-srv"}');
                return false;
            }
            return event === 'call-refused' && d.label === 'echo-srv';
        },
    });
    const context = JSON.stringify(machine.agents.get(machine.fg).m.read());
    assert.match(context, /stands as a resident \(an MCP server\)/);
    assert.match(context, /echo-srv\/echo/); // it names the real tool surface
    // the refusal is a control answer, never an execution: no tool_result
    // carrying an executed body's output ("heard: …" would be the echo tool
    // actually running) — only the refusal text and the recorded source
    assert.doesNotMatch(context, /"content":"heard: /);
    assert.ok(of(events, 'exec-refused').some(e => e.label === 'echo-srv'), 'the guard refused and glassed it');
    machine.port.close();
});

test('a resident returning inline media lands it on the blob plane: labels render in chat, both ride M as blocks, the wire filters', async () => {
    let asked = false;
    let called = false;
    const { machine } = await residentRun({
        name: 'cam',
        mode: 'persist',
        store: new FsStore(await scratch()),
        // once it stands, call its tool asking for media; close when glassed
        close: (event: any, d: any, _events: any, machine: any) => {
            if (event === 'connect' && !asked) {
                asked = true;
                machine.port.put(dressInit('cam/*'));
                return false;
            }
            if (event === 'bind' && d.binding?.name === 'init' && !called) {
                called = true;
                machine.port.put('stub:cam__echo {"media":true}');
                return false;
            }
            return event === 'exec' && d.label === 'cam/echo';
        },
    });
    const context = JSON.stringify(machine.agents.get(machine.fg).m.read());
    // both media labels ride the tool_result text -> the chat renders each player
    assert.match(context, /\[image sha256:[0-9a-f]{64} · image\/png\]/);
    assert.match(context, /\[audio sha256:[0-9a-f]{64} · audio\/mpeg\]/);
    // BOTH ride back as ref blocks — structure on M for every modality
    // (mediaBlock is total); whether the model perceives one is the WIRE's
    // decision (core/blob rehydrate drops the audio block at the request —
    // the provider takes none — and its label speaks for it there)
    assert.match(context, /"type":"image","ref":"sha256:[0-9a-f]{64}"/);
    assert.match(context, /"type":"audio","ref":"sha256:[0-9a-f]{64}"/);
    machine.port.close();
});

test('a resident tool call is checked against its declared schema: a missing required param refuses before dispatch, naming what is missing', async () => {
    let asked = false;
    let called = false;
    const { machine } = await residentRun({
        name: 'srv',
        mode: 'persist',
        // call the strict tool with a MISNAMED field — the door knows the
        // schema and refuses before the resident sees the cryptic downstream
        close: (event: any, d: any, _events: any, machine: any) => {
            if (event === 'connect' && !asked) {
                asked = true;
                machine.port.put(dressInit('srv/*'));
                return false;
            }
            if (event === 'bind' && d.binding?.name === 'init' && !called) {
                called = true;
                machine.port.put('stub:srv__strict {"wrong":"x"}');
                return false;
            }
            return event === 'call-refused' && d.label === 'srv/strict';
        },
    });
    const context = JSON.stringify(machine.agents.get(machine.fg).m.read());
    assert.match(context, /input does not match srv\/strict's declared schema/); // the contract named
    assert.match(context, /input\.must: required but absent/); // what is absent, at its exact path
    assert.match(context, /You gave: wrong/); // what was sent instead
    machine.port.close();
});

test('a resident tool call with a MISTYPED argument refuses before dispatch — the fault named at its exact path', async () => {
    // The full conformance half of the schema reflex (core/schema): the
    // declared contract says `must` is a string; an array has no
    // equivalent string reading (coerce leaves it), so it refuses at
    // the door, named down to the path — not discovered as the server's
    // downstream error a network hop later.
    let asked = false;
    let called = false;
    const { machine } = await residentRun({
        name: 'typed',
        mode: 'persist',
        close: (event: any, d: any, _events: any, machine: any) => {
            if (event === 'connect' && !asked) {
                asked = true;
                machine.port.put(dressInit('typed/*'));
                return false;
            }
            if (event === 'bind' && d.binding?.name === 'init' && !called) {
                called = true;
                machine.port.put('stub:typed__strict {"must":[1]}');
                return false;
            }
            return event === 'call-refused' && d.label === 'typed/strict';
        },
    });
    const context = JSON.stringify(machine.agents.get(machine.fg).m.read());
    assert.match(context, /input\.must: expected string, got array/);
    assert.match(context, /Nothing was dispatched/);
    machine.port.close();
});

test('a scalar in the wrong JSON dress dispatches — coerced to the declared type, no refusal round-trip', async () => {
    // The reading half of the reflex (core/schema coerce): the model
    // wrote 42 where the contract says string — the same value in
    // another wire representation, re-read at the dispatch boundary
    // (the rehydrate precedent). One call, no burned burst; M keeps
    // the model's own tool_use verbatim.
    let asked = false;
    let called = false;
    const { machine } = await residentRun({
        name: 'dressed',
        mode: 'persist',
        close: (event: any, d: any, _events: any, machine: any) => {
            if (event === 'connect' && !asked) {
                asked = true;
                machine.port.put(dressInit('dressed/*'));
                return false;
            }
            if (event === 'bind' && d.binding?.name === 'init' && !called) {
                called = true;
                machine.port.put('stub:dressed__echo {"text":42}');
                return false;
            }
            return event === 'exec' && d.label === 'dressed/echo';
        },
    });
    const context = JSON.stringify(machine.agents.get(machine.fg).m.read());
    assert.match(context, /heard: 42/); // the server received the string "42" — dispatched first try
    assert.match(context, /"text":42/); // and M still carries the model's own spelling (one author)
    machine.port.close();
});

test('a server-sent notifications/initialized is protocol upkeep, never mail — the author does not wake to "{}"', async () => {
    // By spec `initialized` is the CLIENT's word; a non-conforming server
    // that echoes it (agents WILL write such servers — a
    // hand-rolled resident that emits it on boot burns the author's
    // burst waking to an empty letter) is the machine's business, not
    // the author's.
    const { wakeName } = await import('../core/mcp/index.ts');
    assert.equal(wakeName(new Set(), 'notifications/initialized', {}), null);
    // the generic channel still wakes — the wall is exact, not broad
    assert.deepEqual(wakeName(new Set(), 'notifications/message', { data: 'hi' }), { name: undefined });
});

test('tools/list_changed re-lists the roster: a tool born after the handshake becomes callable, per the protocol', async () => {
    // The MCP-prescribed answer to notifications/tools/list_changed is a
    // fresh tools/list — a dropped one leaves the machine holding a STALE
    // CONTRACT: the new tool refuses as undeclared, and the schema reflex
    // (core/schema) would adjudicate inputs against yesterday's shapes.
    // The fixture grows a `fresh` tool after its first call and notifies;
    // the machine must re-list (resident-relist) and dispatch the newborn.
    let phase = 0;
    const { machine, events } = await residentRun({
        name: 'rr',
        mode: 'reroster', // fresh is a STUB until the roster moves — the wire stays valid either way
        close: (event: any, d: any, _events: any, machine: any) => {
            if (event === 'connect' && phase === 0) {
                phase = 1; // standing — wear the whole roster, tracked
                machine.port.put(dressInit('rr/*'));
                return false;
            }
            if (event === 'bind' && d.binding?.name === 'init' && phase === 1) {
                phase = 2; // worn over the ORIGINAL roster — poke it to trigger the swap
                machine.port.put('stub:rr__echo {"text":"poke"}');
                return false;
            }
            if (event === 'resident-relist' && phase === 2) {
                phase = 3; // the roster moved — the newborn must dispatch over the fresh schema
                machine.port.put('stub:rr__fresh {"text":"roster-proof"}');
                return false;
            }
            return event === 'exec' && d.label === 'rr/fresh';
        },
    });
    const relist = of(events, 'resident-relist').find((e: any) => e.name === 'rr');
    assert.ok(relist, 'the machine re-listed on tools/list_changed');
    assert.deepEqual(relist.added, ['fresh']); // the change is said, named
    assert.deepEqual(relist.removed, []);
    const context = JSON.stringify(machine.agents.get(machine.fg).m.read());
    assert.match(context, /heard: roster-proof/); // the newborn tool dispatched over the FRESH roster
    machine.port.close();
});

test('a call with keys OUTSIDE the declared schema goes through — and the contract drift is SAID, never walled', async () => {
    // The other half of the schema check: `required` refuses what is
    // missing; undeclared keys ride through (MCP servers may accept
    // extras) but the machine names them beside the result — a tool
    // may declare `format` while its handler takes `fmt`, and the
    // working spelling is invisible in the contract.
    let asked = false;
    let called = false;
    const { machine } = await residentRun({
        name: 'loose',
        mode: 'persist',
        close: (event: any, d: any, _events: any, machine: any) => {
            if (event === 'connect' && !asked) {
                asked = true;
                machine.port.put(dressInit('loose/*'));
                return false;
            }
            if (event === 'bind' && d.binding?.name === 'init' && !called) {
                called = true;
                machine.port.put('stub:loose__strict {"must":"x","fmt":"mp3"}');
                return false;
            }
            return event === 'exec' && d.label === 'loose/strict';
        },
    });
    const context = JSON.stringify(machine.agents.get(machine.fg).m.read());
    assert.match(context, /heard: /); // the call went THROUGH — a note is not a wall
    assert.match(context, /note: fmt is not in loose\/strict's declared schema/);
    machine.port.close();
});

test('one resident per name: a second stand under the same name refuses', async () => {
    let asked = false;
    const { machine } = await residentRun({
        name: 'twin',
        mode: 'persist',
        close: (event: any, _d: any, _events: any, machine: any) => {
            if (event === 'connect' && !asked) {
                asked = true;
                machine.port.put(standMcp('twin', 'persist')); // already stands
                machine.port.put('stub:connect {"name":"twin","stop":true}');
                return false;
            }
            return event === 'resident-exit';
        },
    });
    const context = JSON.stringify(machine.agents.get(machine.fg).m.read());
    assert.match(context, /already stands/);
});

test('the residents quota walls the count', async () => {
    // DAEMONS=1: one stands, a second recorded server is refused at the wall.
    let asked = false;
    const { machine } = await residentRun({
        name: 'first',
        mode: 'persist',
        policy: { DAEMONS: 1 },
        close: (event: any, _d: any, _events: any, machine: any) => {
            if (event === 'connect' && !asked) {
                asked = true;
                machine.port.put(recordMcp('second'));
                machine.port.put(standMcp('second', 'persist')); // over the wall
                machine.port.put('stub:connect {"name":"first","stop":true}');
                return false;
            }
            return event === 'resident-exit';
        },
    });
    const context = JSON.stringify(machine.agents.get(machine.fg).m.read());
    assert.match(context, /1 residents is the wall/);
});

test('a computer that cannot hold residents refuses honestly', async () => {
    const callOnly = { exec: async () => ({ out: '', err: '', exit: 0, ms: 1, killed: null }) };
    const { machine } = await drive(Machine, {
        computer: callOnly,
        input: 'stub:record {"name":"stander","body":"#!/usr/bin/env node\\nsetInterval(()=>{},1000)\\n"}',
        lines: ['stub:connect {"name":"stander"}', 'done'],
    });
    const context = JSON.stringify(machine.agents.get(machine.fg).m.read());
    assert.match(context, /cannot hold residents/);
});

test('a WORN resident rises again at restore — the kit carries its standing through power-off', async () => {
    const store = await scratch();
    // The boot prompt WEARS the resident: the kit, not the journal, is
    // what carries a stdio MCP's standing across the power boundary.
    const boot = new Map([['init', '---\ntools:\n  - riser/*\n---\nYou are a test companion.']]);
    // First run: stand it explicitly, close the world when it stands.
    // Shutdown kills the process — it parks, and the journal holds NO
    // DAEMON record at all (the stand is unjournaled, shutdown writes
    // no tombstone).
    const first = await residentRun({
        name: 'riser',
        mode: 'persist',
        boot,
        store: new FsStore(store),
        close: (event: any) => event === 'connect',
    });
    assert.ok(of(first.events, 'connect').length >= 1);
    assert.ok(
        !journalOf(store).some(r => r.kind === DAEMON && r.name === 'riser'),
        'no DAEMON record — a stdio MCP stand is unjournaled and shutdown writes no tombstone',
    );

    // Second run over the same archive: the DEMAND pass stands it —
    // the kit still wears the name, a fresh 'connect' event fires.
    const events: any[] = [];
    const machine: any = new Machine({
        model,
        embedder,
        computer: new HostComputer(),
        mcp: connectMcp,
        boot,
        store: new FsStore(store),
        sink: () => {},
        policy: { COMPACT_THRESHOLD: 4000, CONTEXT_WINDOW: 12000 },
        on: (event: any, d: any) => events.push({ event, ...d }),
    });
    await machine.restore();
    assert.ok(
        events.some(e => e.event === 'connect' && e.name === 'riser'),
        'the demand pass stood the worn resident up again',
    );
    // clean up: close the world so the relaunched process is killed
    machine.port.close();
    await machine.run(null);
});

test('a session resurrects its residents at boot — resume() stands them with no world line', async () => {
    const path = await scratch();
    const boot = new Map([['init', '---\ntools:\n  - reviver/*\n---\nYou are a test companion.']]);
    // Life 1: stand a WORN resident, then park it through power-off —
    // the kit line is what will carry it into the next life.
    const first = await residentRun({ name: 'reviver', mode: 'persist', boot, store: new FsStore(path), close: (event: any) => event === 'connect' });
    assert.ok(of(first.events, 'connect').length >= 1, 'life 1 stood the resident');

    // Life 2: a NEW session over the same archive. resume() — NOT a send,
    // NOT an artifacts() read — must resurrect: restore reattaches the
    // resident and its author's driver starts. This is the boot the lazy
    // path never reached: a headless restart pulls neither send nor the
    // window, so without resume() the ears stay deaf.
    let sawDaemon: () => void;
    const rose = new Promise<void>(resolve => (sawDaemon = resolve));
    const session = openSession({
        model,
        embedder,
        computer: new HostComputer(),
        mcp: connectMcp,
        boot,
        store: new FsStore(path),
        policy: { COMPACT_THRESHOLD: 4000, CONTEXT_WINDOW: 12000 },
        on: (event: any, d: any) => {
            if (event === 'connect' && d.name === 'reviver') sawDaemon();
        },
    });
    session.resume(); // the boot resurrection under test — no world line
    const timeout = new Promise((_, reject) => {
        const t = setTimeout(() => reject(new Error('the resident did not rise after resume()')), 5000);
        if (typeof t.unref === 'function') t.unref();
    });
    await Promise.race([rose, timeout]);
    assert.ok(session.agents().some((a: any) => a.agent === 1), 'the parked author woke into the table');
    await session.close(); // parks + kills the relaunched process
});

test('a remote resident: connect(name, url) attaches over HTTP — callable, pushes mail, and restores', async () => {
    const { server, open } = mcpHttpServer();
    await new Promise<void>(r => server.listen(0, () => r()));
    const url = `http://127.0.0.1:${(server.address() as any).port}`;
    const store = await scratch();
    try {
        // First life: connect(name, url) rides the injected MCP client
        // (adapters/mcp-sdk, SDK Streamable HTTP) — it speaks the handshake,
        // lists the tool, calls it, and the server's push becomes mail.
        const events: any[] = [];
        let dressed = false;
        let stood = false;
        let poked = false;
        let sawCall = false;
        let sawPush = false;
        const machine: any = new Machine({
            model,
            embedder,
            computer: new HostComputer(),
            mcp: connectMcp,
            store: new FsStore(store),
            sink: () => {},
            policy: { COMPACT_THRESHOLD: 4000, CONTEXT_WINDOW: 12000, BOOT_RESIDENTS: 0 },
            on: (event: any, d: any) => {
                events.push({ event, ...d });
                if (event === 'park' && d.agent === machine.fg && !dressed) {
                    dressed = true; // WEAR first: the server pushes at connect, and ears resolve per delivery
                    machine.port.put(dressInit('weather/*'));
                } else if (event === 'bind' && d.binding?.name === 'init' && !stood) {
                    stood = true;
                    machine.port.put(`stub:connect ${JSON.stringify({ name: 'weather', url })}`);
                } else if (event === 'connect' && !poked) {
                    poked = true;
                    machine.port.put('stub:weather__echo {"text":"ping"}');
                } else {
                    if (event === 'exec' && d.label === 'weather/echo') sawCall = true;
                    if (event === 'resident-mail' && d.name === 'weather') sawPush = true;
                    if (sawCall && sawPush) machine.port.close();
                }
            },
        });
        await machine.restore();
        await machine.run('hello');

        const context = JSON.stringify(machine.agents.get(machine.fg).m.read());
        assert.ok(of(events, 'connect').some(e => e.name === 'weather' && e.tools === 1), 'the remote server attached and listed its tool over HTTP');
        assert.match(context, /heard: ping/, 'the bridge tool answered over HTTP, returned like any call');
        assert.ok(of(events, 'resident-mail').some(e => e.name === 'weather'), 'the server push arrived as the wearer\'s mail');
        const records = journalOf(store).filter((r: any) => r.kind === DAEMON);
        assert.ok(records.some((r: any) => r.name === 'weather' && r.url === url && !r.tombstone), 'the DAEMON record carries the url, not a body');
        assert.ok(!records.some((r: any) => r.name === 'weather' && r.tombstone), 'power-off wrote no tombstone — a remote resident parks too');

        // Second life over the same archive: restore RECONNECTS the remote
        // resident (a fresh initialize, a new session) — the url branch of
        // the restore path, the twin of the stdio relaunch above.
        const events2: any[] = [];
        const machine2: any = new Machine({
            model,
            embedder,
            computer: new HostComputer(),
            mcp: connectMcp,
            store: new FsStore(store),
            sink: () => {},
            policy: { COMPACT_THRESHOLD: 4000, CONTEXT_WINDOW: 12000, BOOT_RESIDENTS: 0 },
            on: (event: any, d: any) => events2.push({ event, ...d }),
        });
        await machine2.restore();
        assert.ok(events2.some(e => e.event === 'connect' && e.name === 'weather'), 'restore reconnected the remote resident');
        machine2.port.close();
        await machine2.run(null);
    } finally {
        await closeServer(server, open);
    }
});

test('a remote resident stands with NO computer mounted — HTTP needs no execution surface', async () => {
    const { server, open } = mcpHttpServer();
    await new Promise<void>(r => server.listen(0, () => r()));
    const url = `http://127.0.0.1:${(server.address() as any).port}`;
    try {
        // The regression guard: COMPUTER=off detaches the EXECUTION surface
        // (stdio residents, call) — it must NOT sever a REMOTE MCP resident,
        // which rides the network alone. So: no computer, but the mcp
        // connector present, and connect(name, url) still stands and answers.
        const events: any[] = [];
        let stood = false;
        let asked = false;
        let sawCall = false;
        const machine: any = new Machine({
            model,
            embedder,
            mcp: connectMcp, // present; computer deliberately absent
            sink: () => {},
            policy: { COMPACT_THRESHOLD: 4000, CONTEXT_WINDOW: 12000, BOOT_RESIDENTS: 0 },
            on: (event: any, d: any) => {
                events.push({ event, ...d });
                if (event === 'park' && d.agent === machine.fg && !stood) {
                    stood = true;
                    machine.port.put(`stub:connect ${JSON.stringify({ name: 'weather', url })}`);
                } else if (event === 'connect' && !asked) {
                    asked = true; // standing — wear its roster (the kit is the one path)
                    machine.port.put(dressInit('weather/*'));
                } else if (event === 'bind' && d.binding?.name === 'init' && !sawCall) {
                    machine.port.put('stub:weather__echo {"text":"ping"}');
                } else if (event === 'exec' && d.label === 'weather/echo') {
                    sawCall = true;
                    machine.port.close();
                }
            },
        });
        await machine.restore();
        await machine.run('hello');
        const context = JSON.stringify(machine.agents.get(machine.fg).m.read());
        assert.ok(of(events, 'connect').some(e => e.name === 'weather' && e.tools === 1), 'the remote resident attached over HTTP with no computer mounted');
        assert.ok(sawCall, 'its bridge tool ran with no execution surface');
        assert.match(context, /heard: ping/, 'the remote tool answered — remote MCP is not gated on the computer');
    } finally {
        await closeServer(server, open);
    }
});

test("an UNWORN call of a standing resident's tool teaches the kit line — never a bare 'no such operation'", async () => {
    // observed live: the model stood its browser, called
    // browser__browser_navigate unworn, read a refusal with no cure,
    // and routed around its own standing eyes into surrogate ones.
    let phase = 0;
    const { machine } = await residentRun({
        name: 'eyes-srv',
        mode: 'persist',
        close: (event: any, _d: any, _events: any, driver: any) => {
            if (event === 'connect' && phase === 0) {
                phase = 1; // standing, deliberately NOT worn — call it anyway
                driver.port.put('stub:eyes-srv__echo {"text":"ping"}');
                return false;
            }
            return phase === 1 && event === 'unbound';
        },
    });
    const context = JSON.stringify(machine.agents.get(machine.fg).m.read());
    assert.match(context, /eyes-srv STANDS — the call is one kit line away/);
    assert.match(context, /add \\"- eyes-srv\/echo\\" \(or \\"- eyes-srv\/\*\\" for the whole roster\) under tools:/);
    assert.match(context, /edit\(\\"init\\"/, 'the cure names the exact record this agent runs under');
    assert.doesNotMatch(context, /no such operation: \\"eyes-srv__echo\\"/);
    // the roster miss names the roster instead
    machine.port.put('stub:eyes-srv__absent {}');
    machine.port.close();
    await machine.run(null);
});

test("an unworn call naming a tool the resident never declared answers with the ROSTER", async () => {
    let phase = 0;
    const { machine } = await residentRun({
        name: 'roster-srv',
        mode: 'persist',
        close: (event: any, _d: any, _events: any, driver: any) => {
            if (event === 'connect' && phase === 0) {
                phase = 1;
                driver.port.put('stub:roster-srv__no-such-tool {}');
                return false;
            }
            return phase === 1 && event === 'unbound';
        },
    });
    const context = JSON.stringify(machine.agents.get(machine.fg).m.read());
    assert.match(context, /roster-srv stands but declares no tool \\"no-such-tool\\"/);
    assert.match(context, /roster-srv\/echo/, 'the roster rides the refusal');
    machine.port.close();
    await machine.run(null);
});

test('the boot kit is the start config: worn servers stand at power-on, a stop holds for one life, a stripped line keeps the name down', async () => {
    const path = await scratch();
    const HEADED = `---\nmetadata:\n  identity: spyglass/1\n---\n${MCP_BODY}`;
    const WEARING = '---\ntools:\n  - spyglass/echo\n  - phantom/*\n---\nYou are a test companion.';
    const worn = new Map([
        ['init', WEARING],
        ['spyglass', HEADED],
    ]);
    const machineOf = (events: any[], boot: any, store: any, policy: any = {}) =>
        new Machine({
            model,
            embedder,
            computer: new HostComputer(),
            mcp: connectMcp,
            boot,
            store,
            sink: () => {},
            policy: { COMPACT_THRESHOLD: 4000, CONTEXT_WINDOW: 12000, ...policy },
            on: (event: any, d: any) => events.push({ event, ...d }),
        });
    // Life 1: the boot kit's demand stands the resident with NO world
    // line and NO journal record — existence derives from the kit. A
    // worn name with nothing recorded under it is SAID with the
    // verdict's cause (§5).
    const first: any[] = [];
    const one: any = machineOf(first, worn, new FsStore(path));
    await one.restore();
    assert.ok(first.some(e => e.event === 'connect' && e.name === 'spyglass'), 'the worn server stood at power-on');
    assert.ok(first.some(e => e.event === 'resident-down' && e.name === 'phantom' && e.why === 'body'), 'a worn name with nothing runnable under it is said on the glass, with the cause');
    // …a deliberate stop tombstones it, and the world closes
    let stopped = false;
    const off = setInterval(() => {
        if (!stopped && first.some(e => e.event === 'resident-exit' && e.name === 'spyglass')) {
            stopped = true;
            one.port.close();
        }
    }, 50);
    (off as any).unref?.();
    one.port.put('stub:connect {"name":"spyglass","stop":true}');
    await one.run(null);
    clearInterval(off);
    assert.ok(
        !journalOf(path).some((r: any) => r.kind === DAEMON && r.name === 'spyglass' && !r.tombstone),
        'a kit stand is NOT journaled — the kit is the one source of standing at boot',
    );
    assert.ok(journalOf(path).some((r: any) => r.kind === DAEMON && r.name === 'spyglass' && r.tombstone), 'the deliberate stop tombstoned');
    // Life 2 over the same archive: a stop is a RUNTIME act and holds
    // for one life — the kit still wears the name, so it stands again.
    const second: any[] = [];
    const two: any = machineOf(second, worn, new FsStore(path));
    await two.restore();
    assert.ok(second.some(e => e.event === 'connect' && e.name === 'spyglass'), 'a stopped resident rises again while the kit wears it');
    two.port.close();
    await two.run(null);
    // Life 3, kit line stripped: the CONFIG change is what keeps the
    // name down — no line, no stand.
    const bare = new Map([
        ['init', '---\ntools:\n  - fetch-url\n---\nYou are a test companion.'],
        ['spyglass', HEADED],
    ]);
    const third: any[] = [];
    const three: any = machineOf(third, bare, new FsStore(path));
    await three.restore();
    assert.ok(!third.some(e => e.event === 'connect' && e.name === 'spyglass'), 'a stripped kit line stands nothing');
    three.port.close();
    await three.run(null);
    // The operator's disarm: BOOT_RESIDENTS=0 stands nothing from the kit.
    const fourth: any[] = [];
    const dark: any = machineOf(fourth, worn, new FsStore(await scratch()), { BOOT_RESIDENTS: 0 });
    await dark.restore();
    assert.ok(!fourth.some(e => e.event === 'connect' && e.name === 'spyglass'), 'BOOT_RESIDENTS=0 disarms the boot kit');
    dark.port.close();
    await dark.run(null);
});

// The demand boundaries beyond boot — one machine shape for all of
// them: a custom boot volume (no shipped browser lines leak in), the
// stub model driven by port lines, phases keyed on glass events.
const SPYGLASS = `---\nmetadata:\n  identity: spyglass/1\n---\n${MCP_BODY}`;
async function boundaryRun({ boot, policy = {}, script }: { boot: Map<string, string>; policy?: any; script: (event: string, d: any, machine: any, events: any[]) => boolean }) {
    const events: any[] = [];
    let machine: any;
    machine = new Machine({
        model,
        embedder,
        computer: new HostComputer(),
        mcp: connectMcp,
        boot,
        sink: () => {},
        policy: { COMPACT_THRESHOLD: 4000, CONTEXT_WINDOW: 12000, ...policy },
        on: (event: any, d: any) => {
            events.push({ event, ...d });
            if (script(event, d, machine, events)) machine.port.close();
        },
    });
    await machine.restore();
    const watchdog = setTimeout(() => machine.port.close(), 8000);
    (watchdog as any).unref?.();
    await machine.run(null);
    clearTimeout(watchdog);
    return { machine, events };
}

test('the EDIT boundary: a kit line landing stands the server in the same act, the last line leaving stops it', async () => {
    let phase = 0;
    const { machine, events } = await boundaryRun({
        boot: new Map([
            ['init', '---\ntools:\n  - fetch-url\n---\nYou are a test companion.'],
            ['spyglass', SPYGLASS],
        ]),
        script: (event, d, machine) => {
            if (event === 'park' && d.agent === machine.fg && phase === 0) {
                phase = 1;
                machine.port.put('stub:edit ' + JSON.stringify({ name: 'init', edits: [{ old_string: '  - fetch-url', new_string: '  - fetch-url\n  - spyglass/echo' }] }));
            } else if (event === 'connect' && d.name === 'spyglass' && phase === 1) {
                phase = 2;
                machine.port.put('stub:edit ' + JSON.stringify({ name: 'init', edits: [{ old_string: '\n  - spyglass/echo', new_string: '' }] }));
            } else if (event === 'resident-exit' && d.name === 'spyglass' && phase === 2) {
                return true;
            }
            return false;
        },
    });
    const context = JSON.stringify(machine.agents.get(machine.fg).m.read());
    assert.match(context, /Resident spyglass ROSE — a live kit wears it/, "the edit's own answer names the rise");
    assert.match(context, /Resident spyglass went DOWN — its last wearer left/, "the edit's own answer names the fall");
    assert.equal(of(events, 'resident-exit')[0].killed, 'unworn', 'the death letter carries the cause');
});

test('the SPAWN and KILL boundaries: a newborn kit stands its server, the last wearer dying takes it down', async () => {
    let phase = 0;
    const { machine, events } = await boundaryRun({
        boot: new Map([
            ['init', '---\ntools:\n  - fetch-url\n---\nYou are a test companion.'],
            ['watcher', '---\ntools:\n  - spyglass/*\n---\nYou watch quietly.'],
            ['spyglass', SPYGLASS],
        ]),
        script: (event, d, machine) => {
            if (event === 'park' && d.agent === machine.fg && phase === 0) {
                phase = 1;
                machine.port.put('stub:spawn {"name":"watcher","input":"watch","focus":false}');
            } else if (event === 'connect' && d.name === 'spyglass' && phase === 1) {
                phase = 2; // the newborn (agent 2) wears it and is PINNED by it — kill is the only exit
                machine.port.put('stub:kill {"agent":2}');
            } else if (event === 'resident-exit' && d.name === 'spyglass' && phase === 2) {
                return true;
            }
            return false;
        },
    });
    const context = JSON.stringify(machine.agents.get(machine.fg).m.read());
    assert.match(context, /Resident spyglass ROSE/, "the spawn's own answer names the rise");
    assert.match(context, /killed agent 2[\s\S]*?Resident spyglass went DOWN/, "the kill's own answer names the fall");
    assert.equal(of(events, 'resident-exit')[0].killed, 'unworn');
    assert.ok(!machine.agents.has(2), 'the wearer left the table');
});

test('a DISCOVERY stand is event-proof: unworn it survives unrelated boundaries, dies at power-off, never revives', async () => {
    const store = await scratch();
    const boot = new Map([
        ['init', '---\ntools:\n  - fetch-url\n---\nYou are a test companion.'],
        ['spyglass', SPYGLASS],
    ]);
    let phase = 0;
    const events: any[] = [];
    let machine: any;
    machine = new Machine({
        model,
        embedder,
        computer: new HostComputer(),
        mcp: connectMcp,
        boot,
        store: new FsStore(store),
        sink: () => {},
        policy: { COMPACT_THRESHOLD: 4000, CONTEXT_WINDOW: 12000 },
        on: (event: any, d: any) => {
            events.push({ event, ...d });
            if (event === 'park' && d.agent === machine.fg && phase === 0) {
                phase = 1;
                machine.port.put('stub:connect {"name":"spyglass"}');
            } else if (event === 'connect' && d.name === 'spyglass' && phase === 1) {
                phase = 2; // an unrelated boundary: a note recorded moves no kit
                machine.port.put('stub:record {"name":"scratch-note","body":"just prose"}');
            } else if (event === 'bind' && d.binding?.name === 'scratch-note' && phase === 2) {
                phase = 3;
                machine.port.close();
            }
        },
    });
    await machine.restore();
    const watchdog = setTimeout(() => machine.port.close(), 8000);
    (watchdog as any).unref?.();
    await machine.run(null);
    clearTimeout(watchdog);
    const context = JSON.stringify(machine.agents.get(machine.fg).m.read());
    assert.match(context, /stands UNWORN: one life only/, 'the connect answer teaches the discovery fate');
    assert.ok(!events.some(e => e.event === 'resident-exit' && e.name === 'spyglass'), 'an unrelated boundary never sweeps a discovery stand');
    assert.ok(!journalOf(store).some((r: any) => r.kind === DAEMON && r.name === 'spyglass'), 'no DAEMON record: unjournaled stand, power-off writes no tombstone');
    // Life 2: nothing wears it, nothing journaled it — it stays down.
    const second: any[] = [];
    const two: any = new Machine({
        model,
        embedder,
        computer: new HostComputer(),
        mcp: connectMcp,
        boot,
        store: new FsStore(store),
        sink: () => {},
        policy: { COMPACT_THRESHOLD: 4000, CONTEXT_WINDOW: 12000 },
        on: (event: any, d: any) => second.push({ event, ...d }),
    });
    await two.restore();
    assert.ok(!second.some(e => e.event === 'connect' && e.name === 'spyglass'), 'a discovery stand never revives');
    two.port.close();
    await two.run(null);
});

test('the DAEMONS wall: a worn server EVICTS an unworn one — demand outranks discovery', async () => {
    let phase = 0;
    const { events } = await boundaryRun({
        boot: new Map([
            ['init', '---\ntools:\n  - fetch-url\n---\nYou are a test companion.'],
            ['idler', SPYGLASS],
            ['needed', SPYGLASS],
        ]),
        policy: { DAEMONS: 1 },
        script: (event, d, machine) => {
            if (event === 'park' && d.agent === machine.fg && phase === 0) {
                phase = 1;
                machine.port.put('stub:connect {"name":"idler"}');
            } else if (event === 'connect' && d.name === 'idler' && phase === 1) {
                phase = 2;
                machine.port.put('stub:edit ' + JSON.stringify({ name: 'init', edits: [{ old_string: '  - fetch-url', new_string: '  - fetch-url\n  - needed/echo' }] }));
            } else if (event === 'connect' && d.name === 'needed' && phase === 2) {
                return true;
            }
            return false;
        },
    });
    assert.ok(of(events, 'resident-yield').some((e: any) => e.name === 'idler' && e.to === 'needed'), 'the yield is glassed with both names');
    assert.equal(of(events, 'resident-exit')[0]?.killed, 'yielded', "the evicted one's death letter carries the cause");
    assert.ok(of(events, 'connect').some((e: any) => e.name === 'needed'), 'the worn server stood in the freed slot');
});
