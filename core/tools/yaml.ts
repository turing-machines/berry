// The YAML-subset reader — how a record's HEAD speaks structure. The
// frontmatter dialect is the Agent Skills open standard's, and the
// standard's head is YAML — so an inputSchema is written the way the
// ecosystem writes one (nested keys, block sequences), not as one line
// of escaped JSON. Core may hold no npm (CANON §1: the ISA is pure), so
// the reader is hand-rolled and its subset is NAMED, honestly:
//
//   IN   block mappings and sequences by indentation; the compact
//        "- key: value" item (continuation keys aligned at dash+2);
//        flow mappings/sequences {…} […] — JSON is YAML's own flow
//        form, so an inline-JSON schema reads verbatim; single- and
//        double-quoted strings; plain scalars with the core types
//        (null/~, true/false, numbers); full-line # comments; plain
//        scalars folding over more-indented continuation lines.
//   OUT  anchors, aliases, tags, multi-documents, block scalars (| and
//        >), inline comments after values, non-string mapping keys. A
//        head needs none of them; hitting one throws with its name, and
//        the caller reports instead of guessing.
//
// Pure ISA: no name resolution, no carrier, no policy — a string in, a
// value out, a thrown Error when the text is outside the subset (the
// walls and scents compose the message; nothing here refuses silently).

const indentOf = (line: string) => line.length - line.trimStart().length;

// A "key:" or "key: value" line — the block mapping's own shape. The
// key may be quoted; a plain key runs to the first ':', and the colon
// must end the line or be followed by a space (YAML's own law — so a
// URL or a clock reading stays a scalar, never a key).
const KEY_RULE = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^\s:'"][^:]*?)\s*:(?:\s+(.*))?$/;
function keyOf(text: string): { key: string; rest: string } | null {
    const hit = KEY_RULE.exec(text);
    if (hit === null) return null;
    return { key: String(scalarOf(hit[1]!)), rest: (hit[2] ?? '').trim() };
}

// The plain-scalar types, resolved the way YAML core schema resolves
// them; anything else is the string itself, verbatim.
export function scalarOf(text: string): any {
    const raw = text.trim();
    if (raw.startsWith('"')) {
        try {
            return JSON.parse(raw);
        } catch {
            throw new Error(`the double-quoted string ${raw.slice(0, 24)}… does not read`);
        }
    }
    if (raw.startsWith("'")) {
        if (!raw.endsWith("'") || raw.length < 2) throw new Error(`the single-quoted string ${raw.slice(0, 24)}… never closes`);
        return raw.slice(1, -1).replaceAll("''", "'");
    }
    if (raw === '' || raw === '~' || raw === 'null') return null;
    if (raw === 'true') return true;
    if (raw === 'false') return false;
    if (/^[+-]?(\d+(\.\d+)?|\.\d+)([eE][+-]?\d+)?$/.test(raw)) return Number(raw);
    return raw;
}

// ── the flow forms — {…} and […], JSON's superset ────────────────────
type Flow = { text: string; at: number };
const ws = (held: Flow) => {
    while (held.at < held.text.length && /\s/.test(held.text[held.at]!)) held.at++;
};

function flowValue(held: Flow): any {
    ws(held);
    const ch = held.text[held.at];
    if (ch === undefined) throw new Error('the flow value ends before it closes');
    if (ch === '{') return flowMap(held);
    if (ch === '[') return flowSeq(held);
    if (ch === '"') {
        let end = held.at + 1;
        while (end < held.text.length && held.text[end] !== '"') end += held.text[end] === '\\' ? 2 : 1;
        if (end >= held.text.length) throw new Error('a double-quoted string never closes');
        const token = held.text.slice(held.at, end + 1);
        held.at = end + 1;
        return scalarOf(token);
    }
    if (ch === "'") {
        let end = held.at + 1;
        for (;;) {
            if (end >= held.text.length) throw new Error('a single-quoted string never closes');
            if (held.text[end] === "'") {
                if (held.text[end + 1] === "'") end += 2;
                else break;
            } else end++;
        }
        const token = held.text.slice(held.at, end + 1);
        held.at = end + 1;
        return scalarOf(token);
    }
    let end = held.at;
    while (end < held.text.length && !',]}:'.includes(held.text[end]!)) end++;
    const raw = held.text.slice(held.at, end);
    held.at = end;
    return scalarOf(raw);
}

function flowMap(held: Flow): Record<string, any> {
    held.at++; // consume '{'
    const node: Record<string, any> = {};
    ws(held);
    if (held.text[held.at] === '}') {
        held.at++;
        return node;
    }
    for (;;) {
        const key = flowValue(held);
        ws(held);
        if (held.text[held.at] !== ':') throw new Error(`a flow mapping key needs ":" after it (near "${held.text.slice(held.at, held.at + 12)}")`);
        held.at++;
        node[String(key)] = flowValue(held);
        ws(held);
        const ch = held.text[held.at];
        if (ch === ',') {
            held.at++;
            ws(held);
            continue;
        }
        if (ch === '}') {
            held.at++;
            return node;
        }
        throw new Error(`a flow mapping entry ends with "," or "}", not "${ch ?? 'the end of the text'}"`);
    }
}

function flowSeq(held: Flow): any[] {
    held.at++; // consume '['
    const node: any[] = [];
    ws(held);
    if (held.text[held.at] === ']') {
        held.at++;
        return node;
    }
    for (;;) {
        node.push(flowValue(held));
        ws(held);
        const ch = held.text[held.at];
        if (ch === ',') {
            held.at++;
            ws(held);
            continue;
        }
        if (ch === ']') {
            held.at++;
            return node;
        }
        throw new Error(`a flow sequence entry ends with "," or "]", not "${ch ?? 'the end of the text'}"`);
    }
}

function parseFlow(text: string): any {
    const held: Flow = { text, at: 0 };
    const value = flowValue(held);
    ws(held);
    if (held.at < held.text.length) throw new Error(`"${held.text.slice(held.at, held.at + 12)}" stands after the flow value already closed`);
    return value;
}

// Does a flow opening close within this text? (quote-aware bracket
// depth — the block reader uses it to gather a flow value that spans
// lines before handing it to the flow parser whole.)
function flowCloses(text: string): boolean {
    let depth = 0;
    let quote: string | null = null;
    for (let i = 0; i < text.length; i++) {
        const ch = text[i]!;
        if (quote !== null) {
            if (quote === '"' && ch === '\\') i++;
            else if (ch === quote) {
                if (quote === "'" && text[i + 1] === "'") i++;
                else quote = null;
            }
            continue;
        }
        if (ch === '"' || ch === "'") quote = ch;
        else if (ch === '{' || ch === '[') depth++;
        else if (ch === '}' || ch === ']') depth--;
    }
    return depth <= 0 && quote === null;
}

// ── the block forms — indentation is the structure ───────────────────
type Read = { node: any; next: number };

// An inline value after "key: " or "- ": a flow opening gathers its
// following lines until it closes; a plain scalar FOLDS over
// more-indented continuation lines (the head convention skills already
// rely on for long descriptions).
function parseInline(lines: string[], at: number, indent: number, rest: string): Read {
    if (rest === '|' || rest === '>') throw new Error('block scalars (| and >) are outside the subset — write the text on one folded line, or quote it');
    if (rest.startsWith('{') || rest.startsWith('[')) {
        let text = rest;
        let next = at + 1;
        while (!flowCloses(text)) {
            if (next >= lines.length || indentOf(lines[next]!) <= indent) throw new Error(`the flow value "${rest.slice(0, 24)}…" never closes`);
            text += ' ' + lines[next]!.trim();
            next++;
        }
        return { node: parseFlow(text), next };
    }
    let text = rest;
    let next = at + 1;
    while (next < lines.length && indentOf(lines[next]!) > indent) {
        const continued = lines[next]!.trim();
        if (keyOf(continued) !== null || continued === '-' || continued.startsWith('- ')) break;
        text += ' ' + continued;
        next++;
    }
    return { node: scalarOf(text), next };
}

function parseMap(lines: string[], at: number, indent: number): Read {
    const node: Record<string, any> = {};
    while (at < lines.length) {
        const lead = indentOf(lines[at]!);
        if (lead < indent) break;
        if (lead > indent) throw new Error(`bad indentation at "${lines[at]!.trim().slice(0, 32)}"`);
        const text = lines[at]!.trim();
        const hit = keyOf(text);
        if (hit === null) throw new Error(`expected a "key: value" line, got "${text.slice(0, 32)}"`);
        if (hit.rest !== '') {
            const read = parseInline(lines, at, indent, hit.rest);
            node[hit.key] = read.node;
            at = read.next;
            continue;
        }
        if (at + 1 < lines.length && indentOf(lines[at + 1]!) > indent) {
            const read = parseNode(lines, at + 1, indentOf(lines[at + 1]!));
            node[hit.key] = read.node;
            at = read.next;
        } else {
            node[hit.key] = null; // a key over nothing is YAML's null
            at++;
        }
    }
    return { node, next: at };
}

function parseSeq(lines: string[], at: number, indent: number): Read {
    const node: any[] = [];
    while (at < lines.length) {
        const lead = indentOf(lines[at]!);
        if (lead < indent) break;
        if (lead > indent) throw new Error(`bad indentation at "${lines[at]!.trim().slice(0, 32)}"`);
        const text = lines[at]!.trim();
        if (text !== '-' && !text.startsWith('- ')) break;
        const rest = text === '-' ? '' : text.slice(2).trim();
        if (rest === '') {
            if (at + 1 < lines.length && indentOf(lines[at + 1]!) > indent) {
                const read = parseNode(lines, at + 1, indentOf(lines[at + 1]!));
                node.push(read.node);
                at = read.next;
            } else {
                node.push(null);
                at++;
            }
            continue;
        }
        const hit = keyOf(rest);
        if (hit !== null) {
            // the compact item "- key: value": a mapping whose first entry
            // rides the dash line — re-read at the dash's column + 2
            // (where YAML's compact form aligns the item's other keys)
            const inner = [' '.repeat(indent + 2) + rest];
            let next = at + 1;
            while (next < lines.length && indentOf(lines[next]!) > indent) {
                inner.push(lines[next]!);
                next++;
            }
            const read = parseMap(inner, 0, indent + 2);
            if (read.next < inner.length) throw new Error(`"${inner[read.next]!.trim().slice(0, 32)}" stands outside its "-" item`);
            node.push(read.node);
            at = next;
            continue;
        }
        const read = parseInline(lines, at, indent, rest);
        node.push(read.node);
        at = read.next;
    }
    return { node, next: at };
}

function parseNode(lines: string[], at: number, indent: number): Read {
    const text = lines[at]!.trim();
    if (text.startsWith('{') || text.startsWith('[')) return parseInline(lines, at, indent - 1, text);
    if (text === '-' || text.startsWith('- ')) return parseSeq(lines, at, indent);
    if (keyOf(text) !== null) return parseMap(lines, at, indent);
    return parseInline(lines, at, indent - 1, text); // a bare scalar node, folded
}

// The one door: a YAML-subset document in, a value out; throws (with
// the offending line named) when the text steps outside the subset.
export function parseYaml(source: any): any {
    if (typeof source !== 'string') return null;
    const lines = source.split('\n').filter(line => line.trim() !== '' && !/^\s*#/.test(line));
    if (lines.length === 0) return null;
    const read = parseNode(lines, 0, indentOf(lines[0]!));
    if (read.next < lines.length) throw new Error(`"${lines[read.next]!.trim().slice(0, 32)}" stands outside the structure above it`);
    return read.node;
}
