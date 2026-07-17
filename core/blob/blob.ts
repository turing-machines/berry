// The blob plane's block mechanics — the two seams where modality is
// allowed to exist, and the ONLY two (with the rod's cost table): the
// rest of the machine moves opaque envelopes.
//
// Two identities, never conflated (core/store.ts): a message is
// POSITIONAL ("what happened at seq N" — two identical "ok"s are two
// events), a blob is CONTENT (these bytes, wherever and however often
// they appear — hash identity, dedup for free). A context or a journal
// carrying megabytes of base64 would re-send them to the provider every
// burst, fatten every EPISODE and every PARK, and slow every replay —
// the storage canon (Postgres TOAST, git blobs, the claim-check
// pattern) is one answer said three ways: THE LOG CARRIES STRUCTURE AND
// REFERENCES; BYTES LIVE IN THE BLOB PLANE, ONCE, BY HASH.
//
//   dehydrate — at the append seams: a block that carries bytes
//     (source.data) puts them to the blob plane and becomes a ref
//     block: { type, ref: "sha256:…", media_type, cost }. The cost is
//     stamped HERE, at the one moment the bytes are in hand — the rod
//     (the meter) then reads it back without ever seeing the bytes.
//     Without a store the block stays inline: a volatile machine
//     degrades honestly, it just carries its weight.
//
//   rehydrate — at the wire (adapters/llm.ts): a ref block fetches its bytes
//     back and becomes the provider-dialect block again. A missing blob
//     (a torn blob plane) degrades to a text note — a lost address must
//     not kill the machine.
//
// A new modality is ONE row in the modality table below (kind, wire
// block, playability, cost) — everything else reads the row and stays
// blind to it by construction.

// The blob ref format — content identity worn as a string: "sha256:<hex>".
// ONE home for the prefix — a hardcoded slice(7) is a magic number no
// reader can check against the string it strips, and scattered copies
// of it drift. Every store adapter that mints
// a ref (put), every enumerator that reconstructs one (list), and every
// door that reads one (mount, the volume plane) draws these — so the
// wire format lives in the plane it names, not in each adapter's memory.
export const BLOB_PREFIX = 'sha256:';
export const blobRef = (hash: any) => `${BLOB_PREFIX}${hash}`;
export const blobHash = (ref: any) => (typeof ref === 'string' && ref.startsWith(BLOB_PREFIX) ? ref.slice(BLOB_PREFIX.length) : ref);
export const isBlobRef = (value: any) => typeof value === 'string' && value.startsWith(BLOB_PREFIX);

// The content plane's TEXT half — the one predicate every door reads.
// A text/* blob is a REGISTRY TEXT living by content address (an
// acquired volume's record file: identity follows authorship — the
// model's text is an act on the trajectory, the world's text is
// content, hashed), never chat media: resolve serves its body from the
// machine's content carrier, lookup answers it as text, the modality
// lanes never see it. Scattered startsWith checks would drift one per
// door; the split lives here, beside the modality table it divides.
export const textPlane = (mediaType: any) => typeof mediaType === 'string' && mediaType.startsWith('text/');

// Providers price an image by its dimensions, which vary per model and
// are unknown without decoding headers; the rod is a measuring stick,
// not a price list, so one conservative figure covers every media
// block until calibration against the provider's usage field says
// otherwise (seam #5).
export const MEDIA_COST = 1600;

const MEDIA = new Set(['image', 'document', 'audio', 'video']);

// Does this block carry inline bytes the blob plane should own?
function inline(block: any) {
    return MEDIA.has(block.type) && block.source?.type === 'base64' && typeof block.source.data === 'string';
}

// The address label — the ONE shape of "media, made citable": every
// door that lands a ref block beside the model (dehydrate here, the
// upload door's compose, recall's riders) writes THIS line, so the
// model's learned citation pattern (record(name, ref)) meets one
// surface form everywhere. Independent copies of this format would be
// that many chances for one door to drift silently.
//
// `name` — the optional THIRD segment: what the sender called the bytes
// ("Q3-report.pdf", "cat-demo.mp4"). A filename is not part of a blob's
// identity (content addresses by hash — two names, one blob), so it
// never enters the PLANE; it is honest CONTEXT and belongs to the LINE:
// the model reads it in the label, the window chips it, and it survives
// on the trajectory like any words. Grown the §10 way: readers that
// predate the segment tolerate it (their patterns close on `]`), and a
// name-less label reads exactly as before. Sanitized here, at the one
// writer: the label is one bracket and one line, whatever the file was
// called.
export function mediaLabel(type: any, ref: any, mediaType: any, name: any = null) {
    const called = typeof name === 'string' ? name.replace(/[\]"\n\r]/g, '').trim().slice(0, 80) : '';
    return `[${type} ${ref} · ${mediaType}${called !== '' ? ` · "${called}"` : ''}]`;
}

// The INVERSE of mediaLabel — the ONE reader of the label the machine
// writes, co-located with the writer so the format and its parser cannot
// drift. Its estate is narrow: media a
// delivery CARRIES is read off its ref blocks (structure, never
// prose), so this parser serves only what is NAMED without being carried —
// a door's answer that shows an artifact deliberately without
// re-perceiving it (record by file), the model's or the world's own prose
// citing an address, and pre-block archives in the look back (the aging
// reader, §10). Pulls the media a stretch of text NAMES: every citable
// blob, deduped by address, kept to the modalities the chat PLAYS
// (image·audio·video — the play column; a document stays its label, a
// download not an inline player).
const LABEL = /\[(?:image|document|audio|video) (sha256:[0-9a-f]{64}) · ([^\]\s]+)(?:[^\]"]*"([^"\]]*)")?/g;

// The display scrub — the label format's THIRD co-located reader (writer
// mediaLabel, inverse parseLabels, scrub here — one home, nothing to
// drift): remove the labels from a stretch of text so a window that
// renders the media off the structured field does not also show the
// machine's address prose beside it — an address line drawn over the
// very player it names. `played` scopes the scrub exactly as it
// scopes the parse below: true (the default) touches only what the chat
// plays; false — an operator's attachment line — scrubs every kind, the
// document chip included.
const STRIP = {
    played: /\[(?:image|audio|video) sha256:[0-9a-f]{64} · [^\]]*\] ?/g,
    all: /\[(?:image|document|audio|video) sha256:[0-9a-f]{64} · [^\]]*\] ?/g,
};
export function stripLabels(text: any, { played = true } = {}): string {
    if (typeof text !== 'string') return '';
    return text.replace(played ? STRIP.played : STRIP.all, '').replace(/[ \t]+\n/g, '\n').trim();
}

// `played` — the default keeps the parse to what the chat PLAYS (a
// document mentioned in a tool answer stays its label, a download not an
// inline player); false includes every kind — the operator's attachment
// line, where a pdf is an ATTACHMENT to chip, not a mention to skip.
// The name segment, when the label carries one, comes back as `name` —
// the window chips the file by what the sender called it.
export function parseLabels(text: any, { played = true } = {}): { ref: string; media_type: string; name?: string }[] {
    if (typeof text !== 'string') return [];
    const seen = new Set<string>();
    const out: { ref: string; media_type: string; name?: string }[] = [];
    for (const [, ref, media_type, name] of text.matchAll(LABEL)) {
        if (typeof ref !== 'string' || typeof media_type !== 'string') continue;
        if (seen.has(ref) || (played && !modality(media_type).play)) continue;
        seen.add(ref);
        out.push({ ref, media_type, ...(typeof name === 'string' && name !== '' ? { name } : {}) });
    }
    return out;
}

// The modality table — the ONE place a media type's capabilities are
// decided, and the reason the rest of the machine is blind to modality by
// construction (the claim at the head of this file, enforced rather
// than hoped). Each media type answers four questions, one row per
// modality — scattered predicates would drift apart and disagree:
//   kind  the chat/label class (image·audio·video·document)
//   wire  the FLOOR of perceivability — the block every dialect is known
//         to take (image; pdf as a document), or null. The MOUNTED route
//         may carry more: the model adapter hands rehydrate its own
//         `carries` predicate read from the provider's live capability
//         card (adapters/model — a video-capable route sends video), and
//         this column is only the default when no card answers. Either
//         way the block rides M as structure; what the wire cannot carry
//         is dropped THERE and its LABEL is the model's whole view.
//   play  the chat draws an inline player (image·audio·video)
//   cost  what the block occupies in the WINDOW: the rod's flat figure
//         for anything a wire MAY carry (image, pdf, audio, video — a
//         capable route sends the bytes, so the weight is real), 0 for
//         what no dialect takes (a generic document: its label text
//         beside it carries the whole weight) — until per-provider
//         calibration (seam #5)
// A new modality is ONE row here; every door reads the row via modality()
// or mediaBlock(), and none re-derives.
export type MediaKind = 'image' | 'audio' | 'video' | 'document';
export interface Modality {
    kind: MediaKind;
    wire: 'image' | 'document' | null;
    play: boolean;
    cost: number;
}
export function modality(mediaType: any): Modality {
    const mt = typeof mediaType === 'string' ? mediaType : '';
    if (mt.startsWith('image/')) return { kind: 'image', wire: 'image', play: true, cost: MEDIA_COST };
    if (mt === 'application/pdf') return { kind: 'document', wire: 'document', play: false, cost: MEDIA_COST };
    if (mt.startsWith('audio/')) return { kind: 'audio', wire: null, play: true, cost: MEDIA_COST };
    if (mt.startsWith('video/')) return { kind: 'video', wire: null, play: true, cost: MEDIA_COST };
    return { kind: 'document', wire: null, play: false, cost: 0 };
}

// The context rider for a stored blob — TOTAL: every modality lands a
// ref block beside the model (lookup, recall, a resident's inline media,
// an upload), typed by its KIND, weighed by its row. Perceivability is
// decided at the ONE seam that owns the provider dialect — the wire
// (rehydrate): a wire-crossing block renders as its provider form, a
// wire-null block is dropped there and its label speaks for it. A
// provider learning a new modality is one table row, never a tour of
// the doors.
export function mediaBlock(ref: any, mediaType: any) {
    const { kind, cost } = modality(mediaType);
    return { type: kind, ref, media_type: mediaType, cost };
}

// Land INLINE media bytes on the blob plane — the one rite for bytes that
// arrive as base64 beside text (a resident's MCP image/audio block; any
// future in-band producer): sniff the true type (the bytes' magic wins over
// the declared one — dehydrate's own ingest rule), put the bytes, and hand
// back the LABEL line for the answer text (the chat renders it) plus the ref
// BLOCK for M (structure, journaled with the message). Storeless machines
// degrade honestly: the line says what could not be held, no rider rides.
// One home for the sniff→put→label→block rite — hand-rolled copies at
// each byte door would drift one per site.
export async function landMedia(store: any, media: Array<{ media_type: string; data: string }>) {
    const lines: string[] = [];
    const riders: any[] = [];
    for (const m of media) {
        if (typeof store?.put !== 'function') {
            lines.push(`[${modality(m.media_type).kind} ${m.media_type} — no blob plane (STORE) to hold it]`);
            continue;
        }
        const mt = ingestType(m.media_type, m.data);
        const ref = await store.put(m.data, mt);
        lines.push(mediaLabel(modality(mt).kind, ref, mt));
        riders.push(mediaBlock(ref, mt));
    }
    return { lines, riders };
}

// content (string | block[]) -> the same content with every
// byte-carrying block replaced by a ref block PLUS a text label naming
// its address. The label is how the model can ever cite the media: at
// the wire a ref becomes the image itself, and the model sees pictures,
// not hashes — the label is the address made visible, on the log, so
// record(name, ref) can name what was seen (and it survives compactions inside
// episodes, where messageText renders the same address). Pure over the
// content; the one effect is store.put. No store — no change.
export async function dehydrate(content: any, store: any) {
    if (typeof content === 'string' || !store?.put || !content.some(inline)) return content;
    const out = [];
    for (const block of content) {
        if (!inline(block)) {
            out.push(block);
            continue;
        }
        // Ingest verification: the DECLARED media type must survive
        // the bytes (ingestType — the one rule, at the one moment the
        // bytes are in hand). A mismatch never rejects (the bytes are
        // owned either way); the type moves to what the bytes
        // themselves say, honestly, and the label admits the move.
        const declared = block.source.media_type;
        const mediaType = ingestType(declared, block.source.data);
        const ref = await store.put(block.source.data, mediaType);
        out.push({ type: block.type, ref, media_type: mediaType, cost: modality(mediaType).cost });
        out.push({
            type: 'text',
            text:
                mediaType !== declared
                    ? `[${block.type} ${ref} · ${mediaType} — declared ${declared}, the bytes disagreed]`
                    : mediaLabel(block.type, ref, mediaType),
        });
    }
    return out;
}

// content (string | block[]) -> the same content with every ref block
// rehydrated to the base64 block the wire will translate. THE
// perceivability seam, applied at the one place that owns the provider
// dialect: `carries(mediaType)` says what the MOUNTED route can put on
// its wire — the model adapter reads it off the provider's own
// capability card (a video-capable route carries video; the default,
// when no adapter says otherwise, is the table's floor: image and pdf).
// What the wire cannot carry is dropped here — pushing it anyway 400s
// the burst — and the LABEL the block's writer left beside it is the
// model's whole view. The output block is typed by its KIND; each
// vendor adapter translates kinds to its own dialect (an image block to
// Anthropic's image / OpenRouter's image_url, a video to video_url…). A
// missing blob degrades to a text note.
export async function rehydrate(content: any, store: any, carries: (mediaType: any) => boolean = mt => modality(mt).wire !== null) {
    if (typeof content === 'string' || !content.some((block: any) => block.ref)) return content;
    const out = [];
    for (const block of content) {
        if (!block.ref) {
            out.push(block);
            continue;
        }
        if (!carries(block.media_type)) continue; // this wire cannot carry it — its label speaks for it
        const data = store?.get ? await store.get(block.ref) : null;
        out.push(
            data === null || data === undefined
                ? { type: 'text', text: `[${block.type} ${block.ref}: the blob plane does not hold it]` }
                : { type: modality(block.media_type).kind, source: { type: 'base64', media_type: block.media_type, data } },
        );
    }
    return out;
}

// The request's MEDIA BUDGET — a wall of the wire's physics (§11 test 1:
// it must hold when the context is wrong). A ref block on M weighs a flat
// figure in the window, but at the request it weighs its BYTES, re-sent
// on EVERY burst — unbounded, a couple of large videos make every send
// tens of megabytes, and the per-attempt timeout times the retry ladder
// turns one such send into an age of "nothing answers". 16 MB rides whole
// camera clips and every ordinary conversation untouched; the adapter
// carries the operator's override.
export const WIRE_MEDIA_BUDGET = 16 * 1024 * 1024;

// The whole REQUEST wired in one pass — what llm.ts calls instead of
// rehydrating messages independently, because the budget is a fact of
// the request, not of any one message. Every unique ref the wire can
// carry is fetched ONCE (the same address in two messages is one
// fetch), then admitted NEWEST MESSAGE FIRST until the budget
// is spent — the tail is what the model is being asked about, so the
// upload of this very turn outranks last week's; a declined blob is
// SAID in place (§5: a budget cut is counted and named, never a silent
// hole), its label still speaks, and lookup re-loads it on demand.
export async function rehydrateRequest(messages: any[], store: any, { carries = (mt: any) => modality(mt).wire !== null, budget = WIRE_MEDIA_BUDGET } = {}) {
    // the roster: unique carried refs, newest message first
    const seen = new Set<string>();
    const wants: any[] = [];
    for (let i = messages.length - 1; i >= 0; i--) {
        const content = messages[i].content;
        if (typeof content === 'string' || !Array.isArray(content)) continue;
        for (const block of content) {
            if (typeof block.ref !== 'string' || seen.has(block.ref)) continue;
            seen.add(block.ref);
            if (carries(block.media_type)) wants.push(block);
        }
    }
    // one fetch per address; admission spends the budget in roster order
    const bytesOf = (data: any) => Math.floor(data.length * 3 / 4); // base64 -> raw
    const admitted = new Map<string, any>(); // ref -> base64 (null: the plane does not hold it)
    const declined = new Map<string, number>(); // ref -> its size, for the honest note
    let spent = 0;
    for (const block of wants) {
        const data = store?.get ? await store.get(block.ref) : null;
        if (data === null || data === undefined) {
            admitted.set(block.ref, null);
            continue;
        }
        const bytes = bytesOf(data);
        if (spent + bytes > budget) {
            declined.set(block.ref, bytes);
            continue;
        }
        spent += bytes;
        admitted.set(block.ref, data);
    }
    const mb = (n: any) => (n / (1024 * 1024)).toFixed(1);
    return messages.map(message => {
        const content = message.content;
        if (typeof content === 'string' || !Array.isArray(content) || !content.some((block: any) => block.ref)) return message;
        const out = [];
        for (const block of content) {
            if (typeof block.ref !== 'string') {
                out.push(block);
                continue;
            }
            if (!carries(block.media_type)) continue; // the wire cannot carry it — its label speaks
            if (declined.has(block.ref)) {
                out.push({
                    type: 'text',
                    text: `[${block.type} ${block.ref} (${mb(declined.get(block.ref))} MB) left off the wire — the request's media budget (${mb(budget)} MB) is spent; the bytes stay on the blob plane, lookup re-loads them on demand]`,
                });
                continue;
            }
            const data = admitted.get(block.ref);
            out.push(
                data === null || data === undefined
                    ? { type: 'text', text: `[${block.type} ${block.ref}: the blob plane does not hold it]` }
                    : { type: modality(block.media_type).kind, source: { type: 'base64', media_type: block.media_type, data } },
            );
        }
        return { ...message, content: out };
    });
}

// The magic-byte table — detection never invents: only signatures this
// table knows can override a declaration; everything else rides as
// declared (null = no opinion). Exported for the OTHER byte seam: the
// upload door holds bytes in hand exactly once too, and the wall is
// the same wall.
export function sniff(base64: any) {
    const head = Buffer.from(base64.slice(0, 24), 'base64');
    if (head.length >= 8 && head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47) return 'image/png';
    if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'image/jpeg';
    if (head.length >= 6 && head.subarray(0, 6).toString('latin1').startsWith('GIF8')) return 'image/gif';
    // RIFF containers split by their form type at bytes 8..12: WEBP is an
    // image, WAVE is audio — the same magic, two modalities.
    if (head.length >= 12 && head.subarray(0, 4).toString('latin1') === 'RIFF') {
        const form = head.subarray(8, 12).toString('latin1');
        if (form === 'WEBP') return 'image/webp';
        if (form === 'WAVE') return 'audio/wav';
    }
    if (head.length >= 5 && head.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
    // audio/video magic — the plane's other two modalities, so a produced
    // file types itself honestly even when its extension lies.
    if (head.length >= 3 && head.subarray(0, 3).toString('latin1') === 'ID3') return 'audio/mpeg'; // MP3 with an ID3 tag
    if (head.length >= 2 && head[0] === 0xff && ((head[1] ?? 0) & 0xe0) === 0xe0) return 'audio/mpeg'; // MP3 frame sync (no tag)
    if (head.length >= 4 && head.subarray(0, 4).toString('latin1') === 'OggS') return 'audio/ogg';
    if (head.length >= 4 && head.subarray(0, 4).toString('latin1') === 'fLaC') return 'audio/flac';
    // ISO-BMFF (mp4/mov/m4a): 'ftyp' box at bytes 4..8; the brand at 8..12
    // tells audio-only (M4A) from video (mp4/mov).
    if (head.length >= 12 && head.subarray(4, 8).toString('latin1') === 'ftyp') {
        return head.subarray(8, 12).toString('latin1').startsWith('M4A') ? 'audio/mp4' : 'video/mp4';
    }
    if (head.length >= 4 && head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) return 'video/webm'; // EBML (webm/matroska)
    return null;
}

// The ingest rule, WHOLE — what type bytes land as, given a declaration.
// Two truths, in rank: the bytes' magic wins over any declaration
// (sniff above); when the magic is silent, a SPECIFIC declaration
// stands (textness is coarser than text/markdown or application/json
// and never overrides them); and when the declaration claims nothing —
// octet-stream is ignorance, not a type — bytes that read as clean
// UTF-8 land as text. Text is the machine's own currency: everything
// text IS (a #! server, a config, a source file) must LAND as text or
// the loop breaks — lifted off a disk as an opaque blob, no exec runs
// it and no connect stands it. One home for the whole rule; every byte
// door (record's file, acquire's members, a resident's inline media)
// asks here, so no door can type more honestly than another.
export function ingestType(declared: any, base64: any) {
    const sniffed = sniff(base64);
    if (sniffed !== null) return sniffed;
    if (typeof declared === 'string' && declared !== 'application/octet-stream') return declared;
    return isText(base64) ? 'text/plain' : 'application/octet-stream';
}

// Textness, read off the bytes: non-empty, NUL-free, valid UTF-8 — the
// cheap two-check truth (a NUL short-circuits virtually every binary;
// the fatal decode catches the rest).
function isText(base64: any) {
    const bytes = Buffer.from(base64, 'base64');
    if (bytes.length === 0 || bytes.includes(0)) return false;
    try {
        new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        return true;
    } catch {
        return false;
    }
}
