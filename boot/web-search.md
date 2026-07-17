---
name: web-search
description: Searches the live web — Google results over the platform's Serper key when provisioned ($SERPER_API_KEY), falling back to keyless HTML faces (DuckDuckGo, Bing, Mojeek) — returns ranked results as title, URL and snippet. Use to find pages, facts, current events or documentation; read a result with fetch-url.
inputSchema:
  type: object
  required:
    - query
  properties:
    query:
      type: string
      description: the search query, plain words
    count:
      type: integer
      description: results to return — default 8, at most 20
metadata:
  identity: web-search/1
---
#!/usr/bin/env node
// web-search — the machine's search hand. Two lanes, asked in order:
//   serper   the OFFICIAL face — Google results over the Serper API.
//            The credential is the PLATFORM's, one key per deployment
//            exactly like the model's: the operator provisions
//            RATCHET_SECRET_SERPER_API_KEY in the server env and it
//            rides every run's env as $SERPER_API_KEY — never a
//            per-user key (a user vault cannot shadow it; the env
//            layer wins).
//   faces    keyless HTML faces (DuckDuckGo full and lite, Bing,
//            Mojeek), asked in order until one answers — what keeps a
//            keyless deployment searching, the same trade as the
//            model's keyless local wires. Different networks wall
//            different engines, so the faces cover for each other.
// Results come back ranked — title, URL, snippet — and an empty
// answer says WHY it is empty (a refused key, a challenge page, a
// network fault), never silence.
'use strict';
const FACES = [
    { name: 'html', label: 'duckduckgo html', url: 'https://html.duckduckgo.com/html/', post: true },
    { name: 'lite', label: 'duckduckgo lite', url: 'https://lite.duckduckgo.com/lite/', post: true },
    { name: 'bing', label: 'bing', url: 'https://www.bing.com/search', post: false },
    { name: 'mojeek', label: 'mojeek', url: 'https://www.mojeek.com/search', post: false },
];

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', hellip: '…', laquo: '«', raquo: '»', ldquo: '“', rdquo: '”', rsquo: '’' };
function plain(html) {
    return html
        .replace(/<[^>]+>/g, ' ')
        .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole, code) => {
            if (code[0] === '#') {
                const n = code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
                return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : whole;
            }
            return NAMED[code.toLowerCase()] ?? whole;
        })
        .replace(/\s+/g, ' ')
        .trim();
}

// The official face: one POST, structured JSON back — organic results
// plus the engine's own direct answers (answer box, knowledge graph),
// which LEAD the listing when present. The key rides only the request
// header, never the output.
async function serper(query, count) {
    const res = await fetch('https://google.serper.dev/search', {
        method: 'POST',
        signal: AbortSignal.timeout(20000),
        headers: { 'x-api-key': process.env.SERPER_API_KEY, 'content-type': 'application/json' },
        body: JSON.stringify({ q: query, num: count }),
    });
    if (!res.ok) {
        return { walled: `serper answered ${res.status}${res.status === 401 || res.status === 403 ? ' — the platform key was refused' : res.status === 429 ? ' — the platform key is over quota' : ''}`, results: [], lead: [] };
    }
    const page = await res.json();
    const results = (Array.isArray(page.organic) ? page.organic : [])
        .map(r => ({ title: String(r.title ?? '').trim(), url: String(r.link ?? '').trim(), snippet: String(r.snippet ?? '').trim() }))
        .filter(r => r.title !== '' && /^https?:\/\//.test(r.url));
    const lead = [];
    const box = page.answerBox;
    if (box && (box.answer || box.snippet)) lead.push(`answer: ${box.answer ?? box.snippet}${box.link ? ` (${box.link})` : ''}`);
    const kg = page.knowledgeGraph;
    if (kg?.title && (kg.description || kg.type)) lead.push(`about: ${kg.title}${kg.type ? ` — ${kg.type}` : ''}${kg.description ? `: ${kg.description}` : ''}`);
    return { walled: null, results, lead };
}

// The engines wrap every target in their redirect — DuckDuckGo as
// //duckduckgo.com/l/?uddg=<encoded>, Bing as /ck/a?…&u=a1<base64url> —
// unwrap to the real URL; a Bing redirect that carries no target (an
// ad, a module link) is dropped.
function unwrap(href) {
    const ddg = /[?&]uddg=([^&]+)/.exec(href);
    if (ddg !== null) {
        try { return decodeURIComponent(ddg[1]); } catch { return null; }
    }
    const bing = /[?&]u=a1([^&]+)/.exec(href);
    if (bing !== null) {
        try {
            const url = Buffer.from(bing[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
            return /^https?:\/\//.test(url) ? url : null;
        } catch { return null; }
    }
    if (/bing\.com\/(ck\/|aclick)/.test(href)) return null;
    if (href.startsWith('//')) href = 'https:' + href;
    return /^https?:\/\//.test(href) ? href : null;
}

// Every face carries the same two planes — anchors that are results,
// snippet elements — zipped by order. Ads ride a different redirect
// (y.js / ad_domain) and are dropped.
const ANCHORS = {
    html: /<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g,
    lite: /<a[^>]*rel="nofollow"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g,
    bing: /<h2[^>]*><a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g,
    mojeek: /<a[^>]*class="title"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g,
};
const SNIPPETS = {
    html: /class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div|span)>/g,
    lite: /class=['"]result-snippet['"][^>]*>([\s\S]*?)<\/td>/g,
    bing: /<p class="b_lineclamp[^"]*"[^>]*>([\s\S]*?)<\/p>/g,
    mojeek: /<p class="s">([\s\S]*?)<\/p>/g,
};
function parse(html, face) {
    const anchors = [];
    const anchorRe = ANCHORS[face];
    anchorRe.lastIndex = 0;
    for (let hit; (hit = anchorRe.exec(html)) !== null; ) {
        if (/y\.js|ad_domain=|ad_provider=/.test(hit[1])) continue;
        const url = unwrap(hit[1].replace(/&amp;/g, '&'));
        const title = plain(hit[2]);
        if (url !== null && title !== '') anchors.push({ title, url });
    }
    const snippets = [];
    const snippetRe = SNIPPETS[face];
    snippetRe.lastIndex = 0;
    for (let hit; (hit = snippetRe.exec(html)) !== null; ) snippets.push(plain(hit[1]));
    return anchors.map((a, i) => ({ ...a, snippet: snippets[i] ?? '' }));
}

async function ask(face, query) {
    const res = await fetch(face.post ? face.url : `${face.url}?q=${encodeURIComponent(query)}`, {
        method: face.post ? 'POST' : 'GET',
        redirect: 'follow',
        signal: AbortSignal.timeout(20000),
        headers: {
            'user-agent': 'Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0',
            accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
            'accept-language': 'en-US,en;q=0.5',
            ...(face.post ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
        },
        body: face.post ? `q=${encodeURIComponent(query)}&kl=wt-wt` : undefined,
    });
    const html = await res.text();
    if (!res.ok || /anomaly|challenge|detected unusual traffic/i.test(html.slice(0, 3000))) {
        return { walled: `the ${face.name} face answered ${res.status}${res.ok ? ' with a challenge page' : ''}`, results: [] };
    }
    return { walled: null, results: parse(html, face.name) };
}

function render(query, shown, total, label, lead = []) {
    console.log(
        `web-search: "${query}" — ${shown.length} of ${total} results (${label})\n` +
            (lead.length > 0 ? `\n${lead.join('\n')}\n` : '') +
            `\n` +
            shown.map((r, i) => `${i + 1}. ${r.title}\n   ${r.url}${r.snippet ? `\n   ${r.snippet}` : ''}`).join('\n'),
    );
}

async function main() {
    const input = JSON.parse(require('node:fs').readFileSync(0, 'utf8') || '{}');
    const query = String(input.query ?? '').trim();
    if (query === '') {
        console.error('web-search: an empty query searches nothing');
        process.exit(1);
    }
    const count = Math.min(Math.max(1, Math.trunc(Number(input.count ?? 8)) || 8), 20);
    const said = [];
    if (process.env.SERPER_API_KEY) {
        try {
            const answer = await serper(query, count);
            if (answer.walled === null && (answer.results.length > 0 || answer.lead.length > 0)) {
                render(query, answer.results.slice(0, count), answer.results.length, 'google — serper', answer.lead);
                return;
            }
            said.push(answer.walled ?? 'serper: answered but no results');
        } catch (err) {
            said.push(`serper: ${err?.name === 'TimeoutError' ? 'timed out after 20 s' : String(err?.cause?.code ?? err?.message ?? err)}`);
        }
    } else {
        said.push('serper: no $SERPER_API_KEY on the env (the operator provisions RATCHET_SECRET_SERPER_API_KEY for the official face)');
    }
    for (const face of FACES) {
        let answer;
        try {
            answer = await ask(face, query);
        } catch (err) {
            said.push(`${face.name}: ${err?.name === 'TimeoutError' ? 'timed out after 20 s' : String(err?.cause?.code ?? err?.message ?? err)}`);
            continue;
        }
        if (answer.walled !== null) {
            said.push(answer.walled);
            continue;
        }
        if (answer.results.length === 0) {
            said.push(`${face.name}: answered but no results parsed`);
            continue;
        }
        render(query, answer.results.slice(0, count), answer.results.length, face.label);
        return;
    }
    console.log(`web-search: "${query}" — no results. ${said.join('; ')}. Rephrase the query, or fetch-url a source you already know.`);
}

main().catch(err => {
    console.error(`web-search: ${String(err?.message ?? err)}`);
    process.exit(1);
});
