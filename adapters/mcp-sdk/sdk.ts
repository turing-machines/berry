// The MCP client adapter — the official @modelcontextprotocol/sdk `Client`
// behind the machine's vendor-free port (core/mcp ConnectMcp). A resident
// IS an MCP server and the wire is never hand-rolled — on the client side
// exactly as on the server's: the CLIENT is the
// reference implementation too, not a hand-rolled framer. npm lives in an
// adapter (arch-check); the machine stays blind to the wire.
//
// What the SDK owns: the whole protocol — handshake, version negotiation,
// request correlation, pagination, cancellation, ping, and rejecting the
// server→client requests we lend no capability for (sampling/roots/
// elicitation → MethodNotFound automatically, since we register no handler).
// What stays OURS: the stdio transport (the Computer PORT — a resident runs in
// the isolation the operator mounted: host/jail/remote, with the keyring/PATH/
// detached-group/workspace wall), bridged to the SDK via a thin shim; and the
// HOST semantics (percepts, trust, the wake filter), which ride in as the
// handlers. The remote transport IS the SDK's (Streamable HTTP with OAuth and
// resumption).

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Transport as SdkTransport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { CLIENT_INFO, MCP_TIMEOUT } from '../../core/mcp/index.ts';
import type { McpClient, McpSpec, McpHandlers, McpTool, McpToolResult } from '../../core/mcp/index.ts';
import type { Transport, TransportWires } from '../../core/computer/index.ts';

type CloseInfo = { exit: number | null; killed: string | null; tail: string };

// The stdio SHIM — wraps OUR computer-port transport (parsed JSON-RPC objects
// both ways, a rich death report) as the SDK's Transport interface, so the SDK
// Client drives the protocol while the resident still runs under the machine's
// execution wall. The SDK installs onmessage/onclose on connect; we forward to
// them and STASH the exit/kill/tail that the SDK's parameterless onclose
// cannot carry (the death letter reads it).
function stdioShim(open: (wires: TransportWires) => Promise<Transport>) {
    let ours: Transport | null = null;
    let last: CloseInfo = { exit: null, killed: null, tail: '' };
    let cause = 'stopped';
    const t: SdkTransport = {
        // start() is called by connect() AFTER the callbacks are installed, so
        // opening the real transport HERE means no inbound message can arrive
        // before onmessage is ready (the SDK Transport contract).
        async start() {
            ours = await open({
                message: (msg: any) => t.onmessage?.(msg),
                close: (info: any) => {
                    last = info;
                    t.onclose?.();
                },
            });
        },
        async send(message: any) {
            ours?.send(message);
        },
        async close() {
            ours?.close(cause);
        },
    };
    return { transport: t, closeInfo: () => last, setCause: (c: string) => (cause = c) };
}

// Walk a paginated list to the end — the cursor contract (params.cursor ->
// result.nextCursor). The machine wants the whole set (its tool/resource
// tables are small), so pages are drained here, once.
async function drain(page: (cursor?: string) => Promise<any>, pick: (p: any) => any[]): Promise<any[]> {
    const out: any[] = [];
    let cursor: string | undefined;
    do {
        const p = await page(cursor);
        out.push(...pick(p));
        cursor = p?.nextCursor;
    } while (typeof cursor === 'string' && cursor.length > 0);
    return out;
}

export const connectMcp = async (spec: McpSpec, { timeout = MCP_TIMEOUT, onnotify, onclose }: McpHandlers): Promise<McpClient> => {
    const remote = typeof spec.url === 'string' && spec.url.length > 0;
    const shim = !remote && spec.open ? stdioShim(spec.open) : null;
    // The remote instance stays typed (for terminateSession); the transport
    // handed to connect() is `any` — the SDK's own Transport shapes trip
    // exactOptionalPropertyTypes at this seam, which is what an adapter absorbs.
    const http = remote ? new StreamableHTTPClientTransport(new URL(spec.url!)) : null;
    const transport: any = http ?? shim!.transport;

    // capabilities: {} — we lend the server nothing (no roots, no sampling, no
    // elicitation). A server request for any of them hits no handler and the
    // SDK answers MethodNotFound: the deliberate decline, for free.
    const client = new Client(CLIENT_INFO, { capabilities: {} });

    // A notification becomes a percept — RAW, method + params. The SDK routes
    // every notification with no built-in handler here (message, resources/
    // updated, custom methods); progress and cancelled it consumes itself,
    // which is exactly the housekeeping the machine's wakeName drops anyway.
    client.fallbackNotificationHandler = async (n: any) => onnotify(n.method, n.params ?? {});

    // The death, reported ONCE (the SDK may fire onclose from both close() and
    // a transport drop). stdio carries the rich info from our transport; a
    // remote close carries only the cause we set, or none (a server-initiated
    // fault — killed null, a real death).
    let cause: string | null = null;
    let reported = false;
    client.onclose = () => {
        if (reported) return;
        reported = true;
        onclose(shim ? shim.closeInfo() : { exit: null, killed: cause, tail: '' });
    };
    client.onerror = () => {}; // non-fatal wire reports — the death rides onclose

    try {
        // The handshake rides the same fuse as a call: an ecosystem
        // server's first start fetches its package (a cold npx/uvx run),
        // and the SDK's shorter default would cut an honest install
        // mid-download.
        await client.connect(transport, { timeout }); // runs the handshake + version negotiation
    } catch (err) {
        try {
            await client.close();
        } catch {
            /* the transport never stood — nothing to tear down */
        }
        throw err;
    }

    const listTools = () => drain(cursor => client.listTools(cursor ? { cursor } : undefined), p => p.tools) as Promise<McpTool[]>;
    const tools = await listTools();

    return {
        serverInfo: client.getServerVersion() ?? null,
        tools,
        capabilities: client.getServerCapabilities() ?? {},
        listTools, // the roster re-fetch — tools/list_changed's answer (the residents organ drives it)
        callTool: async (name, args) => (await client.callTool({ name, arguments: args ?? {} }, undefined, { timeout })) as McpToolResult,
        listResources: () => drain(cursor => client.listResources(cursor ? { cursor } : undefined), p => p.resources),
        readResource: uri => client.readResource({ uri }),
        subscribeResource: async uri => {
            await client.subscribeResource({ uri });
        },
        listPrompts: () => drain(cursor => client.listPrompts(cursor ? { cursor } : undefined), p => p.prompts),
        getPrompt: (name, args) => client.getPrompt({ name, arguments: args ?? {} }),
        close: (why = 'stopped') => {
            cause = why;
            shim?.setCause(why);
            // a remote session ends with a DELETE unless this is a park (leave
            // it for the next boot's reattach — the stdio power-off precedent)
            if (http && why !== 'power-off') void http.terminateSession().catch(() => {});
            void client.close().catch(() => {});
        },
    };
};
