import { ENV_NAME } from './port.ts';
import type { Keyring } from './port.ts';

// The keyring's pure half: the reference implementation (the port's
// proof, CANON §9), the layer composition, and the credential scent.
// No environment, no filesystem, no crypto — those are the adapters'
// media (secret-env, secret-file); this file is what a Rust port
// transliterates first.

// The reference keyring — a frozen in-memory map. The conformance
// suite's subject, and the test harness's honest fake: same contract,
// no medium.
export function keyring(map: Record<string, string> = {}): Keyring {
    const held = new Map(Object.entries(map).filter(([name]) => ENV_NAME.test(name)));
    return Object.freeze({
        names: Object.freeze([...held.keys()]),
        get: async (name: any) => held.get(name),
    });
}

// Read-through layers — first DEFINED value wins ('' is defined: a
// pass-through is honored, never skipped). The composition the roots
// make: the operator's encrypted vault over the environment's names —
// one address space, whichever medium holds it.
export function layered(...keyrings: any[]) {
    const layers = keyrings.filter(layer => layer != null);
    return Object.freeze({
        // A LIVE union: a vault provisioned mid-run (the operator's CLI)
        // shows its new name on the next read — no restart owed.
        get names() {
            return Object.freeze([...new Set(layers.flatMap(layer => layer.names))]);
        },
        get: async (name: any) => {
            for (const layer of layers) {
                const value = await layer.get(name);
                if (value !== undefined) return value;
            }
            return undefined;
        },
    });
}

// The credential scent — does a text smell like a secret? Read by the
// record door to say an honest fact at the moment it matters: the
// trajectory is forever (§10), and a key recorded is a key
// archived. A SCENT, not a wall — the record
// still lands; deliberately conservative (known credential shapes and
// NAME=<opaque> assignments), because a false alarm on every config
// body would teach the model to ignore the true one.
// Each known shape carries the NAME a human would write on the vault:
// the world hands most credentials bare or behind boilerplate ("use
// this token to access the HTTP API:" precedes every BotFather token),
// and the shape alone says which service the key opens — so a shaped
// value that arrives unnamed, or named only by a generic noun, seals
// under its shape's own name instead of waiting in quarantine. A shape
// that names no single service (a JWT) carries null and falls to the
// identifier or the quarantine. Order decides overlaps: sk-ant- reads
// before the wider sk-.
// The JWT arm consumes the optional third segment too: extraction
// must take the WHOLE token — a redaction that leaves the signature
// behind redacts nothing. The Telegram arm (digits:AA…) exists for the
// same reason from the other side: the shape is colon-joined, and the
// assignment pattern's value class (no ':') can only ever take the
// digit half — without this arm a bot token pasted bare would ride the
// journal whole.
const SHAPES: ReadonlyArray<readonly [RegExp, string | null]> = [
    [/sk-ant-[A-Za-z0-9_-]{16,}/, 'ANTHROPIC_API_KEY'],
    [/sk-[A-Za-z0-9_-]{16,}/, 'OPENAI_API_KEY'],
    [/tvly-[A-Za-z0-9_-]{8,}/, 'TAVILY_API_KEY'],
    [/ghp_[A-Za-z0-9]{16,}/, 'GITHUB_TOKEN'],
    [/github_pat_[A-Za-z0-9_]{16,}/, 'GITHUB_TOKEN'],
    [/xox[baprs]-[A-Za-z0-9-]{8,}/, 'SLACK_TOKEN'],
    [/AKIA[A-Z0-9]{16}/, 'AWS_ACCESS_KEY_ID'],
    [/\d{8,10}:AA[A-Za-z0-9_-]{20,}/, 'TELEGRAM_BOT_TOKEN'],
    [/eyJ[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]+)?/, null],
];
const PREFIXES = new RegExp(`\\b(${SHAPES.map(([shape]) => shape.source).join('|')})`);
// The whole-value twins decide WHICH shape a finding is — anchored, so
// a fragment inside a longer opaque never borrows a service's name.
const SHAPE_NAMES = SHAPES.map(([shape, name]) => [new RegExp(`^(?:${shape.source})$`), name] as const);
const shapeName = (value: any) => SHAPE_NAMES.find(([shape]) => shape.test(value))?.[1] ?? null;
// The value class deliberately excludes `.` and `/`: a code body's
// `tokens: ctx.meter.tokens(...)` or a path after `keyboard:` must not
// smell — dotted/slashed opaques that ARE credentials (JWTs) are the
// prefix pattern's catch. The capturing form splits identifier from
// value for extractSecrets below; looksSecret keeps the same source.
// A URL's query parameter (?key=…, &token=…) is NOT an assignment: a
// door link's key is the link's own pass, and a user pasting the
// handed URL back must get their link whole, never a quarantined
// stump — the lookbehind excludes the query context.
const ASSIGNMENT = /(?<![?&])\b([A-Za-z0-9_]*(?:key|token|secret|passw)[A-Za-z0-9_]*)\s*[=:]\s*["']?([A-Za-z0-9+_-]{12,})/i;

export function looksSecret(text: any) {
    return PREFIXES.test(text) || ASSIGNMENT.test(text);
}

// An identifier's keyring name — camelCase and lower_snake normalize
// to the port's UPPER_SNAKE; what cannot wear a lawful name (a leading
// underscore, a leading digit) answers null and the value travels
// unnamed (the quarantine's case, not the vault's). Generic nouns are
// refused too: prose says "my key: sk-..." and a vault holding KEY
// tells nobody anything — the owner names it from quarantine instead.
// API sits in the same class from the world's own boilerplate: "use
// this token to access the HTTP API:" precedes many a pasted token,
// and a vault holding API says as little as one holding KEY.
const GENERIC = new Set(['KEY', 'TOKEN', 'SECRET', 'PASSWORD', 'PASSW', 'PASS', 'CREDENTIAL', 'VALUE', 'BEARER', 'API']);
function nameOf(identifier: any) {
    const upper = identifier.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase();
    return ENV_NAME.test(upper) && !GENERIC.has(upper) ? upper : null;
}

// The extraction — the same scent, asked a sharper question: WHICH
// spans are the credential, and does the text itself name it? Two
// passes. The prefix pass runs first because its value class is wider
// (a JWT's dots): `AUTH_TOKEN=eyJ...` must yield the WHOLE token, not
// the assignment pattern's dot-clipped half — the assignment pass then
// skips any value the prefix pass already holds. Naming, in order: an
// IDENT= or IDENT: before the value wins when it is lawful and
// specific (the text named it deliberately); a generic or absent
// identifier falls to the shape's own name (SHAPES above); a shapeless
// bare paste travels unnamed. Recognition only: what to do with a
// finding (seal, quarantine, redact) is the caller's medium, never
// core's.
export function extractSecrets(text: any) {
    const found: any[] = [];
    const seen = new Set();
    const take = (name: any, value: any) => {
        if (seen.has(value)) return;
        seen.add(value);
        found.push({ name, value });
    };
    for (const hit of text.matchAll(new RegExp(PREFIXES.source, 'g'))) {
        const named = text.slice(0, hit.index).match(/([A-Za-z_][A-Za-z0-9_]*)\s*[=:]\s*["']?$/);
        take((named ? nameOf(named[1]) : null) ?? shapeName(hit[1]), hit[1]);
    }
    for (const hit of text.matchAll(new RegExp(ASSIGNMENT.source, 'gi'))) {
        if (found.some(prior => prior.value.includes(hit[2]))) continue; // the prefix pass took the full form
        take(nameOf(hit[1]), hit[2]);
    }
    return found;
}
