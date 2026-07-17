// Markdown → ANSI for the chat pane. Small on purpose: the window
// re-renders the tail of the conversation on every streamed token, so
// the formatter must be cheap, dependency-free, and tolerant of
// UNFINISHED input — an unclosed fence or a half-arrived table is the
// normal case mid-stream, never an error. Styling closes with the
// specific SGR off-codes (22/23/24/29/39), not a blanket reset, so a
// span inside an already-styled line does not strip the line's own
// escape.

const BOLD = (t: any) => `\x1b[1m${t}\x1b[22m`;
const ITALIC = (t: any) => `\x1b[3m${t}\x1b[23m`;
const STRIKE = (t: any) => `\x1b[9m${t}\x1b[29m`;
const CODE = (t: any) => `\x1b[36m${t}\x1b[39m`;
const DIM = (t: any) => `\x1b[2m${t}\x1b[22m`;
const LINK = (t: any) => `\x1b[4m${t}\x1b[24m`;
const HEAD = (t: any) => `\x1b[1m\x1b[33m${t}\x1b[39m\x1b[22m`;

const plain = (t: any) => t.replace(/\x1b\[[0-9;]*m/g, '');

// Visible terminal width, wcwidth-style: CJK and emoji-presentation
// characters occupy TWO cells, combining marks and joiners occupy none,
// and a variation selector (FE0F) promotes its base character to emoji
// width. String .length lies about all three — a table padded by it
// breaks its own frame on the first ✅.
// BMP emoji-presentation singles: one JS char, two terminal cells —
// the characters the render stack disagrees about (ink's layout counts
// them 2, its output compositor counts string length = 1, so the right
// border shifts on any line that carries one).
const EMOJI = [
    [0x231a, 0x231b], [0x23e9, 0x23ec], [0x23f0, 0x23f0], [0x23f3, 0x23f3], [0x25fd, 0x25fe],
    [0x2614, 0x2615], [0x2648, 0x2653], [0x267f, 0x267f], [0x2693, 0x2693], [0x26a1, 0x26a1],
    [0x26aa, 0x26ab], [0x26bd, 0x26be], [0x26c4, 0x26c5], [0x26ce, 0x26ce], [0x26d4, 0x26d4],
    [0x26ea, 0x26ea], [0x26f2, 0x26f3], [0x26f5, 0x26f5], [0x26fa, 0x26fa], [0x26fd, 0x26fd],
    [0x2705, 0x2705], [0x270a, 0x270b], [0x2728, 0x2728], [0x274c, 0x274c], [0x274e, 0x274e],
    [0x2753, 0x2755], [0x2757, 0x2757], [0x2795, 0x2797], [0x27b0, 0x27b0], [0x27bf, 0x27bf],
    [0x2b1b, 0x2b1c], [0x2b50, 0x2b50], [0x2b55, 0x2b55],
];
const WIDE = [
    ...EMOJI,
    [0x1100, 0x115f], [0x2329, 0x232a],
    [0x2e80, 0x303e], [0x3041, 0x33ff], [0x3400, 0x4dbf], [0x4e00, 0x9fff], [0xa000, 0xa4cf],
    [0xa960, 0xa97f], [0xac00, 0xd7a3], [0xf900, 0xfaff], [0xfe10, 0xfe19], [0xfe30, 0xfe52],
    [0xfe54, 0xfe66], [0xfe68, 0xfe6b], [0xff00, 0xff60], [0xffe0, 0xffe6],
    [0x1f000, 0x1faff], [0x20000, 0x3fffd],
];
const inRange = (ranges: any, c: any) => ranges.some(([lo, hi]: any) => c >= lo && c <= hi);
const wide = (c: any) => inRange(WIDE, c);

// Normalize emoji for the render stack: append the emoji variation
// selector (U+FE0F, invisible — it only confirms the presentation the
// terminal already uses) to every bare BMP emoji, so its string length
// becomes 2 and EVERY width counter in the pipeline — yoga's layout,
// ink's output compositor, this module's vwidth, the terminal — agrees
// on two cells. Run it over anything headed for the screen.
export function emojify(text: any) {
    let out = '';
    for (let i = 0; i < text.length; i++) {
        out += text[i];
        if (inRange(EMOJI, text.charCodeAt(i)) && text.charCodeAt(i + 1) !== 0xfe0f) out += '\ufe0f';
    }
    return out;
}
const zero = (c: any) => c === 0xfe0e || c === 0x200b || c === 0x200d || (c >= 0x0300 && c <= 0x036f);

export function vwidth(text: any) {
    let w = 0;
    let last = 1; // the width the previous code point contributed
    for (const ch of plain(text)) {
        const c = ch.codePointAt(0);
        if (c === 0xfe0f) {
            // emoji variation selector: the base character it follows
            // is drawn at emoji width
            w += last === 1 ? 1 : 0;
            last = 0;
        } else if (zero(c)) {
            last = 0;
        } else {
            last = wide(c) ? 2 : 1;
            w += last;
        }
    }
    return w;
}

// Cut text to a visible width — the emoji-aware slice, running the
// same state machine as vwidth so a variation selector never splits
// from its base character.
function clip(text: any, max: any) {
    let out = '';
    let w = 0;
    let last = 1;
    for (const ch of text) {
        const c = ch.codePointAt(0);
        let step;
        if (c === 0xfe0f) {
            step = last === 1 ? 1 : 0;
            last = 0;
        } else if (zero(c)) {
            step = 0;
            last = 0;
        } else {
            last = wide(c) ? 2 : 1;
            step = last;
        }
        if (w + step > max) break;
        out += ch;
        w += step;
    }
    return { out, w };
}

// Inline spans. Pairs only — an unbalanced marker stays literal until
// its mate streams in. Underscore emphasis is deliberately skipped:
// identifiers (weather_code) outnumber real _italics_ in this chat.
function inline(text: any) {
    return text
        .replace(/`([^`]+)`/g, (_: any, t: any) => CODE(t))
        .replace(/\*\*([^*]+)\*\*/g, (_: any, t: any) => BOLD(t))
        .replace(/(^|[\s(])\*([^*\s][^*]*)\*(?=$|[\s.,;:!?)])/g, (_: any, a: any, t: any) => a + ITALIC(t))
        .replace(/~~([^~]+)~~/g, (_: any, t: any) => STRIKE(t))
        .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_: any, t: any, u: any) => `${LINK(t)} ${DIM(`(${u})`)}`);
}

// One non-table, non-fence line.
function block(line: any, width: any) {
    const header = line.match(/^(#{1,6})\s+(.*)$/);
    if (header) return header[1].length <= 2 ? HEAD(inline(header[2])) : BOLD(inline(header[2]));
    if (/^\s*([-*_])\s*(\1\s*){2,}$/.test(line)) return DIM('─'.repeat(Math.max(4, Math.min(width, 40))));
    const quote = line.match(/^\s*>\s?(.*)$/);
    if (quote) return DIM('┃ ') + inline(quote[1]);
    const bullet = line.match(/^(\s*)[-*+]\s+(.*)$/);
    if (bullet) return `${bullet[1]}• ${inline(bullet[2])}`;
    return inline(line);
}

const isRow = (line: any) => /^\s*\|.*\|\s*$/.test(line);
const isRule = (line: any) => /^\s*\|(\s*:?-+:?\s*\|)+\s*$/.test(line);
const cells = (line: any) =>
    line
        .trim()
        .replace(/^\|/, '')
        .replace(/\|$/, '')
        .split('|')
        .map((cell: any) => cell.trim());

// A whole table block: pad every column to its widest cell (capped so
// the table stays inside the pane), bold the header, draw the rule the
// separator row stood for.
function table(rows: any, width: any) {
    const grid = rows.map(cells);
    const columns = Math.max(...grid.map((row: any) => row.length));
    const widths = Array.from({ length: columns }, (_, k) => Math.max(...grid.map((row: any) => vwidth(inline(row[k] ?? ''))), 1));
    const room = width - (3 * columns + 1);
    if (widths.reduce((a, b) => a + b, 0) > room) {
        const cap = Math.max(3, Math.floor(room / columns));
        for (let k = 0; k < columns; k++) widths[k] = Math.min(widths[k]!, cap);
    }
    const pad = (cell: any, k: any, head: any) => {
        let text = inline(cell ?? '');
        let visible = vwidth(text);
        if (visible > widths[k]!) {
            const cut = clip(plain(text), Math.max(0, widths[k]! - 1));
            text = cut.out + '…';
            visible = cut.w + 1;
        }
        if (head) text = BOLD(text);
        return ' ' + text + ' '.repeat(widths[k]! - visible) + ' ';
    };
    const line = (row: any, head: any) => DIM('│') + row.map((_: any, k: any) => pad(row[k], k, head)).join(DIM('│')) + DIM('│');
    const out = [line(grid[0].concat(Array(columns).fill('')).slice(0, columns), true)];
    out.push(DIM('├' + widths.map(w => '─'.repeat(w + 2)).join('┼') + '┤'));
    for (const row of grid.slice(1)) out.push(line(row.concat(Array(columns).fill('')).slice(0, columns), false));
    return out;
}

// The formatter: line-oriented with two lookahead states — inside a
// fence, and at a header row whose separator already arrived. A table
// header whose rule has NOT streamed in yet renders as plain text and
// upgrades on the next repaint.
export function markdown(text: any, width = 80) {
    const out = [];
    const lines = String(text).split('\n');
    let fence = false;
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const gate = line!.match(/^\s*```\s*(\S*)\s*$/);
        if (gate) {
            fence = !fence;
            out.push(DIM(fence ? `╭─ ${gate[1] || 'code'}` : '╰─'));
            continue;
        }
        if (fence) {
            out.push(DIM('│ ') + line);
            continue;
        }
        if (isRow(line) && isRule(lines[i + 1] ?? '')) {
            const rows = [line];
            let j = i + 2; // the rule row itself renders as the drawn rule
            while (j < lines.length && isRow(lines[j])) rows.push(lines[j]), j++;
            out.push(...table(rows, width));
            i = j - 1;
            continue;
        }
        out.push(block(line, width));
    }
    return out.join('\n');
}
