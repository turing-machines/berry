// The MCP client PORT — the vendor-free contract the machine speaks to a
// resident. Core holds contracts; the CONCRETE client lives in an adapter
// (adapters/mcp-sdk, which wraps the official @modelcontextprotocol/sdk —
// npm belongs in an adapter, never core). The machine is blind to the wire:
// it holds this shape, an adapter fills it — the port doctrine (CANON §9),
// the same seam as the model, the embedder and the computer.
//
// A resident is an MCP SERVER; this port is the CLIENT half. Two invariants
// stay ABOVE it (docs/TRANSPORT.md): the MODEL never types JSON-RPC (it calls
// a named tool; the adapter frames the wire — the sealLetter precedent), and
// a tool RESULT rides back as a machine-authored tool_result (toolContent
// flattens the MCP content blocks to the machine's own text). This module
// authors neither the context nor the glass — it is a contract.
//
// The protocol itself lives in the official SDK, wrapped in an adapter —
// hand-rolling the framing, the correlation and the read loop here would
// reinvent a wire that already exists; this file keeps only the
// port and the one host-side flattening.

import type { Transport, TransportWires } from '../computer/index.ts';

// A resident tool may run longer than a shell call; the request fuse. A pure
// default the adapter honors (the SDK's own default is shorter).
export const MCP_TIMEOUT = 120_000;
// Who the client says it is at initialize — the machine's identity on the wire.
export const CLIENT_INFO = Object.freeze({ name: 'ratchet', title: 'ratchet machine', version: '1' });

// A tool descriptor as tools/list returns it — the fields the doors read: the
// name to bind "resident/tool", the description and inputSchema for lookup.
export interface McpTool {
    name: string;
    description?: string;
    inputSchema?: any;
    [k: string]: any;
}

// A tools/call result — MCP content blocks plus the error flag; toolContent
// flattens it. (The SDK returns these already parsed.)
export interface McpToolResult {
    content?: any[];
    isError?: boolean;
    [k: string]: any;
}

// The connect spec: a STDIO resident hands its transport factory (built from
// the computer port, so the resident inherits the machine's execution
// isolation — host/jail/remote); a REMOTE one hands its url (the adapter owns
// the network transport). Exactly one is set.
export interface McpSpec {
    open?: (wires: TransportWires) => Promise<Transport>;
    url?: string;
}

// The handlers the machine hands the adapter at connect — the HOST semantics
// stay here (the adapter only wires them to the wire): a notification becomes
// a letter (onnotify — method + params, RAW), the death becomes mail
// (onclose — the exit/kill/tail shape the death letter reads). Fired once.
export interface McpHandlers {
    timeout?: number;
    onnotify: (method: string, params: any) => void;
    onclose: (info: { exit: number | null; killed: string | null; tail: string }) => void;
}

// The client PORT — an ALREADY-connected MCP client (initialize done). The
// machine reads tools/capabilities, calls tools, drives the resource channel,
// and closes it; notifications and the death arrive through the handlers.
export interface McpClient {
    readonly serverInfo: any;
    readonly tools: McpTool[]; // the roster AS LISTED AT CONNECT — a snapshot; re-fetch through listTools
    readonly capabilities: any;
    callTool(name: string, args: any): Promise<McpToolResult>;
    // the roster re-fetch — what the protocol prescribes on
    // notifications/tools/list_changed (the residents organ drives it;
    // machine/residents.ts #relist)
    listTools(): Promise<McpTool[]>;
    // the resource channel — list what a server exposes, read one, watch one
    listResources(): Promise<Array<{ uri: string; name?: string; [k: string]: any }>>;
    readResource(uri: string): Promise<any>;
    subscribeResource(uri: string): Promise<void>;
    // the prompt channel — available for a future door; unused by the machine yet
    listPrompts(): Promise<any[]>;
    getPrompt(name: string, args?: any): Promise<any>;
    // stopped/flood END it (kill + teardown), power-off PARKS it (leave the
    // session for the next boot's reattach)
    close(cause?: string): void;
}

// The injected opener — the adapter implements it (adapters/mcp-sdk connectMcp):
// build the client over the right transport, run the handshake, return it
// connected. Throws when the resident cannot stand (transport refuses, the
// handshake fails) — the caller frames it as "did not start".
export type ConnectMcp = (spec: McpSpec, handlers: McpHandlers) => Promise<McpClient>;

// A resident's protocol housekeeping — the MCP notifications that are pure
// wire upkeep and never become the author's mail. resources/updated is
// deliberately NOT here: a resource change is a real domain event, and
// whether it wakes the author is decided per-subscription (wakeName below),
// not by a blanket drop. tools/list_changed IS here — no mail — but it is
// not IGNORED: the residents organ answers it with the re-list the
// protocol prescribes (machine/residents.ts #relist), so "housekeeping"
// means "the machine's business, not the author's", never "dropped".
export const HOUSEKEEPING = new Set([
    'notifications/progress',
    'notifications/cancelled',
    'notifications/tools/list_changed',
    'notifications/prompts/list_changed',
    'notifications/resources/list_changed',
    // initialized is the CLIENT's word by spec — a server that emits it
    // is non-conforming, but agents WILL write such servers, and waking
    // the author to "{}" serves nobody. Protocol upkeep, never mail.
    'notifications/initialized',
]);

// Which notifications WAKE the author, and under what event NAME — the
// per-resident attention filter (the "what
// wakes me" axis, docs/TRANSPORT.md). Pure protocol vocabulary: the wiring
// (mailboxes, the flood wall) lives with the resident organ
// (machine/residents.ts). Returns { name } when the notification becomes a
// letter — name is the event kind the source gave, or undefined for the
// generic wake channel — or null to drop it:
//   notifications/message   the generic log/event channel — always wakes,
//                           no event kind (its kind, if any, is in the body).
//   resources/updated       a resource changed — wakes ONLY for a URI this
//                           resident is SUBSCRIBED to (attention the machine
//                           asked for, at attach); an unwatched update drops.
//   any custom method       the resident's own event type — wakes, and the
//                           method (minus the notifications/ namespace) rides
//                           as the letter's NAME: structure the source
//                           gave, kept rather than discarded.
//   everything else         MCP wire upkeep (HOUSEKEEPING) — dropped.
export function wakeName(subscribed: Set<string>, method: string, params: any): { name: string | undefined } | null {
    if (method === 'notifications/message') return { name: undefined };
    if (method === 'notifications/resources/updated') {
        const uri = params?.uri;
        return typeof uri === 'string' && subscribed.has(uri) ? { name: 'resources/updated' } : null;
    }
    if (HOUSEKEEPING.has(method)) return null;
    return { name: method.replace(/^notifications\//, '') };
}

// A notification rendered to a mail line: prefer the human payload a
// bridge puts in `data`/`text`/`message`, else the params verbatim. The
// envelope already carries via="resident" from="<name>" and — for a custom or
// resource event — its kind as the letter's name (wakeName); the raw params
// are the body.
export function notifyText(params: any): string {
    const p = params ?? {};
    if (typeof p === 'string') return p;
    if (typeof p.data === 'string') return p.data;
    if (typeof p.text === 'string') return p.text;
    if (typeof p.message === 'string') return p.message;
    return JSON.stringify(p);
}

// A notification's payload split like a tool result's — words apart
// from media bytes. A server that must SHOW its author something (a
// sticker a bridge relays, a camera frame) speaks the ONE content
// dialect the wire already has: `params.content` carries MCP content
// blocks exactly as a tools/call result does, and the SAME reader
// (toolContent) lifts the image/audio bytes for the blob plane —
// a modality never needs a second wire shape. Bare params stay
// notifyText's estate, media-free.
export function notifyContent(params: any): { text: string; media: Array<{ kind: 'image' | 'audio'; media_type: string; data: string }> } {
    if (params !== null && typeof params === 'object' && !Array.isArray(params) && Array.isArray(params.content)) {
        const { text, media } = toolContent(params);
        return { text, media };
    }
    return { text: notifyText(params), media: [] };
}

// A tool result, split into the WORDS the context reads and the MEDIA bytes
// the blob plane should own. MCP's image/audio content blocks carry base64
// bytes inline; they are LIFTED OUT here for the machine to land on the blob
// plane and cite by label (the same address form record/lookup/letters
// use) — flattened to a mere note, a resident could speak text but never
// SHOW a picture or PLAY a sound. This
// stays vendor-free in core: it only RESHAPES parsed objects — the store.put,
// the sniff and the label are the machine's, where the plane lives.
// resource/resource_link stay text (they are URIs, not bytes).
export function toolContent(result: any): { text: string; isError: boolean; media: Array<{ kind: 'image' | 'audio'; media_type: string; data: string }> } {
    if (result === null || typeof result !== 'object') return { text: String(result ?? ''), isError: false, media: [] };
    const blocks = Array.isArray(result.content) ? result.content : [];
    const parts: string[] = [];
    const media: Array<{ kind: 'image' | 'audio'; media_type: string; data: string }> = [];
    for (const b of blocks) {
        if (b === null || typeof b !== 'object') continue;
        if (b.type === 'text' && typeof b.text === 'string') parts.push(b.text);
        // image/audio WITH data: lift the bytes; the machine adds the label
        // once it has the address (a plane put mints the ref).
        else if ((b.type === 'image' || b.type === 'audio') && typeof b.data === 'string') media.push({ kind: b.type, media_type: typeof b.mimeType === 'string' ? b.mimeType : 'application/octet-stream', data: b.data });
        else if (b.type === 'image' || b.type === 'audio') parts.push(`[${b.type} ${b.mimeType ?? b.type} — no data]`);
        else if (b.type === 'resource_link' && typeof b.uri === 'string') parts.push(`[resource ${b.uri}]`);
        else if (b.type === 'resource' && b.resource?.uri) parts.push(`[resource ${b.resource.uri}]`);
        else parts.push(`[${b.type ?? 'block'}]`);
    }
    return { text: parts.join('\n'), isError: result.isError === true, media };
}
