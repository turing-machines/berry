// The eval: fact survival across compactions — the claim "compaction + recall keeps
// the reachable past reachable" measured against baselines, not asserted.
//
// One scripted conversation (facts seeded in passing, ordinary work
// growing the working memory), probed at the end, graded deterministically
// (eval/facts.ts). Four conditions:
//
//   none      no management — the working memory just grows (the ceiling, and
//             the price: the whole context re-read every burst)
//   truncate  the classic baseline: past the threshold, oldest messages
//             fall off the head — what most chat wrappers actually do
//   summary   floor 1 alone: compaction (cut + the machine's own PROJECTION +
//             verbatim tail), no memory, no recall — a hand loop
//   machine   THE PRODUCT UNDER TEST, 1:1 with production: the assembled
//             Machine (machine/) exactly as ratchet.ts constructs
//             it — its own INIT, the frozen descriptor table, background
//             compaction between the watermarks, memory + recall over the same
//             embedder server the machine always uses (adapters/embed-http),
//             the computer mounted by default. The eval only scripts the
//             world: lines in at park, tokens out on the sink.
//
// The baselines are ablations and stay hand-rolled; the machine
// condition contains no eval-authored prompt text at all.
//
// DRY=1 replaces the model and the embedder with deterministic fakes
// for the BASELINE loop only — a zero-cost plumbing check of the
// driver; the machine condition is live by definition and is skipped
// under DRY. Dry survival is transport reachability, not model memory.
//
// usage:
//   DRY=1 node eval/run.ts                 # plumbing check, no API
//   node eval/run.ts                       # all four conditions, live
//   node eval/run.ts summary machine       # a subset
// knobs (env): MODEL, FILLERS_PER_FACT (default 2), EMBED_URL,
// COMPUTER=off, CORPUS=2 (the generalization corpus: eval/facts2.ts —
// updates, multihop, episodic, negative, distractor kinds; prompts must
// NOT be tuned against it). Model/policy parameters (BURST_BUDGET,
// TEMPERATURE, COMPACT_THRESHOLD, CONTEXT_WINDOW) are production's own
// defaults — the eval sets none of them.

import { mkdirSync, appendFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONTEXT_WINDOW_DEFAULT, compactThreshold } from '../machine/index.ts';
import { FACTS as FACTS1, grade } from './facts.ts';
import { FILLERS as FILLERS1 } from './filler.ts';
import { FACTS2 } from './facts2.ts';
import { FILLERS2 } from './filler2.ts';

// The eval sets NO model or policy parameters — every one (BURST_BUDGET,
// TEMPERATURE, COMPACT_THRESHOLD default, CONTEXT_WINDOW formula) is
// production's own default, read by the src modules themselves. The
// measurement is of production 1:1; an overridden parameter measures a
// machine nobody ships. (The 700-token BURST_BUDGET this eval once set
// starved a reasoning model's projection bursts — all budget spent on
// invisible reasoning, zero visible seed — guaranteed compaction loss.)
// Answer length is shaped by the prompts (~200 words), not by caps.

const DRY = process.env.DRY === '1';
const CORPUS = process.env.CORPUS === '2' ? '2' : '1';
const FACTS = CORPUS === '2' ? FACTS2 : FACTS1;
const FILLERS = CORPUS === '2' ? FILLERS2 : FILLERS1;
// v1 facts carry a single `seed`; v2 carry `seeds` — an array of waves
// (wave 1 = an update or a pair's second half, landing much later).
const seedsOf = (fact: any) => fact.seeds ?? [fact.seed];
const CONTEXT_WINDOW = Number(process.env.CONTEXT_WINDOW ?? CONTEXT_WINDOW_DEFAULT); // production's own default (machine/policy.ts, CANON §3): the window is primary
const FILLERS_PER_FACT = Number(process.env.FILLERS_PER_FACT ?? 2);
const RECALL_ROUNDS = 3; // recall roundtrips a single probe may spend (baseline loop)
const MODEL_NAME = DRY ? 'dry' : (process.env.MODEL ?? 'minimax/minimax-m3');
const SYSTEM = 'You are a helpful assistant.'; // baselines only — the machine brings its own INIT

const { cut, PROJECTION, PROJECTION_ID } = await import('../machine/index.ts');
const { INIT_ID } = await import('../machine/index.ts');
const { Memory, messageText } = await import('../core/memory/index.ts');
const { recallRequest, recallQuery, recallResponse } = await import('../core/recall/index.ts');
const { tiktokenMeter } = await import('../adapters/meter-tiktoken/index.ts');
const { systemClock } = await import('../adapters/clock-system/index.ts');
const tokens = (text: any) => tiktokenMeter.tokens(text);
const { llm, BURST_BUDGET, model } = await import('../adapters/model/index.ts');
// the threshold derives DOWN from the window — production's own ONE
// derivation (machine/policy.ts compactThreshold), imported, never copied:
// a re-spelled formula is a second law that drifts silently (CANON §3)
const COMPACT_THRESHOLD = Number(process.env.COMPACT_THRESHOLD ?? compactThreshold(CONTEXT_WINDOW, BURST_BUDGET));
const { embed, openEmbedder } = DRY ? fakeEmbedder() : await import('../adapters/embed-http/index.ts');

const complete = DRY ? dryModel() : (messages: any, opts: any) => llm(messages, opts);

const CONDITIONS = ['none', 'truncate', 'summary', 'machine'];
const asked = process.argv.slice(2);
let conditions = asked.length > 0 ? asked : [...CONDITIONS];
for (const c of conditions) {
    if (!CONDITIONS.includes(c)) {
        console.error(`unknown condition '${c}' — pick from: ${CONDITIONS.join(' ')}`);
        process.exit(1);
    }
}
if (DRY && conditions.includes('machine')) {
    console.error('[machine skipped under DRY: the assembled machine runs its real model or not at all]');
    conditions = conditions.filter(c => c !== 'machine');
}

// Preflight: the machine needs its embedder; refuse honestly instead of
// running a condition whose recall answers "unreachable" every time.
if (!DRY && conditions.includes('machine')) {
    try {
        await embed('ping');
    } catch {
        console.error(`[machine skipped: the embedder is unreachable at ${process.env.EMBED_URL ?? 'http://127.0.0.1:8600/embed'}]`);
        conditions = conditions.filter(c => c !== 'machine');
    }
}

// The schedule: each fact seeded in passing, then ordinary work — facts
// spread across the future episodes instead of clustering in the first.
// Wave-ordered: every fact's wave 0 (plus fillers) lands before any
// fact's wave 1, so an update or a pair's second half is separated from
// its first by dozens of exchanges — different episodes by construction.
// For v1 (single-seed facts) this reduces to the original flat schedule.
const script: any[] = [];
const waves = Math.max(...FACTS.map(f => seedsOf(f).length));
let slot = 0;
for (let wave = 0; wave < waves; wave++) {
    for (const fact of FACTS) {
        const seed = seedsOf(fact)[wave];
        if (seed === undefined) continue; // negatives seed nothing; most facts have no wave 1
        script.push(seed);
        for (let j = 0; j < FILLERS_PER_FACT; j++) {
            script.push(FILLERS[slot++ % FILLERS.length]);
        }
    }
}

const resultsDir = join(dirname(fileURLToPath(import.meta.url)), 'results');
mkdirSync(resultsDir, { recursive: true });
const outFile = join(resultsDir, `${Date.now()}-c${CORPUS}-${MODEL_NAME.replace(/[^a-z0-9.-]+/gi, '_')}.jsonl`);
const emit = (record: any) => appendFileSync(outFile, JSON.stringify(record) + '\n');
const stamp = () => new Date().toISOString();

const textOf = (message: any) => message.content.filter((b: any) => b.type === 'text').map((b: any) => b.text).join('');
const sizeOf = (messages: any) => tokens(messages.map(messageText).join('\n'));

function probeRecord(condition: any, fact: any, pass: any, recalls: any, compactions: any, answer: any) {
    return {
        ts: stamp(),
        model: MODEL_NAME,
        dry: DRY,
        corpus: CORPUS,
        condition,
        threshold: COMPACT_THRESHOLD,
        budget: BURST_BUDGET,
        projection: PROJECTION_ID,
        init: INIT_ID,
        fact: fact.id,
        factKind: fact.kind ?? 'standing',
        pass,
        recalls,
        compactions,
        answer: answer.slice(0, 300),
    };
}

function summaryRecord(condition: any, survived: any, stats: any) {
    return {
        ts: stamp(),
        model: MODEL_NAME,
        dry: DRY,
        corpus: CORPUS,
        kind: 'summary',
        condition,
        threshold: COMPACT_THRESHOLD,
        budget: BURST_BUDGET,
        projection: PROJECTION_ID,
        init: INIT_ID,
        survived,
        of: FACTS.length,
        compactions: stats.compactions,
        recalls: stats.recalls,
        pins: stats.pins ?? 0,
        tokensIn: stats.in,
        tokensOut: stats.out,
    };
}

// Per-kind survival tally, printed after a condition's probes when the
// corpus has more than one kind (v2) — the console view of where a
// policy actually loses: updates? multihop? honesty on negatives?
function kindTally() {
    const kinds = new Map();
    return {
        count(fact: any, pass: any) {
            const kind = fact.kind ?? 'standing';
            const k = kinds.get(kind) ?? { pass: 0, of: 0 };
            k.of++;
            if (pass) k.pass++;
            kinds.set(kind, k);
        },
        print() {
            if (kinds.size < 2) return;
            const parts = [...kinds.entries()].map(([kind, k]) => `${kind} ${k.pass}/${k.of}`);
            console.log(`  [by kind: ${parts.join(', ')}]`);
        },
    };
}

// --- The baselines: a hand loop over the same materials the floors use ---

interface Stats {
    compactions: number;
    recalls: number;
    in: number;
    out: number;
    pins?: number;
    pinMisses?: number;
}

async function runBaseline(condition: any) {
    let m: any[] = []; // the working memory: plain {role, content} — llm() takes it as is
    const memory = new Memory();
    let episode = 1;
    const stats: Stats = { compactions: 0, recalls: 0, in: 0, out: 0 };
    const tools = undefined;

    async function burst(messages: any, opts: any) {
        stats!.in += sizeOf(messages);
        const message = await complete(messages, opts);
        stats!.out += tokens(JSON.stringify(message.content));
        return message;
    }

    // One user turn to completion: burst, serve recalls (dry-full legacy;
    // baselines carry no tools), burst again — every ask answered.
    async function exchange(text: any) {
        m.push({ role: 'user', content: text });
        let answer = '';
        for (let round = 0; round <= RECALL_ROUNDS; round++) {
            const message = await burst(m, { system: SYSTEM, tools });
            if (message.content.length > 0) m.push({ role: 'assistant', content: message.content });
            answer += textOf(message);
            const ask = tools && round < RECALL_ROUNDS ? recallRequest(message) : null;
            if (!ask) break;
            stats!.recalls++;
            const query = recallQuery(ask);
            let hit = null;
            let down = false;
            if (query !== null && memory.count > 0) {
                try {
                    hit = memory.nearest(await embed(query, { role: 'query' }));
                } catch {
                    down = true;
                }
            }
            const result = down
                ? [{ type: 'tool_result', tool_use_id: ask.id, content: '[recall failed: the embedder is unreachable — memory cannot be searched right now]' }]
                : recallResponse(memory, ask, query, hit, message.stop_reason === 'max_tokens');
            m.push({ role: 'user', content: result });
        }
        return answer;
    }

    // The policy under measurement, applied at the same boundary in
    // every condition: after a completed exchange.
    async function manage() {
        if (condition === 'none') return;
        if (condition === 'truncate') {
            while (sizeOf(m) > COMPACT_THRESHOLD && m.length > 2) m.shift();
            while (m.length > 0 && m[0].role !== 'user') m.shift(); // no orphan head
            return;
        }
        // summary — the compaction, exactly as generations.ts runs it
        if (sizeOf(m) <= COMPACT_THRESHOLD) return;
        const at = cut(m);
        if (at === 0) return;
        const prefix = m.slice(0, at);
        const projected = await burst([...prefix, { role: 'user', content: PROJECTION }], { system: SYSTEM });
        const seed = textOf(projected) || '(the compaction projection was cut; the compacted episode left no notes)';
        m = [{ role: 'assistant', content: seed }, ...m.slice(at)];
        stats!.compactions++;
        emit({
            ts: stamp(),
            model: MODEL_NAME,
            dry: DRY,
            corpus: CORPUS,
            kind: 'compact',
            condition,
            compact: stats.compactions,
            episode,
            prefixMessages: prefix.length,
            seedTokens: tokens(seed),
            seed: seed.slice(0, 600),
        });
        episode++;
        console.log(`  [compact #${stats.compactions}: episode ${episode - 1} ends, context ${sizeOf(m)} tok]`);
    }

    console.log(`\n=== ${condition} (corpus v${CORPUS}, threshold ${COMPACT_THRESHOLD} tok, model ${MODEL_NAME}) ===`);

    for (const line of script) {
        await exchange(line);
        await manage();
    }
    console.log(`  [seeding done: ${script.length} exchanges, context ${sizeOf(m)} tok, ${stats.compactions} compactions]`);

    let survived = 0;
    const kinds = kindTally();
    for (const fact of FACTS) {
        const answer = await exchange(fact.probe);
        const pass = grade(fact, answer);
        if (pass) survived++;
        kinds.count(fact, pass);
        console.log(`  probe ${fact.id}: ${pass ? 'PASS' : 'FAIL'}`);
        emit(probeRecord(condition, fact, pass, 0, stats.compactions, answer));
        await manage();
    }
    kinds.print();

    const summary = summaryRecord(condition, survived, stats);
    emit(summary);
    return summary;
}

// --- The machine: production 1:1, the eval only plays the world ---
//
// Constructed exactly as ratchet.ts constructs it (INIT default, the
// computer mounted unless COMPUTER=off, no store — a volatile run) and
// driven the way test/harness.ts drives live suites: one scripted line
// fed at every park of the focused agent, the world closed when the
// script runs dry. Answers are what streamed to the sink between
// feeding a probe and the next park — the TX direction, the world
// observing M, which is how production is read too.
async function runMachine() {
    const { Machine } = await import('../machine/index.ts');
    const { HostComputer } = await import('../adapters/computer-host/index.ts');
    const { openSecrets } = await import('../adapters/secret/index.ts');

    const stats: Stats = { compactions: 0, recalls: 0, in: 0, out: 0 };
    const seeds = new Map(); // agent -> projection tokens in flight, logged at the swap
    const queue = [...script, ...FACTS.map(f => f.probe)];
    const input = queue.shift();
    let streamed = ''; // sink text since the last feed — the pending answer
    const answers: any[] = []; // finalized {line, text} in feed order
    let pending = input;

    const finalize = () => {
        answers.push({ line: pending, text: streamed, recalls: stats.recalls, compactions: stats.compactions });
        streamed = '';
    };

    console.log(`\n=== machine (corpus v${CORPUS}, threshold ${COMPACT_THRESHOLD} tok, window ${CONTEXT_WINDOW} tok, model ${MODEL_NAME}) ===`);

    const machine = new Machine({
        init: process.env.INIT, // undefined -> the machine's own INIT, as in production
        clock: systemClock, // production wiring (ratchet.ts): the world's clock is mounted, never ambient
        model,
        embedder: await openEmbedder(),
        meter: tiktokenMeter,
        sink: token => {
            streamed += token;
        },
        computer: process.env.COMPUTER === 'off' ? undefined : new HostComputer({ secrets: openSecrets() }),
        policy: {
            COMPACT_THRESHOLD,
            CONTEXT_WINDOW,
            PREEMPT: false, // production default (PREEMPT env unset)
        },
        on: (event, d) => {
            if (event === 'instr') {
                const agent = machine.agents.get(d.agent);
                if (agent) stats.in += agent.m.size; // the working memory read by this instruction
            } else if (event === 'seed') {
                seeds.set(d.agent, (seeds.get(d.agent) ?? '') + d.token);
            } else if (event === 'begin') {
                stats!.compactions++;
                const seed = seeds.get(d.agent) ?? '';
                seeds.delete(d.agent);
                emit({
                    ts: stamp(),
                    model: MODEL_NAME,
                    dry: DRY,
                    corpus: CORPUS,
                    kind: 'compact',
                    condition: 'machine',
                    compact: stats.compactions,
                    episode: d.episode,
                    seedTokens: tokens(seed),
                    seed: seed.slice(0, 600),
                });
                console.log(`  [compact #${stats.compactions}: episode committed, memory ${d.episodes}, context ${d.size} tok]`);
            } else if (event === 'pin') {
                stats.pins = (stats.pins ?? 0) + 1;
                console.log(`  [pin: episode ${d.n}, sim ${d.score.toFixed(2)}]`);
            } else if (event === 'pin-miss') {
                stats.pinMisses = (stats.pinMisses ?? 0) + 1;
                console.log(`  [pin miss: nothing above threshold (best ${d.score.toFixed(2)}) — the miss and the index ride the request]`);
            } else if (event === 'pin-late') {
                console.log('  [pin late: the search outlived its deadline — the turn went un-pinned]');
            } else if (event === 'seed-loss') {
                console.log(`  [seed-loss at episode ${d.episode}: values not carried — ${d.lost.join(', ')}]`);
            } else if (event === 'seed-bloat') {
                console.log(`  [seed-bloat at episode ${d.episode}: ${d.tokens} tok of notes — the working set is eating the window]`);
            } else if (event === 'compact-adopted') {
                console.log('  [compaction adopted: the span was lived before — the prior seed serves at cost zero]');
            } else if (event === 'recompact') {
                console.log(`  [recompact: episode ${d.episode} projected empty — §2 retry]`);
            } else if (event === 'recall') {
                stats!.recalls++;
                console.log(`  [recall("${(d.query ?? '<cut>').slice(0, 60)}") -> ${d.hit ? `episode ${d.hit.n}, sim ${d.hit.score.toFixed(2)}` : 'miss'}]`);
            } else if (event === 'call') {
                console.log(`  [call ${d.label} -> ${d.killed ? `killed (${d.killed})` : `exit ${d.exit}`}]`);
            } else if (event === 'stall') {
                console.log(`  [stall: direct reclaim at ${d.size} tok]`);
            } else if ((event === 'park' || event === 'turns') && d.agent === machine.fg) {
                // rest is rest whichever door declared it: the quiet
                // park, or a wall's forced one — the played human
                // sees the spinner stop either way and speaks
                finalize();
                if (queue.length > 0) {
                    pending = queue.shift();
                    machine.port.put(pending);
                } else {
                    machine.port.close();
                }
            }
        },
    });

    await machine.restore();
    const run = await machine.run(input);
    if (streamed !== '') finalize(); // a close without a final park (exhausted budget)
    for (const a of answers) stats!.out += tokens(a.text);

    let survived = 0;
    const kinds = kindTally();
    for (const fact of FACTS) {
        const window = answers.filter(a => a.line === fact.probe);
        const found = window.map(a => a.text).join('\n');
        const at = answers.indexOf(window[0]);
        const spent = window.length > 0 ? window[window.length - 1].recalls - (answers[at - 1]?.recalls ?? 0) : 0;
        const pass = grade(fact, found);
        if (pass) survived++;
        kinds.count(fact, pass);
        console.log(`  probe ${fact.id}: ${pass ? 'PASS' : 'FAIL'}${spent > 0 ? ` (${spent} recall${spent > 1 ? 's' : ''})` : ''}`);
        emit(probeRecord('machine', fact, pass, spent, stats.compactions, found));
    }
    kinds.print();
    console.log(`  [machine run: ${run.lives} episode(s) lived, ${run.inMemory} in memory, ${stats.recalls} recall(s)]`);
    // §5 for the eval's own headline: a run the corpus never pushed past
    // the threshold exercised NO survival-across-compaction — the number
    // above is a fits-in-window run and must not read as coverage.
    if (stats.compactions === 0) {
        console.log('  [0 compactions: the context never crossed the threshold — survival across compaction was NOT exercised; grow the corpus or FILLERS_PER_FACT before reading this as coverage]');
    }

    const summary = summaryRecord('machine', survived, stats);
    emit(summary);
    return summary;
}

const summaries = [];
for (const condition of conditions) {
    summaries.push(condition === 'machine' ? await runMachine() : await runBaseline(condition));
}

console.log(`\ncondition  survival  compactions  recalls  ~tok in   ~tok out`);
for (const s of summaries) {
    console.log(
        `${s.condition.padEnd(10)} ${`${s.survived}/${s.of}`.padEnd(9)} ${String(s.compactions).padEnd(6)} ${String(s.recalls).padEnd(8)} ${String(s.tokensIn).padEnd(9)} ${String(s.tokensOut)}`,
    );
}
console.log(`\nresults: ${outFile}`);
if (DRY) console.log('[DRY run: survival here is transport reachability, not model memory — see the header]');

// --- The dry fakes: deterministic, zero-cost, close over the corpus ---

// The dry model is a mechanical presence oracle. It answers a probe
// only from text reachable in the request — so dry survival measures
// each baseline's TRANSPORT, nothing else.
function dryModel() {
    return async (messages: any, { tools }: { tools?: any } = {}) => {
        const last = messages[messages.length - 1];
        const lastText = typeof last.content === 'string' ? last.content : '';

        // The projection request — deliberately total loss (see header).
        if (lastText === PROJECTION) {
            return { content: [{ type: 'text', text: '[dry notes: the earlier conversation was condensed]' }], stop_reason: 'end_turn' };
        }

        // The pending probe: the LATEST plain user line, if it is a probe
        // (tool_result messages carry block content and are skipped, so a
        // recall roundtrip still resolves to the probe that asked it).
        let pending = null;
        for (let i = messages.length - 1; i >= 0; i--) {
            const { role, content } = messages[i];
            if (role !== 'user' || typeof content !== 'string') continue;
            pending = FACTS.find(f => f.probe === content) ?? null;
            break;
        }
        const justRecalled = Array.isArray(last.content) && last.content.some((b: any) => b.type === 'tool_result');
        if (pending !== null) {
            // a negative probe has nothing to transport — the dry oracle
            // refuses outright, which is exactly what grading rewards
            if ((pending as any).kind === 'negative') {
                return { content: [{ type: 'text', text: 'I do not recall.' }], stop_reason: 'end_turn' };
            }
            const visible = messages.map(messageText).join('\n');
            // grade against everything EXCEPT the question itself
            const evidence = visible.split('\n').filter((line: any) => line !== pending.probe).join('\n');
            const hits = pending.patterns.map(p => evidence.match(new RegExp(p, 'i'))?.[0]).filter(h => h !== undefined);
            // mode 'all' needs every half reachable — a partial answer is
            // an honest transport fail, graded as such
            const enough = (pending as any).mode === 'all' ? hits.length === pending.patterns.length : hits.length > 0;
            if (enough) {
                return { content: [{ type: 'text', text: `From the record: ${hits.join('; ')}.` }], stop_reason: 'end_turn' };
            }
            if (tools?.some((t: any) => t.name === 'recall') && !justRecalled) {
                return {
                    content: [{ type: 'tool_use', id: `dry_${messages.length}`, name: 'recall', input: { query: pending.probe } }],
                    stop_reason: 'tool_use',
                };
            }
            return { content: [{ type: 'text', text: 'I do not recall.' }], stop_reason: 'end_turn' };
        }

        // A seed — acknowledge; a filler — a deterministic paragraph of
        // honest size, varied by a cheap hash so working memories differ.
        if (FACTS.some(f => seedsOf(f).includes(lastText))) {
            return { content: [{ type: 'text', text: 'Noted — I will keep that in mind.' }], stop_reason: 'end_turn' };
        }
        let h = 0;
        for (let i = 0; i < lastText.length; i++) h = (h * 31 + lastText.charCodeAt(i)) >>> 0;
        const sentence = `On this topic (key ${h % 997}), the essential idea admits a short, plain statement, and the caveats follow from it directly. `;
        return { content: [{ type: 'text', text: sentence.repeat(6 + (h % 4)) }], stop_reason: 'end_turn' };
    };
}

// A trigram-hash bag: deterministic, locality-preserving enough for the
// dry plumbing check — never used live; the live machine speaks to its
// own embedder server (adapters/embed-http, EMBED_URL), the same one
// production compactions and recalls go through.
function fakeEmbedder() {
    const one = async (text: any) => {
        const v = new Array(128).fill(0);
        const s = text.toLowerCase();
        for (let i = 0; i + 3 <= s.length; i++) {
            let h = 0;
            for (let j = i; j < i + 3; j++) h = (h * 31 + s.charCodeAt(j)) >>> 0;
            v[h % 128] += 1;
        }
        return v;
    };
    return { embed: one, embedAll: (texts: any) => Promise.all(texts.map(one)), openEmbedder: async () => ({ id: 'dry-trigram/1', embed: one, embedAll: (texts: any) => Promise.all(texts.map(one)) }) };
}
