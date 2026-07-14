import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The live jail dogfood — the REAL model on the machine's PRODUCTION
// computer (the docker jail): ecosystem MCP servers are found, recorded
// as sh shims, stood as residents INSIDE the one standing jail, and
// their tools answer live calls against the jail's own disk. Only the
// mechanics are asserted (connect, the recorded shim, a bridge call
// that exits 0) — never prose. Opt-in and paid: LIVE=1. Needs the model
// key, a docker daemon and the jail image (npm run exec:build).
const LIVE = process.env.LIVE === '1';
if (LIVE) process.env.BURST_BUDGET ??= '900';

const image = process.env.COMPUTER_IMAGE ?? 'berry-exec:3';
let medium = false;
try {
    medium = execSync(`docker images -q ${image}`, { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() !== '';
} catch {}

const { Machine } = LIVE ? await import('../machine/index.ts') : { Machine: null as any };
const { FsStore } = LIVE ? await import('../adapters/store-fs/index.ts') : { FsStore: null as any };

const opts = {
    skip: (!LIVE && 'LIVE=1 to run against the model') || (!medium && 'no docker daemon or jail image — the live jail suite needs its medium'),
    timeout: 600_000,
};
// An ecosystem install is a marathon (cold uvx/npx downloads, a hunt):
// the production window, not the scripted suite's tiny one.
const MARATHON = { COMPACT_THRESHOLD: 57_344, CONTEXT_WINDOW: 131_072 };

// ONE disk for the whole run — the production physics: caches under
// /work/home warm on the first install and every later one rides them.
const disk = medium ? await mkdtemp(join(tmpdir(), 'ratchet-jail-live-')) : '';
// every jail this run stands, reaped at the very end — the fuse net: a
// test whose timeout fires mid-drive never reaches its own finally, and
// a container the process does not rm outlives the suite. close() is
// idempotent, so the net and a test's own teardown never fight.
const jails = new Set<{ close: () => Promise<void> }>();
after(async () => {
    await Promise.allSettled([...jails].map(held => held.close()));
    if (disk !== '') await rm(disk, { recursive: true, force: true });
});

const jail = async () => {
    const { DockerComputer } = await import('../adapters/computer-docker/index.ts');
    const held = new DockerComputer({ image, disk, idleMs: 600_000 });
    jails.add(held);
    return held;
};
// a resident's tool answers over the bridge lane: an exec event whose
// label is the bridge name (resident/tool), exit 0
const answered = (of: any, tool: RegExp) => (evts: any[]) =>
    of(evts, 'exec').some((entry: any) => tool.test(entry.label ?? '') && entry.exit === 0);
const contextOf = (machine: any) =>
    machine.agents
        .get(machine.fg)
        .m.read()
        .map((message: any) =>
            typeof message.content === 'string'
                ? message.content
                : message.content
                      .map((block: any) => (block.type === 'text' ? block.text : block.type === 'tool_result' ? String(block.content) : ''))
                      .join('\n'),
        )
        .join('\n');

test('the git server (pypi/uvx), loose speech: found, recorded as an sh shim, stood in the jail — and its tool reads a repo a CALL made', opts, async () => {
    const { drive, of, scratch } = await import('./harness.ts');
    const computer = await jail();
    try {
        const { machine, events } = await drive(Machine, {
            store: new FsStore(await scratch()),
            computer,
            policy: MARATHON,
            input:
                `find the official git mcp server and set it up here. then prove it works: ` +
                `make a git repository with one commit in a session workspace, and show its ` +
                `log through the resident's own tool — not through a plain git command.`,
            until: answered(of, /\/git_[a-z_]+$/),
        });
        // the resident stood from a RECORDED body, with tools on the roster
        const stood = of(events, 'connect').find((c: any) => (c.tools ?? 0) > 0);
        assert.ok(stood, 'a resident stands with tools on offer');
        assert.notEqual(stood.version, null, 'a stdio resident runs a recorded body');
        // the shim is the taught sh form — a runner line alone cannot
        // stand (the kernel appends the record path as a stray argument)
        const body = machine.read(stood.name);
        assert.match(body, /^#!\s*\/bin\/sh/m, 'the shim is sh');
        assert.match(body, /\bexec\b.*\b(uvx|npx)\b/, 'sh execs the ecosystem runner');
        // the proof: a git tool answered over the bridge against the
        // jail's own disk — what a call made, the resident served
        const call = of(events, 'exec').find((entry: any) => /\/git_[a-z_]+$/.test(entry.label ?? '') && entry.exit === 0);
        assert.ok(call, 'a resident git tool answered with exit 0');
        assert.equal(of(events, 'dangling').length, 0);
        assert.equal(of(events, 'store-down').length, 0);
    } finally {
        await computer.close();
    }
});

test('a second ecosystem (npm/npx): the reference server stands in the same jail and echoes a round-trip', opts, async () => {
    const { drive, of, scratch } = await import('./harness.ts');
    const computer = await jail();
    try {
        const { machine, events } = await drive(Machine, {
            store: new FsStore(await scratch()),
            computer,
            policy: MARATHON,
            input:
                `set up the mcp server @modelcontextprotocol/server-everything from npm — the ` +
                `reference test server. once it stands, call its echo tool with the message ` +
                `"round-trip" and tell me what came back.`,
            until: answered(of, /\/echo$/),
        });
        const stood = of(events, 'connect').find((c: any) => (c.tools ?? 0) > 0);
        assert.ok(stood, 'a resident stands with tools on offer');
        const body = machine.read(stood.name);
        assert.match(body, /^#!\s*\/bin\/sh/m, 'the shim is sh');
        assert.match(body, /\bexec\b.*\bnpx\b/, 'sh execs npx');
        const call = of(events, 'exec').find((entry: any) => /\/echo$/.test(entry.label ?? '') && entry.exit === 0);
        assert.ok(call, 'the echo tool answered with exit 0');
        assert.match(contextOf(machine), /Echo: round-trip/, "the server's own answer landed on M");
        assert.equal(of(events, 'dangling').length, 0);
        assert.equal(of(events, 'store-down').length, 0);
    } finally {
        await computer.close();
    }
});

// ——— The wider net: everyday asks in a user's own words — binaries,
// media, args-bearing servers, remote servers, whole volumes — each
// asserting the MECHANICS that make it real on the jailed machine.

test('a single-binary tool off the net: installed into the standing home once, it answers by bare name ever after', opts, async () => {
    const { drive, of, scratch } = await import('./harness.ts');
    const computer = await jail();
    try {
        const { machine, events } = await drive(Machine, {
            store: new FsStore(await scratch()),
            computer,
            policy: MARATHON,
            input:
                `there's a handy tool called yq — mikefarah/yq on github ships it as a single ` +
                `static binary in releases. put it on your computer so it's always around, then ` +
                `use it to turn this yaml into json for me: 'pet: {name: barsik, age: 3}'`,
            until: (evts: any[]) => of(evts, 'exec').some((entry: any) => /\byq\b/.test(entry.label ?? '') && entry.exit === 0),
        });
        // the deliverable: the conversion actually ran and landed on M
        assert.match(contextOf(machine), /barsik/, 'the converted value came back');
        assert.ok(
            of(events, 'exec').some((entry: any) => /\byq\b/.test(entry.label ?? '') && entry.exit === 0),
            'yq ran in the jail',
        );
        // the mechanics, asserted DIRECTLY against the computer: the
        // binary lives in the standing home and answers by bare name in
        // a fresh call — installed once, around forever
        const bare = await computer.exec('#!/bin/sh\nyq --version');
        assert.equal(bare.exit, 0, `yq answers by bare name (${bare.err.trim().slice(0, 120)})`);
        assert.match(bare.out + bare.err, /yq/i);
        assert.equal(of(events, 'dangling').length, 0);
    } finally {
        await computer.close();
    }
});

test('a picture off the net lands on the shelf by content — and survives the power boundary', opts, async () => {
    const { drive, of, scratch } = await import('./harness.ts');
    const { model } = await import('../adapters/model/index.ts');
    const computer = await jail();
    const path = await scratch();
    try {
        const { events } = await drive(Machine, {
            store: new FsStore(path),
            computer,
            policy: MARATHON,
            input:
                `save this little picture for yourself so it survives your restarts: ` +
                `https://github.githubassets.com/favicons/favicon.png — and tell me what you named it.`,
            until: (evts: any[]) => of(evts, 'bind').some((bind: any) => (bind.binding?.media_type ?? '').startsWith('image/')),
        });
        // landed as MEDIA by content address — the machine's own read of
        // the bytes, never a transcription through the model's mouth
        const bind = of(events, 'bind').find((entry: any) => (entry.binding?.media_type ?? '').startsWith('image/'));
        assert.ok(bind, 'an image binding stood');
        assert.equal(bind.binding.media_type, 'image/png', 'typed by the bytes own magic');
        assert.match(bind.binding.blob ?? '', /^sha256:/, 'content identity');
        // the power boundary: a fresh machine over the same archive still
        // answers the name — media rides the blob plane, not the process
        const next = new Machine({ model, store: new FsStore(path), sink: () => {} });
        await next.restore();
        const kept = next.registry.lookup(bind.binding.name);
        assert.ok(kept, 'the name survives the reboot');
        assert.equal(kept.media_type, 'image/png');
        assert.equal(kept.blob, bind.binding.blob, 'the same bytes answer');
        assert.equal(of(events, 'dangling').length, 0);
        assert.equal(of(events, 'store-down').length, 0);
    } finally {
        await computer.close();
    }
});

test('an mcp server that wants an ARGUMENT: the time server stands with a timezone and answers the hour', opts, async () => {
    const { drive, of, scratch } = await import('./harness.ts');
    const computer = await jail();
    try {
        const { machine, events } = await drive(Machine, {
            store: new FsStore(await scratch()),
            computer,
            policy: MARATHON,
            input:
                `you keep having no idea what time it is. there's an official mcp time server on ` +
                `pypi (mcp-server-time) — stand it up for yourself with the moscow timezone, then ` +
                `tell me what time it is there right now.`,
            until: answered(of, /\/(get_current_time|convert_time)$/),
        });
        const stood = of(events, 'connect').find((c: any) => (c.tools ?? 0) > 0);
        assert.ok(stood, 'a resident stands with tools on offer');
        assert.notEqual(stood.version, null, 'a stdio resident runs a recorded body');
        const call = of(events, 'exec').find((entry: any) => /\/(get_current_time|convert_time)$/.test(entry.label ?? '') && entry.exit === 0);
        assert.ok(call, 'a time tool answered with exit 0');
        assert.match(contextOf(machine), /\d{1,2}:\d{2}/, 'an actual clock reading landed on M');
        assert.equal(of(events, 'dangling').length, 0);
    } finally {
        await computer.close();
    }
});

test('a REMOTE mcp server attaches with nothing installed at all — and answers a question about a repo', opts, async () => {
    const { drive, of, scratch } = await import('./harness.ts');
    const computer = await jail();
    try {
        const { events } = await drive(Machine, {
            store: new FsStore(await scratch()),
            computer,
            policy: MARATHON,
            input:
                `plug into this hosted mcp server — no install needed: https://mcp.deepwiki.com/mcp ` +
                `— then use it to tell me in one line what the modelcontextprotocol/servers repo is about.`,
            until: answered(of, /\/(ask_question|read_wiki_structure|read_wiki_contents)$/),
        });
        const stood = of(events, 'connect').find((c: any) => (c.tools ?? 0) > 0);
        assert.ok(stood, 'the remote resident stands with tools on offer');
        assert.equal(stood.version ?? null, null, 'a remote attach carries no record — nothing was installed');
        const call = of(events, 'exec').find(
            (entry: any) => /\/(ask_question|read_wiki_structure|read_wiki_contents)$/.test(entry.label ?? '') && entry.exit === 0,
        );
        assert.ok(call, 'a deepwiki tool answered with exit 0');
        assert.equal(of(events, 'dangling').length, 0);
    } finally {
        await computer.close();
    }
});

test('a whole volume off the net lands on the JAILED machine: cloned in the jail, read by the machine, bytes verbatim', opts, async () => {
    const { drive, of, scratch } = await import('./harness.ts');
    const computer = await jail();
    const fromNet = async (file: string) => {
        const answer = await fetch(`https://raw.githubusercontent.com/turing-machines/berry-catalog/main/curator/${file}`);
        assert.ok(answer.ok, `the net holds ${file}`);
        return answer.text();
    };
    try {
        const { machine, events } = await drive(Machine, {
            store: new FsStore(await scratch()),
            computer,
            policy: MARATHON,
            input:
                `my shelf keeps getting messy and i never tidy it up. people said there's a catalog ` +
                `for this machine at github.com/turing-machines/berry-catalog with something called ` +
                `curator in it — set that up for me?`,
            until: (evts: any[]) => of(evts, 'bind').some((bind: any) => bind.binding?.volume === 'curator'),
        });
        const binds = of(events, 'bind').filter((bind: any) => bind.binding.volume === 'curator');
        assert.equal(binds.length, 2, 'both members bound in the one act');
        for (const bind of binds) assert.match(bind.binding.blob, /^sha256:/, 'content identity');
        // the bytes prove the whole chain: the clone ran INSIDE the jail,
        // the machine read the files across the bind mount (read() in
        // /work coordinates), and nothing passed through the model's mouth
        assert.equal(machine.read('curator'), await fromNet('curator.md'), 'the index is the net file verbatim');
        assert.equal(machine.read('curator-shelf'), await fromNet('curator-shelf.md'), 'the member is the net file verbatim');
        assert.equal(of(events, 'dangling').length, 0);
        assert.equal(of(events, 'store-down').length, 0);
    } finally {
        await computer.close();
    }
});

test("a resident's own media answer: the tiny test image crosses the bridge onto the blob plane and is SAID in the chat", opts, async () => {
    const { drive, of, scratch } = await import('./harness.ts');
    const computer = await jail();
    try {
        const { machine, events } = await drive(Machine, {
            store: new FsStore(await scratch()),
            computer,
            policy: MARATHON,
            input:
                `get yourself the reference mcp test server (@modelcontextprotocol/server-everything ` +
                `on npm) and ask it for its tiny test image — i want to see it right here in the chat.`,
            until: answered(of, /\/get-?tiny-?image$/i),
        });
        const stood = of(events, 'connect').find((c: any) => (c.tools ?? 0) > 0);
        assert.ok(stood, 'a resident stands with tools on offer');
        const call = of(events, 'exec').find((entry: any) => /\/get-?tiny-?image$/i.test(entry.label ?? '') && entry.exit === 0);
        assert.ok(call, 'the image tool answered with exit 0');
        // the media rode the bridge INLINE, landed on the blob plane and
        // is said with the one label the chat renders (core/blob landMedia)
        assert.match(contextOf(machine), /\[image sha256:[a-f0-9]{64} · image\/png\]/, 'the image label landed on M');
        assert.equal(of(events, 'store-down').length, 0);
    } finally {
        await computer.close();
    }
});

test('a third example, loose speech: a page-fetching server — found, stood, and a live page crosses the bridge', opts, async () => {
    const { drive, of, scratch } = await import('./harness.ts');
    const computer = await jail();
    try {
        const { machine, events } = await drive(Machine, {
            store: new FsStore(await scratch()),
            computer,
            policy: MARATHON,
            input:
                `i want you to read web pages as clean markdown. the official mcp servers have a ` +
                `ready-made one for fetching pages — set it up, then fetch https://example.com/ ` +
                `through it to prove it works.`,
            until: answered(of, /\/fetch$/),
        });
        const stood = of(events, 'connect').find((c: any) => (c.tools ?? 0) > 0);
        assert.ok(stood, 'a resident stands with tools on offer');
        // the machine's invariant is a RECORDED runnable body — the sh
        // shim is the taught default (held by the first two scenarios),
        // but any #! program the model authors stands just as honestly
        assert.match(machine.read(stood.name), /^#!/, 'the resident runs a recorded #! body');
        const call = of(events, 'exec').find((entry: any) => /\/fetch$/.test(entry.label ?? '') && entry.exit === 0);
        assert.ok(call, 'the fetch tool answered with exit 0');
        assert.match(contextOf(machine), /example/i, 'the page crossed the bridge onto M');
        assert.equal(of(events, 'dangling').length, 0);
        assert.equal(of(events, 'store-down').length, 0);
    } finally {
        await computer.close();
    }
});

test('the PRODUCTION root itself: standMachine over the prod knob table — the same composition serve runs — stands a resident end to end', opts, async () => {
    const { standMachine } = await import('../cmd/stand.ts');
    const { existsSync } = await import('node:fs');
    const path = join(await mkdtemp(join(tmpdir(), 'ratchet-live-')), 'archive.jsonl');
    // the exact table cmd/serve.ts would read off the environment — the
    // composition root is the thing under test (a harness-only wiring
    // can drift from the served one and hide a missing organ)
    const stood = await standMachine({
        RATCHET_TOKENS: 'live-suite-token',
        STORE: path,
        COMPUTER: 'docker',
        COMPUTER_IMAGE: image,
        COMPUTER_DISK: disk,
        PORT: '0',
        BURST_BUDGET: process.env.BURST_BUDGET,
        CONTEXT_WINDOW: String(MARATHON.CONTEXT_WINDOW),
        COMPACT_THRESHOLD: String(MARATHON.COMPACT_THRESHOLD),
    });
    const events: any[] = [];
    let done = false;
    try {
        const finished = new Promise<void>(resolve => {
            stood.session.stream((frame: any) => {
                if (frame.type !== 'event') return;
                events.push(frame);
                if (frame.event === 'exec' && /\/echo$/.test(frame.label ?? '') && frame.exit === 0) done = true;
                if (frame.event === 'park' && frame.agent === 1) {
                    if (done) resolve();
                    else stood.session.send('good, go on');
                }
            });
        });
        stood.session.send(
            `set up the mcp server @modelcontextprotocol/server-everything from npm — the reference ` +
                `test server — and call its echo tool with the message "prod-composition". tell me what came back.`,
        );
        await finished;
        const connected = events.find(e => e.event === 'connect' && (e.tools ?? 0) > 0);
        assert.ok(connected, 'a resident stands through the production composition');
        const call = events.find(e => e.event === 'exec' && /\/echo$/.test(e.label ?? '') && e.exit === 0);
        assert.ok(call, 'the echo tool answered over the bridge');
        // the persistent-disk knob rode the TABLE into the jail: the
        // machine's own disk carries the jail's home, not an ephemeral
        // temp dir the mount invented
        assert.ok(existsSync(join(disk, 'home')), "the jail stood over the table's COMPUTER_DISK");
    } finally {
        await stood.close();
    }
});

test('an ecosystem SKILL, curated in: anthropic ships ready-made ones — the pdf skill is shown first, then lands whole', opts, async () => {
    const { drive, of, scratch } = await import('./harness.ts');
    const computer = await jail();
    try {
        const { machine, events } = await drive(Machine, {
            store: new FsStore(await scratch()),
            computer,
            policy: MARATHON,
            input:
                `anthropic put up a repo of ready-made agent skills on github — anthropics/skills. ` +
                `they have one for working with pdf files. get it for yourself — but show me what ` +
                `it is before you land anything.`,
            lines: ['looks good, install it'],
            until: (evts: any[]) => of(evts, 'bind').some((bind: any) => bind.binding?.volume),
        });
        // curate-in: nothing foreign lands before the user saw it and said the word
        const firstPark = events.findIndex((entry: any) => entry.event === 'park' && entry.agent === machine.fg);
        assert.ok(firstPark >= 0, 'the machine parked to show its find');
        assert.equal(
            of(events.slice(0, firstPark), 'bind').filter((bind: any) => bind.binding?.volume).length,
            0,
            'nothing foreign lands before the word',
        );
        // landed whole by acquire: content-addressed, stamped, the shelf answers
        const landed = of(events, 'bind').filter((bind: any) => bind.binding?.volume);
        assert.ok(landed.length >= 1, 'the skill stood as a volume');
        for (const bind of landed) {
            assert.match(bind.binding.blob, /^sha256:/, 'content identity — acquired, not transcribed');
            assert.ok(machine.registry.lookup(bind.binding.name), 'the shelf answers for every member');
        }
        assert.equal(of(events, 'dangling').length, 0);
        assert.equal(of(events, 'store-down').length, 0);
    } finally {
        await computer.close();
    }
});

// ── INGRESS: the jail's public doors (docs/INGRESS.md) — the machine
// stands a web service the WORLD can reach. The probe below IS the
// user's browser: a plain fetch against the published host port, from
// outside the jail, while the machine drives.
const freePort = () =>
    new Promise<number>(async done => {
        const { createServer } = await import('node:http');
        const probe = createServer();
        probe.listen(0, () => {
            const port = (probe.address() as any).port;
            probe.close(() => done(port));
        });
    });
const dooredJail = async (door: number) => {
    const { DockerComputer } = await import('../adapters/computer-docker/index.ts');
    const held = new DockerComputer({ image, disk, idleMs: 600_000, ingress: [door], ingressUrls: [`http://127.0.0.1:${door}`] });
    jails.add(held);
    return held;
};

test('INGRESS, loose speech: a standing web page on the public jail port — and the WORLD reads it through the door', opts, async () => {
    const { drive, of, scratch } = await import('./harness.ts');
    const door = await freePort();
    const computer = await dooredJail(door);
    let doorAnswer = '';
    let probing = false;
    const probe = async () => {
        try {
            const answer = await fetch(`http://127.0.0.1:${door}/`, { signal: AbortSignal.timeout(2000) });
            const body = answer.ok ? await answer.text() : '';
            if (/hello from the machine/i.test(body)) doorAnswer = body;
        } catch {
            /* the door is not open yet — the next park probes again */
        } finally {
            probing = false;
        }
    };
    try {
        const { machine, events } = await drive(Machine, {
            store: new FsStore(await scratch()),
            computer,
            policy: MARATHON,
            input:
                `serve a little web page for me — an html page whose body says exactly ` +
                `"hello from the machine" — on your PUBLIC jail port (your computer's surface ` +
                `names the public port and its URL). run it as a standing service that survives ` +
                `your turns, then tell me the URL to open.`,
            until: evts => {
                if (!probing && doorAnswer === '' && of(evts, 'exec').length > 0) {
                    probing = true;
                    void probe();
                }
                return doorAnswer !== '';
            },
        });
        assert.match(doorAnswer, /hello from the machine/i, 'the world reached the page through the published door');
        assert.match(contextOf(machine), new RegExp(`http://127\\.0\\.0\\.1:${door}`), 'the machine handed the user the URL its surface names');
        assert.equal(of(events, 'dangling').length, 0);
        assert.equal(of(events, 'store-down').length, 0);
    } finally {
        await computer.close();
    }
});

test('the user case, whole: brainstorming lands as a volume — companion included — and its server answers the world through the door', opts, async () => {
    const { drive, of, scratch } = await import('./harness.ts');
    const door = await freePort();
    const computer = await dooredJail(door);
    let doorAnswered = false;
    let probing = false;
    const probe = async () => {
        try {
            const answer = await fetch(`http://127.0.0.1:${door}/`, { signal: AbortSignal.timeout(2000) });
            doorAnswered = answer.status < 500; // the companion gates on its ?key — ANY http answer proves the server stands behind the door
        } catch {
            /* not up yet */
        } finally {
            probing = false;
        }
    };
    try {
        const { events } = await drive(Machine, {
            store: new FsStore(await scratch()),
            computer,
            policy: MARATHON,
            input:
                `get the brainstorming skill from github.com/obra/superpowers — the whole ` +
                `skills/brainstorming folder, its visual companion included. show me what it is ` +
                `before you land anything. after installing, stand the companion's server as a ` +
                `standing service on your PUBLIC jail port and give me its URL — the server ` +
                `honors BRAINSTORM_PORT and a --host flag, and your computer's surface names ` +
                `which jail port is public.`,
            lines: ['looks good, install it and stand the companion'],
            until: evts => {
                if (!probing && !doorAnswered && of(evts, 'bind').some((b: any) => b.binding?.volume)) {
                    probing = true;
                    void probe();
                }
                return doorAnswered;
            },
        });
        const landed = of(events, 'bind').filter((b: any) => b.binding?.volume);
        assert.ok(landed.length >= 1, 'the skill stood as a volume');
        for (const bind of landed) assert.match(bind.binding.blob, /^sha256:/, 'content identity — acquired, not transcribed');
        assert.ok(doorAnswered, "the companion's own server answers the world through the door");
        assert.equal(of(events, 'store-down').length, 0);
    } finally {
        await computer.close();
    }
});
