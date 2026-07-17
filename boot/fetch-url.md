---
name: fetch-url
description: Fetches a URL from the live web — an HTML page returns as readable text with links kept as "text [url]", JSON and plain text return verbatim; offset pages through a long document; raw skips the HTML reading. Binary content reports its type and size instead of bytes. Use whenever a task needs to read a web page, an article, an API answer or a raw file. A near-empty answer from an HTML page means it renders by JavaScript — a real browser reads those: lookup("browser-skill").
inputSchema:
  type: object
  required:
    - url
  properties:
    url:
      type: string
      description: the http(s) address to fetch
    offset:
      type: integer
      description: characters to skip from the start of the text — paging for a long document (the answer names the next offset)
    raw:
      type: boolean
      description: return the body verbatim, skipping the HTML-to-text reading
metadata:
  identity: fetch-url/1
---
#!/usr/bin/env node
// fetch-url — the machine's reader of the live web: one URL in, readable
// text out. HTML is read (scripts, styles and chrome dropped; links kept
// as "text [absolute url]"), everything textual returns verbatim, a
// binary reports its shape instead of its bytes. The answer is WINDOWED:
// at most one window of characters per call, and whatever lies past it
// is counted and named with the offset that fetches it — a long page is
// paged, never flooded and never silently cut.
'use strict';
const WINDOW = 12000; // chars per answer — sized under the call's output budget
const CEILING = 4000000; // bytes read at most — a runaway stream dies here, said

const NAMED = {
    amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
    mdash: '—', ndash: '–', hellip: '…', copy: '©', reg: '®', trade: '™',
    laquo: '«', raquo: '»', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’',
    middot: '·', bull: '•', deg: '°', times: '×', minus: '−', sect: '§', euro: '€', pound: '£',
};
function decodeEntities(text) {
    return text.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole, code) => {
        if (code[0] === '#') {
            const n = code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
            return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : whole;
        }
        return NAMED[code.toLowerCase()] ?? whole;
    });
}

// HTML to readable text: structure becomes line breaks, links keep their
// absolute targets, everything decorative falls away.
function readable(html, base) {
    const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1];
    let text = html
        .replace(/<!--[\s\S]*?-->/g, ' ')
        .replace(/<(script|style|noscript|template|svg|head)\b[\s\S]*?<\/\1\s*>/gi, ' ')
        .replace(/<(br|hr)\s*\/?\s*>/gi, '\n')
        .replace(/<a\b[^>]*?href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a\s*>/gi, (whole, dq, sq, bare, inner) => {
            const label = inner.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
            if (label === '') return ' ';
            const href = dq ?? sq ?? bare ?? '';
            let target = '';
            try { target = new URL(href, base).href; } catch { /* an unreadable href is just a label */ }
            if (target === '' || target.startsWith('javascript:') || href.startsWith('#')) return ` ${label} `;
            return ` ${label} [${target}] `;
        })
        .replace(/<img\b[^>]*?alt\s*=\s*(?:"([^"]+)"|'([^']+)')[^>]*>/gi, (whole, dq, sq) => ` [image: ${dq ?? sq}] `)
        .replace(/<li\b[^>]*>/gi, '\n- ')
        .replace(/<h[1-6]\b[^>]*>/gi, '\n\n')
        .replace(/<\/t[dh]\s*>/gi, ' | ')
        .replace(/<\/(p|div|section|article|li|tr|table|ul|ol|h[1-6]|blockquote|pre|figure|form|header|footer|main|nav|aside|dd|dt)\s*>/gi, '\n')
        .replace(/<[^>]+>/g, ' ');
    text = decodeEntities(text)
        .replace(/[ \t\r\u00a0]+/g, ' ')
        .replace(/ ?\n ?/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
    return { title: title ? decodeEntities(title).replace(/\s+/g, ' ').trim() : null, text };
}

async function main() {
    const input = JSON.parse(require('node:fs').readFileSync(0, 'utf8') || '{}');
    const url = String(input.url ?? '').trim();
    if (!/^https?:\/\//i.test(url)) {
        console.error(`fetch-url: "${url}" is not an http(s) address — this tool reads the LIVE WEB only. A local file is exec's to read (cat /abs/path); an adopted tree member is lookup("volume/path").`);
        process.exit(1);
    }
    let res;
    try {
        res = await fetch(url, {
            redirect: 'follow',
            signal: AbortSignal.timeout(25000),
            headers: {
                'user-agent': 'Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0',
                accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
                'accept-language': 'en;q=0.9,*;q=0.5',
            },
        });
    } catch (err) {
        const why = err?.name === 'TimeoutError' ? 'timed out after 25 s' : String(err?.cause?.code ?? err?.message ?? err);
        console.error(`fetch-url: ${url} unreachable — ${why}`);
        process.exit(1);
    }
    const type = (res.headers.get('content-type') ?? '').toLowerCase();
    const textual = type === '' || /^text\/|[/+](json|xml|javascript|yaml|csv|toml)\b|^application\/x-www-form-urlencoded/.test(type);
    if (!textual) {
        const size = res.headers.get('content-length') ?? 'unknown';
        console.log(`${res.url} — ${res.status}, ${type}, ${size} bytes: binary, not shown (curl it in exec if the bytes themselves are needed)`);
        return;
    }
    // read up to the ceiling, honoring the page's own charset
    const charset = /charset=([^;\s]+)/.exec(type)?.[1];
    let decoder;
    try { decoder = new TextDecoder(charset ?? 'utf-8'); } catch { decoder = new TextDecoder(); }
    let body = '';
    let cut = false;
    let got = 0;
    if (res.body) {
        const reader = res.body.getReader();
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            got += value.byteLength;
            body += decoder.decode(value, { stream: true });
            if (got >= CEILING) { cut = true; await reader.cancel(); break; }
        }
        body += decoder.decode();
    } else {
        body = await res.text();
    }

    const raw = input.raw === true;
    const isHtml = /html|xml/.test(type) || (type === '' && /<[a-z!][\s\S]*>/i.test(body.slice(0, 1000)));
    const page = raw || !isHtml ? { title: null, text: body } : readable(body, res.url);
    const text = page.text;
    // an HTML page whose reading comes back nearly empty is almost always
    // a JavaScript-rendered shell — name the cure at the exact moment the
    // miss exists, instead of leaving a silent vacuum where content was
    const jsHint = !raw && isHtml && text.length < 200 ? '\n[nearly empty after reading — the page likely renders by JavaScript; a real browser reads it: lookup("browser-skill")]' : '';
    const offset = Math.max(0, Math.trunc(Number(input.offset ?? 0)) || 0);

    const header =
        `${res.url} — ${res.status}${res.url === url ? '' : ` (from ${url})`}, ${type || 'no content-type'}` +
        `${page.title ? `, "${page.title}"` : ''}, ${text.length} chars${raw ? ' (raw)' : ''}${cut ? ` [body cut at the ${CEILING}-byte ceiling]` : ''}`;
    if (offset >= text.length && text.length > 0) {
        console.log(`${header}\n[offset ${offset} is past the end — the text is ${text.length} chars]`);
        return;
    }
    const window = text.slice(offset, offset + WINDOW);
    const rest = text.length - offset - window.length;
    console.log(`${header}${offset > 0 ? ` (from ${offset})` : ''}\n\n${window}${rest > 0 ? `\n\n[${rest} chars remain — call again with offset: ${offset + WINDOW}]` : ''}${jsHint}`);
}

main().catch(err => {
    console.error(`fetch-url: ${String(err?.message ?? err)}`);
    process.exit(1);
});
