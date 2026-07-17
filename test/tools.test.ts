import test from 'node:test';
import assert from 'node:assert/strict';
import { FsStore } from '../adapters/store-fs/index.ts';

// The T register's declared half (machine/tools.ts): TOOLNESS
// IS CONTENT and THE KIT IS THE ONE PATH — a record whose head declares
// an inputSchema EXISTS as a tool; only a prompt-head kit line makes it
// WORN (the boot agent dresses itself by re-recording init), and GHOSTS
// keep a window wire-valid when a name leaves while its old calls
// remain. The stub model's
// tool-name grammar spells hyphenated declared names and server__tool
// alike, so
// every test here also exercises that regex.
process.env.MODEL = 'stub';
process.env.EMBED_URL = 'stub';

const { Machine, BOOT } = await import('../machine/index.ts');
const { drive, of, scratch } = await import('./harness.ts');
const { HostComputer } = await import('../adapters/computer-host/index.ts');
const { model } = await import('../adapters/model/index.ts');
const { openEmbedder } = await import('../adapters/embed-http/index.ts');
const { connectMcp } = await import('../adapters/mcp-sdk/index.ts');
const embedder = await openEmbedder();

// A declared #! tool: ONE record shape — the frontmatter head declares
// it (description, inputSchema in real YAML — nested keys, block
// sequences), the body below the head is the program (the head is never
// executed — afterHead splits it off at every exec point), and the
// call's input arrives as ONE JSON object on stdin; declared {{key}}
// placeholders would render into the body first (the render suite
// below, where the schema rides as inline JSON — YAML's own flow form —
// so both spellings stay proven).
const TOOL_BODY = [
    '---',
    'name: shout-name',
    'description: shouts a greeting at the named person',
    'inputSchema:',
    '  type: object',
    '  required: [name]',
    '  properties:',
    '    name:',
    '      type: string',
    '---',
    '#!/bin/sh',
    'echo "greeted: $(cat)"',
].join('\n');

// The same program with NO head — a plain recorded #! body: it rides
// the PATH and answers call(name), but declares nothing on the wire.
const RAW_BODY = ['#!/bin/sh', 'echo "greeted: $(cat)"'].join('\n');

// A declared TEXT routine: the SAME head; a call returns the body below
// the head with the declared {{key}} placeholders rendered from the input.
const TEXT_BODY = [
    '---',
    'name: greeting-style',
    'description: How to greet warmly, by name.',
    'inputSchema:',
    '  type: object',
    '  properties:',
    '    tone: { type: string }',
    '---',
    'Greet warmly ({{tone}}), and always by name.',
].join('\n');

const say = (name: string, input: any) => `stub:${name} ${JSON.stringify(input)}`;
const record = (name: string, body: string) => say('record', { name, body });
// The boot agent dresses ITSELF (the kit is the one path) —
// re-recording its own prompt with a kit head; worn from the next burst.
const dress = (...kit: string[]) => record('init', ['---', 'tools:', ...kit.map(entry => `  - ${entry}`), '---', 'You are the boot agent.'].join('\n'));
// The window as PLAIN text — tool_results and speech verbatim (quotes
// unescaped, unlike a JSON.stringify of the window), tool_use blocks as
// "name {input}" lines so a call's fact is greppable too.
const contextOf = (machine: any, id: number = machine.fg) =>
    machine.agents
        .get(id)
        .m.read()
        .map((message: any) =>
            typeof message.content === 'string'
                ? message.content
                : message.content
                      .map((block: any) =>
                          block.type === 'text'
                              ? block.text
                              : block.type === 'tool_result'
                                ? String(block.content)
                                : block.type === 'tool_use'
                                  ? `${block.name} ${JSON.stringify(block.input)}`
                                  : '',
                      )
                      .join('\n'),
        )
        .join('\n');

test('the tool dialect ships as a boot skill: "tool-skill" stands bound from cold boot, read back verbatim', async () => {
    const { machine } = await drive(Machine, { input: 'hello', lines: [] });
    assert.equal(machine.read('tool-skill'), BOOT.get('tool-skill')); // the boot volume's file IS the record
    assert.equal(machine.registry.lookup('tool-skill').version, 1);
});

test('TWO ACTS make a tool yours: record makes it EXIST (dressing nobody), a kit line makes it WORN — then the wire calls it, input as JSON on stdin', async () => {
    const { machine, events } = await drive(Machine, {
        computer: new HostComputer(),
        input: record('shout-name', TOOL_BODY),
        lines: [
            // act one alone dresses nobody: the call fires (a real model
            // can speak any name) and the machine refuses, NAMING the
            // missing act — the kit line
            say('shout-name', { name: 'naked' }),
            // act two — the boot agent dresses itself
            dress('shout-name'),
            say('shout-name', { name: 'ada' }),
            'done',
        ],
    });
    const context = contextOf(machine);
    // the record answer said exactly the two acts
    assert.match(context, /a TOOL: it exists, and stands on a wire once a prompt's kit lists it/);
    assert.match(context, /"shout-name" exists but is NOT on your wire/, 'before the kit line, the refusal names the missing act');
    assert.doesNotMatch(context, /greeted: \{"name":"naked"\}/, 'the unworn call never ran');
    // worn — the call ran, its input one JSON object on stdin
    assert.match(context, /greeted: \{"name":"ada"\}/);
    assert.ok(of(events, 'exec').length >= 1, 'the worn call rode the exec lane');
});

test('a DECLARED recorded tool refuses the raw lane — the wire is its one calling path', async () => {
    const { machine } = await drive(Machine, {
        computer: new HostComputer(),
        input: record('shout-name', TOOL_BODY),
        lines: [
            dress('shout-name'),
            // the old habit: exec(name) on a name that stands on the wire
            say('exec', { name: 'shout-name', stdin: '{"name":"ada"}' }),
            // the wire path still works, and is the only one that does
            say('shout-name', { name: 'eve' }),
            'done',
        ],
    });
    const context = contextOf(machine);
    assert.match(context, /exec refused: "shout-name" STANDS on your wire — call shout-name\(…\) directly/);
    assert.doesNotMatch(context, /greeted: \{"name":"ada"\}/, 'the raw lane never executed the declared tool');
    assert.match(context, /greeted: \{"name":"eve"\}/, 'the wire lane did');
});

test('a HEADLESS #! record declares nothing: call(name) runs it raw, and an unknown parameter is SAID beside the result', async () => {
    const { machine } = await drive(Machine, {
        computer: new HostComputer(),
        input: record('shout-raw', RAW_BODY),
        // a spelling exec does not take — the machine must name the
        // unknown key and the honest way in, not run in silence
        lines: [say('exec', { name: 'shout-raw', input: { name: 'ada' } }), 'done'],
    });
    const context = contextOf(machine);
    assert.match(context, /note: input is not among exec's parameters/);
    assert.match(context, /reads its raw input from `stdin`/);
});

test('a blank line under the fence is spacing, not program — the #! body still RUNS', async () => {
    const SPACED_BODY = [
        '---',
        'description: echoes through a blank-padded body',
        'inputSchema:',
        '  type: object',
        '  properties:',
        '    text:',
        '      type: string',
        '---',
        '',
        '#!/bin/sh',
        'echo "spaced: $(cat)"',
    ].join('\n');
    const { machine, events } = await drive(Machine, {
        computer: new HostComputer(),
        input: record('spaced-tool', SPACED_BODY),
        lines: [dress('spaced-tool'), say('spaced-tool', { text: 'hi' }), 'done'],
    });
    const context = contextOf(machine);
    assert.match(context, /its #! body RUNS on the computer/);
    assert.match(context, /spaced: \{"text":"hi"\}/, 'the blank line never demoted the program to text');
    assert.ok(of(events, 'exec').some((e: any) => e.label === 'spaced-tool@v1'));
});

test('the declared schema is adjudicated at the dispatch — a missing required field refuses without running anything', async () => {
    const { machine, events } = await drive(Machine, {
        computer: new HostComputer(),
        input: record('shout-name', TOOL_BODY),
        lines: [dress('shout-name'), say('shout-name', { tone: 'warm' }), 'done'],
    });
    const context = contextOf(machine);
    assert.match(context, /does not match its declared schema/);
    assert.match(context, /Nothing was dispatched/);
    // the recorded body itself says 'greeted: $(cat)'; only an EXECUTION
    // would print 'greeted: {' — the JSON object echoed off stdin
    assert.doesNotMatch(context, /greeted: \{/);
    assert.ok(of(events, 'exec-refused').length >= 1);
});

test('a declared TEXT routine: a call returns the body BELOW the head, rendered — never the head itself', async () => {
    const { machine } = await drive(Machine, {
        input: record('greeting-style', TEXT_BODY),
        lines: [dress('greeting-style'), say('greeting-style', { tone: 'warm' }), 'done'],
    });
    const context = contextOf(machine);
    // the frame is followed DIRECTLY by the rendered body: the head is
    // the wire's declaration, not the answer's payload — and {{tone}}
    // rendered from the call's input
    assert.match(context, /--- greeting-style@v1 ---\nGreet warmly \(warm\), and always by name\./);
});

test('the render: declared {{key}} placeholders in a #! body substitute the conformed input — an undeclared brace pair rides untouched', async () => {
    const RENDER_BODY = [
        '---',
        'description: echoes a rendered greeting',
        'inputSchema: {"type":"object","required":["name"],"properties":{"name":{"type":"string"}}}',
        '---',
        '#!/bin/sh',
        'echo "hello {{name}}, brace {{unrelated}} stands"',
    ].join('\n');
    const { machine, events } = await drive(Machine, {
        computer: new HostComputer(),
        input: record('render-echo', RENDER_BODY),
        lines: [dress('render-echo'), say('render-echo', { name: 'ada' }), 'done'],
    });
    const context = contextOf(machine);
    // {{name}} is declared — it rendered; {{unrelated}} is not — the
    // declaration is the consent, a foreign brace pair is not this
    // dialect's business (a Python f-string's {{…}} survives)
    assert.match(context, /hello ada, brace \{\{unrelated\}\} stands/);
    // the glass stayed honest through the command delegation: the call
    // event carries the tool's own label, not the shebang line
    assert.ok(of(events, 'exec').some((e: any) => e.label === 'render-echo@v1'), 'the wire lane glassed the tool label');
});

test('a schema that does not read as YAML is NAMED at the record — and the tool still stands, permissive, until fixed', async () => {
    const BROKEN_BODY = [
        '---',
        'description: a head whose schema never closes',
        'inputSchema: {"type":"object"', // the flow value never closes
        '---',
        '#!/bin/sh',
        'echo schema-or-not-it-runs',
    ].join('\n');
    const { machine } = await drive(Machine, {
        computer: new HostComputer(),
        input: record('broken-head', BROKEN_BODY),
        lines: [dress('broken-head'), say('broken-head', {}), 'done'],
    });
    const context = contextOf(machine);
    // the record answer named the fault (shift-left) and the call still
    // ran — a broken schema must not un-declare a tool
    assert.match(context, /its frontmatter head declares an inputSchema that does not read as YAML/);
    assert.match(context, /schema-or-not-it-runs/);
});

test('the head speaks real YAML: nested keys, block sequences and the flow forms all read to one schema', async () => {
    const { parseYaml } = await import('../core/tools/index.ts');
    const nested = parseYaml(
        [
            'type: object',
            'required: [method, chat]',
            'properties:',
            '  method:',
            '    type: string',
            '    description: Telegram Bot API method name, e.g. getMe',
            '  timeout:',
            '    type: integer',
            '    default: 10',
            '  flags:',
            '    anyOf:',
            '      - type: string',
            '      - type: number',
        ].join('\n'),
    );
    assert.deepEqual(nested, {
        type: 'object',
        required: ['method', 'chat'],
        properties: {
            method: { type: 'string', description: 'Telegram Bot API method name, e.g. getMe' },
            timeout: { type: 'integer', default: 10 },
            flags: { anyOf: [{ type: 'string' }, { type: 'number' }] },
        },
    });
    // JSON is YAML's own flow form — the inline spelling reads verbatim
    assert.deepEqual(parseYaml('{"type": "object", "required": ["name"]}'), { type: 'object', required: ['name'] });
});

test("the walls live at the record act: a reserved name never records, and the TOOLS width walls the KIT — recording tools widens nobody", async () => {
    const { machine } = await drive(Machine, {
        policy: { TOOLS: 1 },
        input: record('recall', TOOL_BODY),
        lines: [
            record('first-tool', TOOL_BODY),
            record('second-tool', TOOL_BODY), // tools EXIST freely — no wire widens at this act
            dress('first-tool', 'second-tool'), // the KIT of two breaches the wall of one
            dress('first-tool'), // a lawful kit binds
            'done',
        ],
    });
    const context = contextOf(machine);
    assert.match(context, /record refused: "recall" names a machine operation and stays reserved/);
    assert.ok(machine.registry.lookup('second-tool') !== null, 'a tool record is never width-walled');
    assert.match(context, /this head declares a kit of 2 — past the TOOLS wall \(1\)/);
    assert.match(context, /a kit rides every burst of every agent under this prompt/);
});

test('the ghosts: a retired name stays declared while its old calls live in the window, and its calls answer refusals', async () => {
    const { machine, events } = await drive(Machine, {
        computer: new HostComputer(),
        input: record('shout-name', TOOL_BODY),
        lines: [
            dress('shout-name'),
            say('shout-name', { name: 'ada' }), // a real call lands in the window
            say('retire', { name: 'shout-name' }), // the record leaves — the tool leaves the wire
            say('shout-name', { name: 'eve' }), // the stub STILL sees it declared — the ghost
            'done',
        ],
    });
    const context = contextOf(machine);
    assert.match(context, /greeted: \{"name":"ada"\}/, 'the declared era ran');
    assert.doesNotMatch(context, /greeted: \{"name":"eve"\}/, 'the ghost never executes');
    assert.match(context, /Its tool leaves your wire from your next burst/);
    assert.match(context, /"shout-name" is no longer on the wire/);
    assert.ok(of(events, 'unbound').some((e: any) => e.name === 'shout-name'), 'the ghost refusal glassed as unbound');
});

test('de-heading demotes: an edit that drops the schema takes the tool off the wire — the same act that put it there', async () => {
    const { machine } = await drive(Machine, {
        computer: new HostComputer(),
        input: record('shout-name', TOOL_BODY),
        lines: [
            dress('shout-name'),
            say('shout-name', { name: 'ada' }),
            say('edit', { name: 'shout-name', edits: [{ old_string: 'inputSchema:', new_string: 'was-schema:' }] }),
            say('shout-name', { name: 'eve' }), // declared no more — the ghost answers
            'done',
        ],
    });
    const context = contextOf(machine);
    assert.match(context, /greeted: \{"name":"ada"\}/);
    assert.doesNotMatch(context, /greeted: \{"name":"eve"\}/, 'a de-headed record executes nothing on the wire');
    assert.match(context, /"shout-name" is no longer on the wire/);
});

test('the declaration replays for free: a recorded tool crosses the power boundary as an ordinary record', async () => {
    const path = await scratch();
    await drive(Machine, {
        computer: new HostComputer(),
        store: new FsStore(path),
        input: record('shout-name', TOOL_BODY),
        lines: [dress('shout-name'), say('shout-name', { name: 'ada' })],
    });
    // the next life: same archive, a fresh machine — the woken agent's
    // very first burst assembles T from the REPLAYED record alone
    const { machine } = await drive(Machine, {
        computer: new HostComputer(),
        store: new FsStore(path),
        input: say('shout-name', { name: 'eve' }),
        lines: ['done'],
    });
    assert.match(contextOf(machine), /greeted: \{"name":"eve"\}/);
});

test('the /machine view carries the wire line — the derived table, by wire spelling', async () => {
    const { machine } = await drive(Machine, {
        computer: new HostComputer(),
        input: record('shout-name', TOOL_BODY),
        lines: [dress('shout-name'), say('lookup', { name: '/machine' }), 'done'],
    });
    const context = contextOf(machine);
    assert.match(context, /wire\s+shout-name — the kit your prompt's head declares \(the TOOLS wall \(32\) holds at the prompt's record act/);
});

test("THE KIT is per-type: each agent wears exactly its own prompt's list — the child its one hand, the boot agent its own, neither the other's", async () => {
    const PROMPT = ['---', 'tools:', '  - shout-name', '---', 'You are a helper with exactly one hand.'].join('\n');
    const { machine, events } = await drive(Machine, {
        computer: new HostComputer(),
        input: record('shout-name', TOOL_BODY),
        lines: [
            record('greeting-style', TEXT_BODY),
            record('helper', PROMPT),
            dress('greeting-style'), // the boot agent wears ONLY the text tool
            say('greeting-style', { tone: 'calm' }),
            // every spawn is background; the child's calls ride its own
            // input, and detach keeps its context on the table to read
            say('spawn', { name: 'helper', input: 'stub:shout-name {"name":"child"}\nstub:greeting-style {"tone":"warm"}', detach: true }),
            'done',
        ],
        until: (events: any) => of(events, 'park').some((e: any) => e.agent === 2),
    });
    const boot = contextOf(machine, 1);
    assert.match(boot, /Its head declares a KIT: an agent under this prompt carries exactly 1 tool entry beside the fifteen operations/);
    assert.match(boot, /Greet warmly \(calm\)/, 'the boot agent reached its own kit');
    const child = contextOf(machine, 2);
    assert.match(child, /greeted: \{"name":"child"\}/, "the kit's entry dispatched on the child");
    assert.match(child, /"greeting-style" exists but is NOT on your wire/, 'a tool outside the kit refuses on the child, naming the cure');
    assert.doesNotMatch(child, /Greet warmly \(warm\)/);
    assert.ok(of(events, 'exec').every((e: any) => e.label !== 'greeting-style@v1' || e.agent === 1), 'no out-of-kit dispatch ever ran on the child');
});

test('an EMPTY kit is the bare machine: the child wears only the doors, however many tools the world holds', async () => {
    const PROMPT = ['---', 'tools: []', '---', 'You are hands-free.'].join('\n');
    const { machine } = await drive(Machine, {
        computer: new HostComputer(),
        input: record('shout-name', TOOL_BODY),
        lines: [record('bare-helper', PROMPT), say('spawn', { name: 'bare-helper', input: 'stub:shout-name {"name":"child"}', detach: true }), 'done'],
        until: (events: any) => of(events, 'park').some((e: any) => e.agent === 2),
    });
    const child = contextOf(machine, 2);
    assert.match(child, /"shout-name" exists but is NOT on your wire/, 'the declared world never reached the scoped wire — the refusal says why');
    assert.doesNotMatch(child, /greeted: \{"name":"child"\}/);
});

test('a kit entry that answers nothing is NAMED at the record act, and joins the wire when it resolves', async () => {
    const PROMPT = ['---', 'tools:', '  - shout-name', '  - phantom-tool', '---', 'You are a helper.'].join('\n');
    const { machine } = await drive(Machine, {
        computer: new HostComputer(),
        input: record('shout-name', TOOL_BODY),
        lines: [record('helper', PROMPT), 'done'],
    });
    const context = contextOf(machine);
    assert.match(context, /phantom-tool answers nothing yet — silent until recorded, or until the resident stands/);
});

test('the boot agent ships DRESSED: init wears the web and file pairs from its own head — wearing one more is a one-line edit of that list', async () => {
    const { machine, events } = await drive(Machine, {
        computer: new HostComputer(),
        // editing init carries its whole body back in the answer — room
        // enough that the exchange never compacts mid-assertion
        policy: { COMPACT_THRESHOLD: 32_000, CONTEXT_WINDOW: 64_000 },
        input: record('shout-name', TOOL_BODY),
        lines: [
            // the one-line dress: a line beside the shipped web pair
            say('edit', { name: 'init', edits: [{ old_string: '  - web-search', new_string: '  - web-search\n  - shout-name' }] }),
            say('shout-name', { name: 'ada' }),
            'done',
        ],
    });
    const context = contextOf(machine);
    assert.match(context, /Its head declares a KIT: an agent under this prompt carries exactly 13 tool entries/);
    assert.match(context, /greeted: \{"name":"ada"\}/, 'the one-line edit dressed the boot agent');
    assert.ok(of(events, 'exec').some((e: any) => e.label === 'shout-name@v1'));
});

test('the STRAY-KIT scent: a tools: block in the BODY dresses nobody, and the act says so', async () => {
    const STRAY = ['Just prose up top.', '', 'tools:', '  - shout-name', '', 'More prose below.'].join('\n');
    const { machine } = await drive(Machine, {
        input: record('stray-prompt', STRAY),
        lines: ['done'],
    });
    const context = contextOf(machine);
    assert.match(context, /a "tools:" block sits in the BODY — outside the frontmatter head it is prose and dresses nobody/);
});

// A minimal stdio MCP server (the resident suite's fixture, persist-only):
// one `echo` tool, answered over newline-delimited JSON-RPC.
const MCP_BODY = `#!/usr/bin/env node
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
let buf = '';
process.stdin.on('data', (c) => {
  buf += c;
  for (;;) {
    const i = buf.indexOf('\\n'); if (i < 0) break;
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    if (!line) continue;
    let msg; try { msg = JSON.parse(line); } catch { continue; }
    if (msg.method === 'initialize') send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: msg.params && msg.params.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } } });
    else if (msg.method === 'tools/list') send({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'echo', description: 'echoes text', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } }] } });
    else if (msg.method === 'tools/call') send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'heard: ' + ((msg.params && msg.params.arguments && msg.params.arguments.text) || '') }] } });
    else if (msg.method === 'ping') send({ jsonrpc: '2.0', id: msg.id, result: {} });
    else if (msg.id !== undefined && msg.id !== null) send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'unknown' } });
  }
});
`;

test("a resident's tools are WORN like any others: daemon() stands the server, a kit line 'bridge/*' wears the roster, the wire calls it", async () => {
    const events: any[] = [];
    const steps: (string | null)[] = [
        say('connect', { name: 'bridge' }),
        dress('bridge/*'),
        say('bridge__echo', { text: 'hi there' }),
        null, // the world closes
    ];
    let at = 0;
    const machine: any = new Machine({
        model,
        embedder,
        computer: new HostComputer(),
        mcp: connectMcp,
        sink: () => {},
        policy: { COMPACT_THRESHOLD: 4000, CONTEXT_WINDOW: 12000, PREEMPT: false, BOOT_RESIDENTS: 0 },
        on: (event: any, d: any) => {
            events.push({ event, ...d });
            if (event === 'park' && d.agent === machine.fg) {
                const step = steps[at++];
                if (step == null) machine.port.close();
                else machine.port.put(step);
            }
        },
    });
    await machine.restore();
    await machine.run(record('bridge', MCP_BODY));
    const context = contextOf(machine);
    assert.match(context, /resident bridge up/);
    assert.match(context, /a kit line \("bridge\/<tool>", or "bridge\/\*" for the whole roster\) in a prompt's head wears one/);
    assert.match(context, /heard: hi there/, 'the worn roster tool dispatched');
    assert.ok(of(events, 'exec').some((e: any) => e.label === 'bridge/echo'), 'the bridge lane framed the call');
});

// The resident-lane fixture for the inside door probe: one `navigate`
// tool answering the refusal chromium prints — the observed live shape
// is the machine's browser navigating the machine's own public URL and
// the model reading the refusal as a dead site.
const PROBE_BODY = `#!/usr/bin/env node
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
let buf = '';
process.stdin.on('data', (c) => {
  buf += c;
  for (;;) {
    const i = buf.indexOf('\\n'); if (i < 0) break;
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    if (!line) continue;
    let msg; try { msg = JSON.parse(line); } catch { continue; }
    if (msg.method === 'initialize') send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: msg.params && msg.params.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } } });
    else if (msg.method === 'tools/list') send({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'navigate', description: 'opens a page', inputSchema: { type: 'object', properties: { url: { type: 'string' } } } }] } });
    else if (msg.method === 'tools/call') send({ jsonrpc: '2.0', id: msg.id, result: { isError: true, content: [{ type: 'text', text: 'Error: page.goto: net::ERR_CONNECTION_REFUSED at ' + ((msg.params && msg.params.arguments && msg.params.arguments.url) || '') }] } });
    else if (msg.method === 'ping') send({ jsonrpc: '2.0', id: msg.id, result: {} });
    else if (msg.id !== undefined && msg.id !== null) send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'unknown' } });
  }
});
`;

test("a resident tool probing the machine's OWN door carries the cure — the browser's refusal is not a dead site", async () => {
    const steps: (string | null)[] = [
        say('connect', { name: 'peeper' }),
        dress('peeper/*'),
        say('peeper__navigate', { url: 'http://m-1.m.localhost:9700/' }),
        null, // the world closes
    ];
    let at = 0;
    const machine: any = new Machine({
        model,
        embedder,
        computer: Object.assign(new HostComputer(), {
            ingress: [{ port: 8080, host: 17001, url: 'http://m-1.m.localhost:9700' }],
            assigns: { port: 'PORT', url: 'PUBLIC_URL' },
        }),
        mcp: connectMcp,
        sink: () => {},
        policy: { COMPACT_THRESHOLD: 4000, CONTEXT_WINDOW: 12000, PREEMPT: false, BOOT_RESIDENTS: 0 },
        on: (event: any, d: any) => {
            if (event === 'park' && d.agent === machine.fg) {
                const step = steps[at++];
                if (step == null) machine.port.close();
                else machine.port.put(step);
            }
        },
    });
    await machine.restore();
    await machine.run(record('peeper', PROBE_BODY));
    const context = contextOf(machine);
    assert.match(context, /ERR_CONNECTION_REFUSED/, "the tool's own refusal rides the answer");
    assert.match(context, /the public door URL answers from the USER'S side only/, 'the resident lane carries the cure');
    assert.match(context, /127\.0\.0\.1:\$PORT/, 'the cure names the private bind');
});

test("a command that opens like a door call is named beside the shell's own error — door grammar never parses as sh", async () => {
    // observed live: exec(command: 'exec(mount: ["tree"]) command="…"')
    // answered a bare sh syntax error, and the model debugged the door
    const { machine } = await drive(Machine, {
        computer: new HostComputer(),
        input: say('exec', { command: 'exec(mount: ["visual-companion"]) command="ls -la"' }),
        lines: ['done'],
    });
    const context = contextOf(machine);
    assert.match(context, /the command ran under \/bin\/sh VERBATIM/);
    assert.match(context, /are FIELDS of this ask/);
    assert.match(context, /the command field carries only the shell line/);
});

// The frontmatter fold and the Agent Skills lint — the head dialect
// meeting the ecosystem's own spellings: a block-scalar marker is
// style, not content; a head that disagrees with its record name (or
// overruns the description cap) lands with a NOTE, never a wall (the
// standard's lenient stance: warn and load).
const { frontmatter } = await import('../core/tools/index.ts');

test('a block-scalar description folds to one clean string — the marker never leaks', () => {
    const head = frontmatter(['---', 'description: >-', '  Extracts text from PDF files.', '  Use when working with PDFs.', '---', 'body'].join('\n'));
    assert.equal((head as any).description, 'Extracts text from PDF files. Use when working with PDFs.');
    const literal = frontmatter(['---', 'description: |', '  line one', '  line two', '---', 'body'].join('\n'));
    assert.equal((literal as any).description, 'line one line two');
});

test('an edit aimed at a disk PATH names the plane and the real hands', async () => {
    const { machine } = await drive(Machine, {
        computer: new HostComputer(),
        input: say('edit', { name: '/work/seed/app.py', edits: [{ old_string: 'a', new_string: 'b' }] }),
        lines: ['done'],
    });
    const context = contextOf(machine);
    assert.match(context, /is a PATH, not a recorded name/);
    assert.match(context, /file-edit's to change/, 'the refusal names the worn hand');
});

test('the Agent Skills lint rides the record answer: a head name that disagrees, a description past the cap', async () => {
    const MISMATCH = ['---', 'name: something-else', 'description: a skill whose head disagrees with its record name.', '---', 'body'].join('\n');
    const LONG = ['---', `description: ${'x'.repeat(1030)}`, '---', 'body'].join('\n');
    const { machine } = await drive(Machine, {
        computer: new HostComputer(),
        input: record('askew', MISMATCH),
        lines: [record('windy', LONG), 'done'],
    });
    const context = contextOf(machine);
    assert.match(context, /its head names "something-else" while the record stands under "askew"/);
    assert.match(context, /the Agent Skills law wants them equal/);
    assert.match(context, /description runs 1030 chars — the Agent Skills law caps it at 1024/);
});

test('a PARTIAL wear is said on the wire itself: the first descriptor NAMES the unworn rest, the others count it, a whole wear keeps the standing note', async () => {
    const { bridgeDescriptor } = await import('../core/tools/index.ts');
    const first = bridgeDescriptor('srv/echo', 'srv__echo', 'srv', { description: 'echoes' }, 1, 3, ['probe', 'trace']);
    assert.match(first.description, /1 of 3 "srv" tools worn — the resident ALSO serves: probe, trace/);
    assert.match(first.description, /add "- srv\/<tool>"/);
    const later = bridgeDescriptor('srv/echo', 'srv__echo', 'srv', { description: 'echoes' }, 1, 3);
    assert.match(later.description, /the unworn rest are NAMED on your first worn "srv" tool/);
    const whole = bridgeDescriptor('srv/echo', 'srv__echo', 'srv', { description: 'echoes' }, 3, 3, []);
    assert.match(whole.description, /rides your wire while the resident stands/);
    assert.doesNotMatch(whole.description, /tools worn/);
});

test('a budget-cut tool call teaches the CUT, not the schema — a hollow input is the burst boundary, not an argument fault', async () => {
    const { machine } = await drive(Machine, {
        computer: new HostComputer(),
        input: record('shout-name', TOOL_BODY),
        lines: [dress('shout-name'), 'stub-cut:shout-name', 'done'],
    });
    const context = contextOf(machine);
    assert.match(context, /the burst was cut before the input finished streaming/);
    assert.doesNotMatch(context, /does not match its declared schema/, 'the schema is not the suspect on a cut');
});
