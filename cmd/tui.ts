import { writeSync } from 'node:fs';
import { createElement as h, useEffect, useReducer, useState } from 'react';
import { render, Box, Text, useApp, useInput, useStdout } from 'ink';
import wrapAnsi from 'wrap-ansi';
import { Machine, trustOf, PERCEPT, compactThreshold, CONTEXT_WINDOW_DEFAULT, readVolume } from '../machine/index.ts';
import { model, BURST_BUDGET } from '../adapters/model/index.ts';
import { systemClock } from '../adapters/clock-system/index.ts';
import { openEmbedder } from '../adapters/embed-http/index.ts';
import { tiktokenMeter } from '../adapters/meter-tiktoken/index.ts';
import { FsStore } from '../adapters/store-fs/index.ts';
import { HostComputer } from '../adapters/computer-host/index.ts';
import { connectMcp } from '../adapters/mcp-sdk/index.ts';
import { openSecrets } from '../adapters/secret/index.ts';
import { attach } from '../adapters/attach-fs/index.ts';
import { isCode } from '../core/registry/index.ts';
import { markdown, emojify } from './md.ts';
const tokens = (text: any) => tiktokenMeter.tokens(text);

// A full-screen window onto the machine (the agent-kernel style: ink +
// a store bridge). Three panes make the whole machine visible at once:
//
//   left          the conversation with the FOCUSED agent (its tokens
//                 stream here; focus moves mark the seams)
//   right top     the machine trace — every event of every agent,
//                 [id]-tagged, so background lives are watchable
//                 without tearing the foreground stream
//   right bottom  the agent table, live: focus, name, id, episode,
//                 M size, state — plus the machine totals
//
// The machine stays UI-agnostic: this file only listens to the event
// stream and the sink, and speaks back through the port and focus() —
// a window, nothing more: glass over the same event stream.

// CONTEXT_WINDOW is primary — the model's wall, stood in; the compaction
// threshold derives down from it by the ONE rule (machine/policy.ts is
// the formula's one home, so no hand-kept copy can drift).
const CONTEXT_WINDOW = Number(process.env.CONTEXT_WINDOW ?? CONTEXT_WINDOW_DEFAULT);
const COMPACT_THRESHOLD = Number(process.env.COMPACT_THRESHOLD ?? compactThreshold(CONTEXT_WINDOW, BURST_BUDGET));
const PREEMPT = process.env.PREEMPT === '1';

const dim = (t: any) => `\x1b[2m${t}\x1b[0m`;
const cyan = (t: any) => `\x1b[36m${t}\x1b[0m`;
const yellow = (t: any) => `\x1b[33m${t}\x1b[0m`;
const magenta = (t: any) => `\x1b[35m${t}\x1b[0m`;
const red = (t: any) => `\x1b[31m${t}\x1b[0m`;
const bold = (t: any) => `\x1b[1m${t}\x1b[0m`;

// Speaker headers — each utterance opens with its own marked line, the
// body flows below it, and a blank line separates utterances (the store
// inserts it).
const youHeader = () => `${cyan('❯')} ${bold(cyan('you'))}`;
const agentHeader = (name: any) => `${yellow('◆')} ${bold(name)}`;
// A tool_use/tool_result pair as chat lines — the ONE render, model or
// world: the ask (name + input) and the result content. A door the model
// crossed and a percept the world landed (percept — a resident, a post, the
// board, the clock) draw the identical two-line shape; no per-door
// parsing, no percept branch. The same shape paintMessages draws off M,
// so the live line and the replayed one match.
const toolLines = (name: any, input: any, content: any, trust?: any) => {
    const args = input && Object.keys(input).length > 0 ? JSON.stringify(input) : '';
    // an external percept (a resident relayed raw outside bytes) wears a
    // caution marker — the injection surface, drawn as such
    const mark = trust === 'external' ? red(' ⚠ external') : '';
    const head = dim(`» ${name}(${args.length > 120 ? args.slice(0, 120) + '…' : args})`) + mark;
    const text = String(content);
    const shown = text.length > 1500 ? `${text.slice(0, 1500)}\n… ${text.length - 1500} more chars — load/call to re-read` : text;
    return [head, ...shown.split('\n').map((line: any) => dim(`→ ${line}`))].join('\n');
};

// ---------------------------------------------------------------- store
// Bridge between the machine and the ink app: the wiring pushes
// pre-formatted ANSI lines here; React subscribes and re-reads. User
// input flows back via submit(). No ink types leak toward the machine.
class UiStore {
    chatLines: any[] = [];
    traceLines: any[] = [];
    agentLines: any[] = [];
    totalsLine = '';
    statusText = 'boot';
    #listeners = new Set<() => void>();
    #submit: (line: any) => void = () => {};
    #streaming = false; // the open tail entry of chatLines, fed by the sink
    #pendingHeader: any = null; // the speaker line, held back until a first token proves there is a body
    #tokens = ''; // streamed tokens waiting for the next frame flush
    #flushTimer: any = null;
    working: any = null; // loader label while a turn runs; null = the user's turn

    subscribe(listener: any) {
        this.#listeners.add(listener);
        return () => this.#listeners.delete(listener);
    }
    #emit() {
        for (const l of this.#listeners) l();
    }
    // The breathing room between utterances: every new entry opens after
    // a blank line, so speakers never visually fuse.
    #gap() {
        if (this.chatLines.length && this.chatLines[this.chatLines.length - 1] !== '') this.chatLines.push('');
    }
    chat(line: any) {
        this.close();
        this.#gap();
        this.chatLines.push(line);
        this.#emit();
    }
    // A burst begins: remember who will speak, show nothing yet — the
    // loader owns the tail of the pane until a token actually arrives
    // (a burst of pure tool calls never materializes a header at all).
    pending(header: any) {
        this.close();
        this.#pendingHeader = header;
        this.#emit();
    }
    // Tokens coalesce: the wire delivers dozens per second, the eye
    // needs ~25 frames — flushing on a short timer turns a re-render
    // per token into a re-render per frame (a repaint per token is a
    // full-screen ink redraw racing the stream: visible stutter).
    stream(token: any) {
        this.#tokens += token;
        this.#flushTimer ??= setTimeout(() => this.#flush(), 40);
    }
    #flush() {
        this.#flushTimer = null;
        const chunk = this.#tokens;
        this.#tokens = '';
        if (chunk === '') return;
        if (!this.#streaming) {
            this.#gap();
            if (this.#pendingHeader !== null) {
                this.chatLines.push(this.#pendingHeader);
                this.#pendingHeader = null;
            }
            this.chatLines.push('');
            this.#streaming = true;
        }
        this.chatLines[this.chatLines.length - 1] += chunk;
        this.#emit();
    }
    close() {
        if (this.#flushTimer !== null) {
            clearTimeout(this.#flushTimer);
            this.#flush(); // the boundary must not eat the buffered tail of the burst
        }
        this.#streaming = false;
        this.#pendingHeader = null;
    }
    work(label: any) {
        this.working = label;
        this.#emit();
    }
    rest() {
        this.working = null;
        this.#emit();
    }
    trace(line: any) {
        this.traceLines.push(line);
        this.#emit();
    }
    agents(lines: any, totals: any) {
        this.agentLines = lines;
        this.totalsLine = totals;
        this.#emit();
    }
    status(text: any) {
        this.statusText = text;
        this.#emit();
    }
    onSubmit(handler: any) {
        this.#submit = handler;
    }
    submit(line: any) {
        this.#submit(line);
    }
}

// ------------------------------------------------------------------ app
function useDimensions() {
    const { stdout } = useStdout();
    const [d, setD] = useState({ cols: stdout.columns || 100, rows: stdout.rows || 30 });
    useEffect(() => {
        const onResize = () => setD({ cols: stdout.columns || 100, rows: stdout.rows || 30 });
        stdout.on('resize', onResize);
        return () => stdout.off('resize', onResize);
    }, [stdout]);
    return d;
}

function useStore(store: any) {
    const [, force] = useReducer((x: any) => x + 1, 0);
    useEffect(() => store.subscribe(force), [store]);
}

// Formatting is deterministic over (entry, width, mode), and during a
// stream only the LAST entry ever changes — everything above it would
// be re-wrapped identically on every frame. The cache turns that
// per-frame cost into a lookup; insertion order doubles as LRU age.
const wrapCache = new Map();
function layout(entry: any, paneW: any, md: any) {
    const key = `${md ? 'm' : 'p'}${paneW}\x00${entry}`;
    const hit = wrapCache.get(key);
    if (hit) return hit;
    const normal = emojify(String(entry));
    const text = md ? markdown(normal, paneW) : normal;
    const rows = [];
    for (const para of text.split('\n')) {
        const wrapped = para.length ? wrapAnsi(para, paneW, { hard: true, trim: false }) : '';
        for (const r of wrapped.split('\n')) rows.push(r);
    }
    wrapCache.set(key, rows);
    if (wrapCache.size > 2000) for (const old of [...wrapCache.keys()].slice(0, 1000)) wrapCache.delete(old);
    return rows;
}

// A bordered, fixed-height pane. Entries are pre-wrapped (ANSI- and
// width-aware) into single visual rows; the pane shows exactly contentH
// rows, bottom-pinned, with row-exact scrollback via offset.
function Pane({ title, color, width, boxH, lines, focused, offset, md = false, tail = null }: any) {
    const contentH = Math.max(1, boxH - 3);
    const paneW = Math.max(10, width - 4);
    const rows = [];
    for (const entry of lines.slice(-(contentH + offset + 50))) rows.push(...layout(entry, paneW, md));
    if (tail !== null) {
        // one blank, always — a tail that gains and loses its spacer
        // with every wrapped line reads as jumping
        while (rows.length && rows[rows.length - 1] === '') rows.pop();
        rows.push('', tail);
    }
    const total = rows.length;
    const off = Math.min(offset, Math.max(0, total - contentH));
    const end = total - off;
    const visible = rows.slice(Math.max(0, end - contentH), end);
    return h(
        Box,
        { flexDirection: 'column', width, height: boxH, borderStyle: 'round', borderColor: focused ? color : 'gray', paddingX: 1 },
        h(
            Box,
            { width: '100%' },
            h(Text, { bold: true, color }, title, off > 0 ? h(Text, { dimColor: true }, `  ▲ ${off}`) : focused ? h(Text, { dimColor: true }, '  ●') : ''),
        ),
        h(
            Box,
            { flexDirection: 'column', width: '100%', height: contentH, overflow: 'hidden', justifyContent: 'flex-end' },
            ...visible.map((r, i) => h(Text, { key: i, wrap: 'truncate-end' }, r.length ? r : ' ')),
        ),
    );
}

const SPIN = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

function App({ store, onLine, onClose, onQuit, onInterrupt }: any) {
    useStore(store);
    useApp();
    const { cols, rows } = useDimensions();
    const [input, setInput] = useState('');
    const [focus, setFocus] = useState('input');
    const [leftOff, setLeftOff] = useState(0);
    const [rightOff, setRightOff] = useState(0);
    const [tick, setTick] = useState(0);

    // The loader's heartbeat — alive only while a turn runs.
    useEffect(() => {
        if (!store.working) return;
        const timer = setInterval(() => setTick((t: any) => t + 1), 120);
        return () => clearInterval(timer);
    }, [store.working]);

    const inputH = 3;
    const leftW = Math.floor(cols / 2);
    const rightW = cols - leftW;
    const panesH = Math.max(8, rows - inputH - 1);
    // The state pane grows with its content — up to everything the
    // terminal can give while the trace keeps at least 8 rows. The two
    // heights sum to panesH EXACTLY: a spare row here overflows the
    // terminal and scrolls the top of the screen away.
    const agentsH = Math.max(3, Math.min(4 + store.agentLines.length, panesH - 8));
    const traceH = panesH - agentsH;

    useInput((ch, key) => {
        if (key.ctrl && ch === 'c') return onQuit(); // graceful: flush first, force on the second press
        if (key.ctrl && ch === 'd') return onClose(); // the world closes; the machine winds down in view
        if (key.escape) return onInterrupt(); // cut the in-flight burst — the machine's own preemption line
        if (key.tab) return setFocus((f: any) => (f === 'input' ? 'left' : f === 'left' ? 'right' : 'input'));
        if (focus !== 'input') {
            const setOff = focus === 'left' ? setLeftOff : setRightOff;
            if (key.upArrow) return setOff((o: any) => o + 1);
            if (key.downArrow) return setOff((o: any) => Math.max(0, o - 1));
            if (key.pageUp) return setOff((o: any) => o + 10);
            if (key.pageDown) return setOff((o: any) => Math.max(0, o - 10));
            if (ch === 'G') return setOff(0);
            return;
        }
        if (key.return) {
            const v = input;
            setInput('');
            if (v.trim()) onLine(v);
            return;
        }
        if (key.backspace || key.delete) return setInput((s: any) => s.slice(0, -1));
        if (ch && !key.ctrl && !key.meta) setInput((s: any) => s + ch);
    });

    return h(
        Box,
        { flexDirection: 'column', width: cols },
        h(
            Box,
            { flexDirection: 'row', height: panesH, overflow: 'hidden' },
            h(Pane, {
                title: 'conversation · focused agent',
                color: 'cyan',
                width: leftW,
                boxH: panesH,
                lines: store.chatLines,
                focused: focus === 'left',
                offset: leftOff,
                md: true,
                tail: store.working ? cyan(SPIN[tick % SPIN.length]) + dim(` ${store.working} working… (esc to interrupt)`) : null,
            }),
            h(
                Box,
                { flexDirection: 'column', width: rightW, height: panesH, overflow: 'hidden' },
                h(Pane, { title: `machine · ${process.env.MODEL ?? 'minimax/minimax-m3'}`, color: 'blue', width: rightW, boxH: traceH, lines: store.traceLines, focused: focus === 'right', offset: rightOff }),
                h(
                    Box,
                    { flexDirection: 'column', width: rightW, height: agentsH, overflow: 'hidden', borderStyle: 'round', borderColor: 'yellow', paddingX: 1 },
                    h(Text, { bold: true, color: 'yellow' }, 'agents · registry · memory'),
                    ...store.agentLines
                        .slice(0, Math.max(1, agentsH - 4))
                        .map((l: any, i: any) => h(Text, { key: i, wrap: 'truncate-end' }, l.length ? emojify(l) : ' ')),
                    h(Text, { wrap: 'truncate-end', dimColor: true }, store.totalsLine),
                ),
            ),
        ),
        h(
            Box,
            { width: cols, height: inputH, borderStyle: 'round', borderColor: focus === 'input' ? 'magenta' : 'gray', paddingX: 1 },
            h(Text, { color: 'magenta', bold: true }, '❯ '),
            h(Text, null, input),
            focus === 'input' ? h(Text, { inverse: true }, ' ') : null,
            h(Box, { flexGrow: 1 }),
            h(Text, { dimColor: true }, `${store.statusText} · /fg N · esc:stop · tab:focus ↑↓:scroll C-d:close C-c:quit`),
        ),
    );
}

// --------------------------------------------------------------- wiring
const store = new UiStore();
const status = new Map(); // id -> one-word state for the agents pane
let instr = 0;
let started = false;

// STORE=path wires the archive: the journal replays at boot, commits
// and binds land on it for the next run.
const archive = process.env.STORE ? new FsStore(process.env.STORE) : undefined;

const machine = new Machine({
    model,
    clock: systemClock,
    embedder: await openEmbedder(),
    meter: tiktokenMeter,
    init: process.env.INIT,
    boot: process.env.BOOT ? readVolume(process.env.BOOT) : undefined, // BOOT=<dir>: a mounted boot volume replaces the shipped boot/
    sink: token => store.stream(token), // TX: the focused agent's tokens
    store: archive,
    // The computer mounts by default — a machine that cannot execute
    // confuses more than it protects; COMPUTER=off detaches it
    // (docs/COMPUTER.md §7 names the risk honestly)
    computer: process.env.COMPUTER === 'off' ? undefined : new HostComputer({ secrets: openSecrets() }),
    // The MCP client (adapters/mcp-sdk) — the connect door rides it to a
    // resident. ALWAYS mounted: a REMOTE resident needs only the network, so
    // COMPUTER=off must not sever it; only a STDIO resident needs the
    // computer, gated in the door (and #attach), not here.
    mcp: connectMcp,
    policy: {
        COMPACT_THRESHOLD,
        CONTEXT_WINDOW,
        PREEMPT,
        ...(process.env.DAEMONS ? { DAEMONS: Number(process.env.DAEMONS) } : {}),
        ...(process.env.DAEMON_MAIL ? { DAEMON_MAIL: Number(process.env.DAEMON_MAIL) } : {}),
    },
    on: (event, d) => {
        const who = (id: any) => {
            const agent = machine.agents.get(id);
            return agent ? `${agent.system} ${id}` : `agent ${id}`;
        };
        const table = () => {
            const lines = [];
            for (const [id, agent] of machine.agents) {
                const mark = id === machine.fg ? cyan('◉') : ' ';
                lines.push(`${mark} ${bold(agent.system)} ${id} ${dim(`· ep ${agent.episode} · M ${agent.m.size} · ${status.get(id) ?? 'idle'}`)}`);
            }
            if (lines.length === 0) lines.push(dim('no agents yet — the first message boots the machine'));
            // registry — the latest 10 names, newest bind first, each
            // pointer dereferenced so the pane shows what a name IS
            // (code/text, its weight) and not just that it exists
            const names = machine.registry.names.slice(-10).reverse();
            if (names.length) {
                lines.push('');
                lines.push(bold(yellow('registry')) + dim(` · ${machine.registry.names.length} name(s), ${machine.registry.count} binding(s)`));
                for (const name of names) {
                    const binding = machine.registry.lookup(name);
                    let detail;
                    if (binding.blob) detail = `media ${binding.media_type} · ${binding.blob.slice(0, 16)}…`;
                    else if (binding.seq === null) detail = 'boot text';
                    else {
                        const body = machine.read(name); // the machine's own resolver (edit chains and all)
                        detail =
                            body === null
                                ? `seq ${binding.seq} · dangling`
                                : `${isCode(body) ? 'code' : 'text'} · ${tokens(body)} tok · seq ${binding.seq}`;
                    }
                    lines.push(`  ${magenta(name)}${dim(`@v${binding.version} · ${detail}`)}`);
                }
            }
            // memory — the last 5 committed episodes with their first line:
            // memory's `ls`, live in the window
            const episodes = machine.memory.list().slice(-5).reverse();
            if (episodes.length) {
                lines.push('');
                lines.push(bold(yellow('memory')) + dim(` · ${machine.memory.count} episode(s)`));
                for (const e of episodes) {
                    lines.push(`  ${yellow(String(e.n).padStart(3))} ${dim(`· agent ${e.by} · ${e.messages} msg · ${e.first}`)}`);
                }
            }
            store.agents(lines, `memory ${machine.memory.count} · registry ${machine.registry.count} · instr ${instr}`);
        };
        const tag = `[${d.agent ?? '·'}]`;
        switch (event) {
            case 'instr':
                instr += 1;
                status.set(d.agent, 'bursting');
                if (d.agent === machine.fg) {
                    store.pending(agentHeader(who(d.agent)));
                    store.work(who(d.agent));
                    store.status(`streaming ${who(d.agent)} · esc to interrupt`);
                }
                break;
            case 'boundary':
                status.set(d.agent, 'idle');
                if (d.agent === machine.fg) store.close();
                store.trace(dim(`${tag} boundary stop=${d.stop} · M ${d.size}`));
                break;
            case 'retry':
                store.trace(red(`${tag} wire fault — retry ${d.attempt + 1}, wait ${d.wait}ms`));
                break;
            case 'cut':
                store.trace(red(`${tag} budget cap — burst cut`));
                break;
            case 'preempted':
                store.trace(red(`${tag} preempted between micro-ticks`));
                break;
            case 'recall':
                store.trace(
                    magenta(
                        d.episode != null
                            ? `${tag} recall(episode: ${d.episode}) → exact read · ${d.tokens} tok`
                            : `${tag} recall(${JSON.stringify(d.query ?? '<cut>')}) → ${d.hit ? `episode ${d.hit.n} @ ${d.hit.score.toFixed(2)}` : d.query === null ? 'cut' : 'memory empty'} · ${d.tokens} tok`,
                    ),
                );
                break;
            case 'embed-down':
                store.trace(red(`${tag} embedder unreachable — ${d.op === 'commit' ? 'episode commits unaddressed' : 'search refused'}`));
                break;
            case 'bind':
                store.trace(magenta(`${tag} bind ${d.binding.name}@v${d.binding.version}${d.code ? ' (code)' : ''} → ${d.binding.blob ?? 'seq ' + d.binding.seq} · ${d.tokens} tok`));
                break;
            case 'bind-cut':
                store.trace(magenta(`${tag} bind ${d.name ?? '<cut>'} → cut by the budget cap`));
                break;
            case 'bind-refused':
                store.trace(magenta(`${tag} bind "${d.name}" → refused`));
                break;
            case 'unbind':
                store.trace(magenta(`${tag} unbind ${d.name} → retired (v1..v${d.version} still load by pin)`));
                break;
            case 'unbind-refused':
                store.trace(magenta(`${tag} unbind "${d.name}" → refused`));
                break;
            case 'unbound':
                store.trace(magenta(`${tag} "${d.name}" → no such binding`));
                break;
            case 'dangling':
                store.trace(magenta(`${tag} load ${d.binding.name}@v${d.binding.version} → dangling pointer`));
                break;
            case 'load':
                store.trace(magenta(`${tag} load ${d.binding.name}@v${d.binding.version} → ${d.tokens} tok into M`));
                break;
            case 'exec':
                store.trace(
                    magenta(
                        `${tag} exec ${d.label} → ${d.killed ? `killed (${d.killed})` : `exit ${d.exit}`} · ${d.ms} ms · ${d.tokens} tok`,
                    ),
                );
                break;
            case 'exec-refused':
                store.trace(magenta(`${tag} exec ${d.label} → refused`));
                break;
            case 'connect-refused':
                store.trace(magenta(`${tag} connect ${d.label} → refused`));
                break;
            case 'connect':
                store.trace(yellow(`${tag} resident ${d.name}@v${d.version} up — connected, mail to agent ${d.agent}`));
                break;
            case 'resident-mail':
                store.trace(dim(`[·] resident ${d.name} → mail to agent ${d.to}`));
                break;
            case 'resident-exit':
                store.trace(yellow(`[·] resident ${d.name} ${d.killed ?? `exited (exit ${d.exit})`}${d.by != null ? ` (stopped by agent ${d.by})` : ''}`));
                break;
            case 'resident-down':
                store.trace(red(`[·] resident ${d.name} did not rise at restore — its tool no longer resolves`));
                break;
            case 'spawn':
                store.trace(yellow(`${tag} born under "${d.system}" (episode ${d.episode}, by agent ${d.by})`));
                break;
            case 'exit':
                status.delete(d.agent);
                store.trace(yellow(`${tag} exited (${d.by === d.agent ? 'its own act' : d.by === 0 ? 'the world' : `by agent ${d.by}`}) — its past stays recallable`));
                break;
            case 'focus':
                store.close();
                store.chat(cyan(`◉ focus → ${who(d.agent)}`));
                store.trace(cyan(`${tag} focus`));
                // the loader follows the focus: spinning only if the NEW
                // foreground agent is actually mid-burst
                if (status.get(d.agent) === 'bursting') store.work(who(d.agent));
                else store.rest();
                break;
            case 'park':
                status.set(d.agent, 'parked');
                store.trace(dim(`${tag} parked`));
                if (d.agent === machine.fg) {
                    store.rest();
                    store.status('your turn');
                }
                break;
            case 'op':
                // ONE fact per tool_use/tool_result pair — a door the model
                // crossed OR a percept the world landed (percept) — drawn as the
                // SAME two lines into the conversation, the same shape
                // paintMessages replays off M. No percept branch: model or
                // world, one render. The operator's own line is the only
                // non-pair and never reaches here (it rode bare).
                if (d.agent === machine.fg) store.chat(toolLines(d.name, d.input, d.content, d.trust));
                store.trace(dim(`${tag} op ${d.name}`));
                break;
            case 'compact':
                store.trace(yellow(`${tag} compact: episode ${d.episode} departs at ${d.size} tok (cut ${d.cut}/${d.of}) — projecting in the background (compact@v${d.version})`));
                break;
            case 'seed':
                break; // background token stream — the swap traces the outcome
            case 'stall':
                status.set(d.agent, 'stalled'); // direct reclaim: blocked on the seed, not idle — the pane must not claim sleep
                store.trace(red(`${tag} M hit the window at ${d.size} tok before the seed ripened — waiting (direct reclaim)`));
                break;
            case 'addressing':
                store.trace(yellow(`${tag} addressing ${d.messages} message(s) with the embedder`));
                break;
            case 'begin':
                store.trace(yellow(`${tag} committed · memory ${d.episodes} · episode ${d.episode} continues under the notes (${d.size} tok)`));
                break;
            case 'restore':
                if (archive) store.trace(cyan(`[·] archive replayed: ${d.episodes} episode(s), ${d.bindings} binding(s), ${d.agents} agent(s) woken`));
                if (d.agents > 0) {
                    paint(machine.fg); // after ALL wakes: the focus is final
                    store.status('resumed — continue the conversation');
                }
                break;
            case 'wake':
                store.trace(cyan(`${tag} wakes under "${d.system}" — episode ${d.episode} continues (${d.size} tok)`));
                break;
            case 'flush':
                store.trace(dim(`${tag} parks to the archive (episode ${d.episode}, ${d.size} tok)`));
                break;
            case 'store-down':
                store.trace(red(`${tag} archive append faulted (${d.kind}) — the record's durability is lost, the run continues`));
                break;
            case 'closed':
                store.trace(dim('[·] the world has closed'));
                break;
        }
        table();
    },
});

store.onSubmit(() => {}); // input is wired through App's onLine below


// Paint an agent's conversation into the chat pane — a CHAT view, not
// a context view. The two differ exactly where the compaction worked: the
// context opens with the seed (the model's working notes — internal
// context, not dialogue), while the dialogue itself was committed to
// memory. So the window hides the seed behind a dim marker and paints
// the recent committed episodes from memory ABOVE the live context —
// the conversation reads on, seamless across the compaction. A leading
// assistant message IS the seed by construction: a life can only start
// with the world's line, so no real dialogue ever opens assistant-first.
function paintMessages(messages: any, agent: any) {
    messages.forEach(({ role, content }: any, index: any) => {
        if (index === 0 && role === 'assistant') {
            store.chat(dim(`· compaction notes — the departed episode's summary, context for the agent ·`));
            return;
        }
        // A percept (the world reaching in, on the percept door) is a
        // tool_use/tool_result pair like any the model crossed — no special
        // case: its tool_use half draws » percept(input) and its result half
        // draws → content through the generic path below, the SAME two
        // lines a call draws. One render, model or world.
        const header = role === 'user' ? youHeader() : agentHeader(`${agent.system} ${agent.id}`);
        const body = [];
        if (typeof content === 'string') {
            if (content) body.push(content);
        } else {
            for (const block of content) {
                if (block.type === 'text' && block.text) body.push(block.text);
                else if (block.type === 'tool_use') {
                    const args = block.input ? JSON.stringify(block.input) : '';
                    // a replayed percept marks external exactly as the live
                    // 'op' path does — trust derived off `via` by the one trustOf
                    const mark = block.name === PERCEPT && trustOf(block.input?.via) === 'external' ? red(' ⚠ external') : '';
                    body.push(dim(`» ${block.name}(${args.length > 120 ? args.slice(0, 120) + '…' : args})`) + mark);
                } else if (block.type === 'tool_result') {
                    // The delivery, near-verbatim: dim per line (the pane
                    // splits entries on newlines, so one wrapping escape
                    // would not survive past the first row).
                    const text = String(block.content);
                    const shown = text.length > 1500 ? `${text.slice(0, 1500)}\n… ${text.length - 1500} more chars — load/call to re-read` : text;
                    const [first, ...rest] = shown.split('\n');
                    body.push(dim(`→ ${first}`), ...rest.map(dim));
                } else if (block.ref) body.push(dim(`[${block.type}] ${block.ref.slice(0, 19)}…`));
            }
        }
        // Machine plumbing (tool deliveries ride user-role messages) is
        // not the human speaking: no speaker header over it. A message
        // that carried only invisible blocks paints nothing at all.
        const plumbing = Array.isArray(content) && content.every(block => block.type === 'tool_result');
        if (body.length) store.chat(plumbing ? body.join('\n') : `${header}\n${body.join('\n')}`);
    });
}

function paint(id: any) {
    const agent = machine.agents.get(id);
    if (!agent) return;
    const past = machine.memory
        .list()
        .filter(e => e.by === id)
        .slice(-2);
    for (const e of past) {
        store.chat(dim(`── episode ${e.n} · committed to memory ──`));
        paintMessages(machine.memory.read(e.n) ?? [], agent);
    }
    store.chat(dim(`── resumed: ${agent.system} ${id} · episode ${agent.episode} · ${agent.m.size} tok ──`));
    paintMessages(agent.m.read(), agent);
}

let run: any = null; // the run promise — held so a quit can wait for the flush

// One door for both shapes of input: a line boots the machine or rides
// the port; a block array (the upload door) does exactly the same —
// the machine's run() and mail path both speak blocks.
function deliver(input: any) {
    store.work('machine'); // the loader runs from the submit, not from the first burst
    if (!started) {
        started = true;
        run = machine.run(input);
        run.then((stats: any) => {
            store.rest();
            store.trace(dim(`machine off: ${stats.lives} episode(s) by ${stats.agents} agent(s), memory ${stats.inMemory}, registry ${stats.bindings}`));
            store.status('machine off — C-c to quit');
        }).catch((err: any) => {
            store.rest();
            store.trace(red(`MACHINE FAULT: ${err?.message ?? err}`));
            store.status('fault — C-c to quit');
        });
        return;
    }
    machine.port.put(input);
}

function onLine(raw: any) {
    const line = raw.trim();
    if (line === '/quit' || line === '/q') return close();
    const fg = line.match(/^\/fg\s+(\d+)$/);
    if (fg) {
        if (!machine.focus(Number(fg[1]))) store.trace(dim(`no agent ${fg[1]}`));
        return;
    }
    const kill = line.match(/^\/kill\s+(\d+)$/);
    if (kill) {
        // the window's close button: the world may end even what it
        // watches (focus falls back); the last live agent refuses
        const id = Number(kill[1]);
        if (!machine.agents.has(id)) store.trace(dim(`no agent ${id}`));
        else if (!machine.kill(id, 0)) store.trace(dim(`agent ${id} is the last one — close the machine instead (/quit)`));
        return;
    }
    if (line.startsWith('/file')) {
        const rest = line.slice(5).trim();
        if (!rest) return store.trace(dim('usage: /file <path> [caption]'));
        const [path, ...caption] = rest.split(/\s+/);
        void attach(path, caption.join(' '))
            .then(item => {
                store.chat(youHeader() + '\n' + dim(`[file] ${path}${caption.length ? ' — ' + caption.join(' ') : ''}`));
                deliver(item);
            })
            .catch(err => store.trace(red(String(err?.message ?? err))));
        return;
    }
    if (line.startsWith('/')) return store.trace(dim('window commands: /fg N · /kill N · /file <path> [caption] · /quit'));
    store.chat(youHeader() + '\n' + raw);
    deliver(raw);
}

// The graceful quit — the ONLY way out that respects the machine's
// shutdown protocol: close the world, wait for run() to finish (it
// flushes every context to memory and the archive, and awaits the
// journal), then leave. A second ask forces the exit — that is a
// deliberate crash, and the crash window is the price it names: a
// process.exit mid-run skips the flush and evaporates an agent's
// context one await from being saved.
let closing = false;
async function close() {
    if (closing || run === null) return quit(0); // second ask, or nothing ever ran
    closing = true;
    store.status('closing — flushing registers to the archive (C-c again to force)');
    machine.port.close();
    try {
        await run;
    } catch {}
    quit(0);
}

// Alternate screen buffer: own the whole screen, restore exactly on exit.
const ALT_ENTER = '\x1b[?1049h\x1b[2J\x1b[H';
const ALT_LEAVE = '\x1b[?1049l';
let altActive = false;
const enterAlt = () => {
    if (!altActive) {
        writeSync(1, ALT_ENTER);
        altActive = true;
    }
};
const leaveAlt = () => {
    if (altActive) {
        writeSync(1, ALT_LEAVE);
        altActive = false;
    }
};
const quit = (code: any) => {
    leaveAlt();
    process.exit(code);
};
process.on('exit', leaveAlt);
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => void close());
process.on('uncaughtException', err => {
    leaveAlt();
    console.error(err);
    process.exit(1);
});

// Seed the store BEFORE render: the app's first frame reads it directly,
// and the subscription only carries later emits. The agents pane seeds
// HONESTLY — no agent exists before the first message (birth waits for
// run, after the archive is read) — and restore() runs after the seed,
// so its events repaint the panes with the replayed reality instead of
// being clobbered by a placeholder.
store.chat(dim(`ratchet machine · type below to boot the machine · /fg N moves focus`));
store.trace(dim(`model ${process.env.MODEL ?? 'minimax/minimax-m3'} · compact ${COMPACT_THRESHOLD} · window ${CONTEXT_WINDOW} · preempt ${PREEMPT ? 'on' : 'off'}`));
store.agents([dim('no agents yet — the first message boots the machine')], `memory ${machine.memory.count} · registry ${machine.registry.count} · instr 0`);
store.status('boot — type the first message');

await machine.restore(); // replay the archive: memory, registry, and the parked agent table wake here

enterAlt();
// exitOnCtrlC off: C-c belongs to the graceful close (flush, then leave).
const ink = render(
    h(App, {
        store,
        onLine,
        onClose: () => machine.port.close(),
        onQuit: () => void close(),
        onInterrupt: () => {
            if (!machine.interrupt()) store.trace(dim('[·] esc — nothing in flight to interrupt'));
        },
    }),
    {
        exitOnCtrlC: false,
    },
);
ink.waitUntilExit().then(() => void close());
