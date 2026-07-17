import test from 'node:test';
import assert from 'node:assert/strict';
import { FsStore } from '../adapters/store-fs/index.ts';

// The assembled machine, offline — the suite the stub model exists
// for (adapters/model-stub.js): compaction cycles, §2 write-back, pin rides,
// dispatch doors and resurrection as unit tests instead of paid live
// gates. Env precedes the src imports (the live-test convention): the
// stub model and the stub embedder are selected exactly the way any
// hardware is.
process.env.MODEL = 'stub';
process.env.EMBED_URL = 'stub';

const { Machine, INIT_ID } = await import('../machine/index.ts');
const { PROJECTION_ID } = await import('../machine/index.ts');
const { drive, of, scratch, lastAssistantText } = await import('./harness.ts');
const { HostComputer } = await import('../adapters/computer-host/index.ts');
const { MESSAGE, EPISODE, SPAWN, EXIT, PARK } = await import('../core/store/index.ts');
const { model } = await import('../adapters/model/index.ts');
const { openEmbedder } = await import('../adapters/embed-http/index.ts');
const embedder = await openEmbedder();

test('a thrown door lands verbally on the context — a bus error, never machine death', async () => {
    // The resolved fault path (exit null, stderr verbatim) is already
    // words; this guards the OTHER path — a door that THROWS. The
    // model must read what broke and keep its turn; the machine must
    // live to park.
    const boom = { exec: async () => { throw new Error('executor exploded'); } };
    const { machine, events } = await drive(Machine, {
        input: 'stub:exec {"command":"#!/bin/sh\\necho hi"}',
        lines: ['done'],
        computer: boom,
    });
    const context = JSON.stringify(machine.agents.get(machine.fg).m.read());
    assert.match(context, /exec faulted: executor exploded/);
    assert.equal(of(events, 'door-fault').length, 1);
    assert.ok(of(events, 'park').length >= 1, 'the machine finished its life through the normal door');
});

test('the background spawn: focus stays, the child\'s first turn answers its author (an ordinary post), and the tool shape exits', async () => {
    const { machine, events } = await drive(Machine, {
        input: 'stub:record {"name":"helper","body":"You are a quiet helper."}',
        lines: ['stub:spawn {"name":"helper","input":"dig up the answer"}', 'done'],
        until: events => of(events, 'exit').length > 0,
    });
    assert.equal(machine.fg, 1, 'the world never left the author — the tool shape moves no focus');
    const context = JSON.stringify(machine.agents.get(1).m.read());
    assert.match(context, /"meta":\{"letter":\{"via":"post","from":"agent:2","name":"answer"\}\}/, "the child's answer arrived as a letter from the child, named an answer — one pipe, no report dress");
    assert.match(context, /echo: dig up the answer/, "one copy of the child's speech landed in the author's context");
    // the OS canon: a process whose main returned exits — its own act
    const [exit] = of(events, 'exit');
    assert.equal(exit.agent, 2);
    assert.equal(exit.by, 2);
    assert.equal(machine.agents.has(2), false, 'the table holds the living only');
});

test("the spawn answer says the child's KIT — a bare head is named a leaver at the birth, a worn resident line is named the ears", async () => {
    // The kit is the machine's own measurement (§11 test 2) — the
    // author must not take the child's word for what it wears
    // (observed live: a listener recorded without a tools: head
    // claimed its ears, answered once, reaped silently, and nobody
    // heard the world until the user noticed). The spawn answer
    // states the head's facts at the one moment the cure is one kit
    // line away.
    const bare = await drive(Machine, {
        input: 'stub:record {"name":"helper","body":"You are a quiet helper."}',
        lines: ['stub:spawn {"name":"helper","input":"dig up the answer"}', 'done'],
        until: (events: any) => of(events, 'exit').length > 0,
    });
    const bareContext = JSON.stringify(bare.machine.agents.get(1).m.read());
    assert.match(bareContext, /Its head wears NO kit — the fifteen operations only/);
    assert.match(bareContext, /leaves the table by its own act/);

    const eared = await drive(Machine, {
        input: 'stub:record {"name":"listener","body":"---\\ntools:\\n  - feed/*\\n---\\nYou listen."}',
        lines: ['stub:spawn {"name":"listener","input":"stand by"}', 'done'],
        until: (events: any) => of(events, 'exit').length > 0,
    });
    const earedContext = JSON.stringify(eared.machine.agents.get(1).m.read());
    assert.match(earedContext, /Its head wears 1 kit entry: feed\/\*/);
    assert.ok(!earedContext.includes('leaves the table by its own act'), 'a worn resident line is the ears — no leaver clause rides the answer');
});

test('fire-and-collect: an OWED child answer holds its author on the table — the chain delivers, then both leave by their own act', async () => {
    // observed live: a one-shot worker spawned an analyst, ended its
    // turn, left the table by the reaping gate, and the analyst's
    // answer landed on a corpse — the pipeline dropped the result and
    // the work was redone by hand. The owed-child carrier (machine
    // #standing) holds the author parked with its ears open; the
    // child's answer is the wake; the gate re-asks at the next rest
    // and the author leaves only once nothing holds it.
    const { machine, events } = await drive(Machine, {
        input: 'stub:record {"name":"digger","body":"You dig."}',
        lines: [
            'stub:record {"name":"collector","body":"You collect."}',
            'stub:spawn {"name":"collector","input":"stub:spawn {\\"name\\":\\"digger\\",\\"input\\":\\"dig gold 4242\\"}"}',
            'done',
        ],
        until: (events: any) => of(events, 'exit').filter((e: any) => e.by === e.agent).length >= 2,
    });
    const posts = of(events, 'post');
    assert.ok(posts.some((e: any) => e.from === 3 && e.to === 2 && e.answer === true), "the grandchild's answer reached a LIVING collector — the owed answer held it");
    assert.ok(posts.some((e: any) => e.from === 2 && e.to === 1 && e.answer === true), "the collector's own answer reached its author");
    const exits = of(events, 'exit');
    assert.ok(exits.some((e: any) => e.agent === 3 && e.by === 3), 'the grandchild answered and left by its own act');
    assert.ok(exits.some((e: any) => e.agent === 2 && e.by === 2), 'the collector left by its own act — at the rest AFTER collecting, not at its first');
    const delivered = events.findIndex((e: any) => e.event === 'post' && e.from === 3 && e.to === 2);
    const collectorGone = events.findIndex((e: any) => e.event === 'exit' && e.agent === 2);
    assert.ok(delivered !== -1 && delivered < collectorGone, 'delivery precedes the departure — never the reverse');
    assert.equal(machine.agents.has(2), false, 'the table holds the living only');
    assert.equal(machine.agents.has(3), false);
});

test("the cursor law: no spawn ever moves the world's focus — every child births into the background, chains included", async () => {
    // observed live: a pipeline worker's spawn moved the world's focus
    // and the user's window silently switched to the pipeline's
    // insides — the next world line would have landed on an internal
    // agent. The door offers no focus operand at all now: the
    // foreground is the user's window, and the world alone moves it.
    const { machine, events } = await drive(Machine, {
        input: 'stub:record {"name":"digger","body":"You dig."}',
        lines: [
            'stub:record {"name":"collector","body":"You collect."}',
            'stub:spawn {"name":"collector","input":"stub:spawn {\\"name\\":\\"digger\\",\\"input\\":\\"dig quietly 7\\"}"}',
            'done',
        ],
        until: (events: any) => of(events, 'exit').filter((e: any) => e.by === e.agent).length >= 2,
    });
    assert.equal(machine.fg, 1, "the world's focus never left the user's window");
    assert.ok(of(events, 'spawn').some((e: any) => e.agent === 3 && e.by === 2), 'the grandchild was born background like every spawn');
    assert.ok(of(events, 'post').some((e: any) => e.from === 3 && e.to === 2 && e.answer === true), 'the tool-shape child answered its author as any background child does');
});

test('detach declares a standing life: the child survives its first answer parked, stands across the power boundary, and ends by kill alone', async () => {
    // the daemon whose only ears are posts and schedules: without the
    // declaration it would answer once and leave (the twin tests above);
    // with detach:true the declaration itself is the standing reason
    // (§17) — a birth fact, so a reboot re-stands it as what it is.
    const store = await scratch();
    const first = await drive(Machine, {
        store: new FsStore(store),
        input: 'stub:record {"name":"keeper","body":"You keep state."}',
        lines: ['stub:spawn {"name":"keeper","input":"hold the ledger","detach":true}', 'done'],
        until: (events: any) => of(events, 'post').some((e: any) => e.from === 2 && e.answer === true) && of(events, 'park').some((e: any) => e.agent === 2),
    });
    assert.ok(of(first.events, 'exit').every((e: any) => e.agent !== 2), 'the detached child never reaped itself');
    assert.equal(first.machine.agents.has(2), true, 'it parks on the table past its answer');
    const spawnRecord = JSON.stringify(first.machine.agents.get(1).m.read());
    assert.match(spawnRecord, /It is DETACHED: past its answer it parks between wakes and stands until kill\(2\)/, 'the answer teaches the declared life and names the id');

    // the power boundary: the declaration is a birth fact — the
    // resurrected life still stands
    const second: any = new Machine({
        model: first.machine.model ?? undefined,
        embedder: first.machine.embedder ?? undefined,
        store: new FsStore(store),
        sink: () => {},
        policy: { PREEMPT: false, BOOT_RESIDENTS: 0 },
        on: () => {},
    } as any);
    await second.restore();
    assert.equal(second.agents.has(2), true, 'the detached life rose again');
    assert.equal(second.agents.get(2).detached, true, 'as what it is — the declaration survived the plug');
    second.port.close();
    await second.run(null);
});

test("the turn's account: a profile event at the rest says where the wall-clock went — the model, the riders, each door by name", async () => {
    // the slow-answer question answers itself off one log line (§7:
    // the machine answers for its own state) — model latency, the pin
    // rider, and every door's own ms, summed from the first owed
    // burst to the rest; glass only, never journaled.
    const { events } = await drive(Machine, {
        computer: new HostComputer(),
        input: 'stub:exec {"command":"echo profiled"}',
        lines: ['done'],
    });
    const profiles = of(events, 'profile');
    assert.ok(profiles.length >= 1, 'a completed computation says its account at the rest');
    const [turn] = profiles;
    assert.equal(turn.agent, 1);
    assert.ok(turn.bursts >= 2, 'the ask and the answer are two bursts');
    assert.ok(turn.ms >= turn.model_ms, 'the wall holds the model time');
    assert.ok(turn.doors && turn.doors.exec >= 0, 'the door is named with its own ms');
    assert.equal(turn.doors_ms, Object.values(turn.doors).reduce((sum: any, ms: any) => sum + ms, 0));
});

test('the media scent at the spawn: an input naming a media file path draws the note — a path is bytes for tools, never a picture for eyes', async () => {
    // observed live: a photo path posted to an analyst child, and four
    // blind estimates before the blob plane was found — the cure is
    // one record away and the note says it at the act.
    const { machine } = await drive(Machine, {
        input: 'stub:record {"name":"analyst","body":"You look at food."}',
        lines: ['stub:spawn {"name":"analyst","input":"meal: lunch\\nphoto_path: /work/home/photos/plate.jpg"}', 'done'],
        until: (events: any) => of(events, 'exit').length > 0,
    });
    const context = JSON.stringify(machine.agents.get(1).m.read());
    assert.match(context, /the input names a media file path — a path hands a sibling bytes for its TOOLS, never a picture for its EYES/);
    assert.match(context, /to make it SEE, record\(<name>, file:.*say that NAME in the input/);
});

test("the lease's wake: the world's focus pins a finished worker; the focus moving away nudges the gate and the worker leaves by itself", async () => {
    // observed live: a curiosity click on the rail kept an answered
    // child on the table forever (a parked agent with no coming mail
    // never rests again), and the desk later hand-killed it with an
    // invented story. Dropping a hold nudges the held.
    const events: any[] = [];
    let spawned = false;
    let clicked = false;
    const machine: any = new Machine({
        model,
        embedder,
        sink: () => {},
        policy: { COMPACT_THRESHOLD: 4000, CONTEXT_WINDOW: 12000, PREEMPT: false, BOOT_RESIDENTS: 0 },
        on: (event: any, d: any) => {
            events.push({ event, ...d });
            if (event === 'park' && d.agent === 1 && !spawned) {
                spawned = true;
                machine.port.put('stub:spawn {"name":"helper","input":"dig up the answer"}');
            }
            // the world's curiosity click — synchronous at the answer's
            // delivery, so it lands BEFORE the child's reaping gate
            if (event === 'post' && d.from === 2 && d.answer === true && !clicked) {
                clicked = true;
                machine.focus(2);
            }
            // the pinned child parks; the world clicks back — its last hold drops
            if (event === 'park' && d.agent === 2 && clicked && machine.fg === 2) machine.focus(1);
            if (event === 'exit' && d.agent === 2) machine.port.close();
        },
    });
    await machine.restore();
    const guard = setTimeout(() => machine.port.close(), 8000);
    (guard as any).unref?.();
    await machine.run('stub:record {"name":"helper","body":"You are a quiet helper."}');
    clearTimeout(guard);
    const exit = of(events, 'exit').find((e: any) => e.agent === 2);
    assert.ok(exit !== undefined && exit.by === 2, 'the worker left by its OWN act once the focus moved away — no hand-kill');
    assert.equal(machine.agents.has(2), false, 'the table holds the living only');
});

test('the schedule floor splits time from events: a seconds ask and a sub-floor refusal both redirect to the VOICE', async () => {
    // observed live: the floor refusal offered no cure and the model
    // shipped a thirty-minute poll as the product's core loop — the
    // redirect names the event's true shape at the exact wrong turn.
    const seconds = await drive(Machine, {
        scheduler: {
            list: () => [],
            add: async () => {
                throw new Error("schedule: every must be like '30m', '2h', '1d'");
            },
        },
        input: 'stub:schedule {"text":"check the drop folder","every":"30s"}',
        lines: ['done'],
    });
    const secondsContext = JSON.stringify(seconds.machine.agents.get(1).m.read());
    assert.match(secondsContext, /a sub-minute beat is an EVENT, not a schedule/);
    assert.match(secondsContext, /ears: trigger wakes on it instantly/);

    const floored = await drive(Machine, {
        scheduler: { list: () => [], add: async () => null },
        input: 'stub:schedule {"text":"check the drop folder","every":"30m"}',
        lines: ['done'],
    });
    const flooredContext = JSON.stringify(floored.machine.agents.get(1).m.read());
    assert.match(flooredContext, /A beat DENSER than the floor is not a schedule — it is an EVENT/);
});

test("the desk note: the foreground's own prompt growing EARS draws the law at the act — a same-kit re-record stays silent", async () => {
    // observed live, twice: the companion wired a pipeline's service
    // into its own head (new kit ears on init) and became plumbing —
    // the note fires exactly when the foreground's own prompt grows a
    // resident line its prior version did not wear.
    const { machine } = await drive(Machine, {
        input: 'stub:record {"name":"init","body":"---\\ntools:\\n  - tracker/*\\n---\\nYou are the boot agent."}',
        lines: [
            // the same ears again — no growth, no note
            'stub:record {"name":"init","body":"---\\ntools:\\n  - tracker/*\\n---\\nYou are the boot agent, v3."}',
            'done',
        ],
    });
    const context = JSON.stringify(machine.agents.get(machine.fg).m.read());
    const notes = context.split('just grew ears (tracker)').length - 1;
    assert.equal(notes, 1, 'the growth notes once — the act that added the ears, never the re-record that kept them');
    assert.match(context, /a service's ears belong on a purpose-born listener/);
});

test('the brace scent: sh does not expand {a,b} — the note rides the unquoted group and stays silent on quotes, ${VAR} and find {}', async () => {
    // observed live, twice: mkdir -p ~/x/{a,b,c} under /bin/sh made a
    // directory literally named "{a,b,c}", and the agent found it only
    // by ls — the note names the shell's own fact at the call.
    const { machine } = await drive(Machine, {
        computer: new HostComputer(),
        input: 'stub:exec {"command":"echo x/{a,b}"}',
        lines: [
            'stub:exec {"command":"awk \'{print $1,$2}\' /dev/null; echo \\"{\\\\\\"a\\\\\\":1,\\\\\\"b\\\\\\":2}\\"; echo ${HOME}; find /tmp -maxdepth 0 -name none {} 2>/dev/null; true"}',
            'done',
        ],
    });
    const context = JSON.stringify(machine.agents.get(machine.fg).m.read());
    const notes = context.split('sh does NOT expand').length - 1;
    assert.equal(notes, 1, 'exactly the unquoted comma group draws the note — quotes, ${VAR} and bare {} stay silent');
});

test('the unit scent at the fuse: a timeout asked under a second that FIRED is named as milliseconds', async () => {
    // observed live: exec(sleep 30, timeout: 35) — thirty-five meant
    // seconds, the schema means ms, the fuse fired at once and the
    // model read a broken door; the note names the unit at the one
    // moment the mistake is visible.
    const { machine } = await drive(Machine, {
        computer: new HostComputer(),
        input: 'stub:exec {"command":"sleep 2","timeout":35}',
        lines: ['done'],
    });
    const context = JSON.stringify(machine.agents.get(machine.fg).m.read());
    assert.match(context, /timeout rides in MILLISECONDS — you asked for 35 ms/);
});

test('a background child that stands a scheduled intent does NOT auto-exit — the reaping gate reads the scheduler live, never a cached flag', async () => {
    // The scheduler is the ONE source of "who holds an intent". A stub
    // reports agent 2 still standing; the reaping gate (machine #standing)
    // asks it live, so the child parks instead of exiting. A cached
    // mirror flag would go stale — a one-shot self-retiring INSIDE the
    // scheduler would leave it stuck true and strand a finished child
    // forever; the twin test above (no standing state) proves the same
    // child DOES exit — so this isolates the scheduler arm of the gate.
    const intents: any[] = [{ id: 'x', by: 2, text: 'later', every: '1h' }];
    const scheduler = { list: () => intents };
    const { machine, events } = await drive(Machine, {
        input: 'stub:record {"name":"helper","body":"You are a quiet helper."}',
        lines: ['stub:spawn {"name":"helper","input":"dig up the answer"}'],
        scheduler,
        policy: { BURSTS: 12 },
        // hold the world open until the child has REACHED its reaping
        // decision — it either parks (kept alive) or exits (reaped)
        until: events => of(events, 'park').some((e: any) => e.agent === 2) || of(events, 'exit').some((e: any) => e.agent === 2),
    });
    assert.equal(of(events, 'exit').filter((e: any) => e.agent === 2).length, 0, 'the standing intent held the child — no auto-exit');
    assert.equal(machine.agents.has(2), true, 'the child is parked in the table, not reaped');
});

test('the registry rides the PATH: a recorded tool runs by NAME; mount lands records in mnt/, and a version pin materializes THAT version', async () => {
    const { machine } = await drive(Machine, {
        computer: new HostComputer(),
        input: 'stub:record {"name":"greet","body":"#!/bin/sh\\necho greetings from the registry"}',
        lines: [
            // the installed-software law: the computer's shell finds the
            // recorded tool by bare name — no door dialect required
            'stub:exec {"command":"greet"}',
            'stub:record {"name":"notes","body":"the plan: mount everything"}',
            // a second record advances notes to v2 — the ratchet keeps v1
            'stub:record {"name":"notes","body":"the plan changed"}',
            // bare name mounts the LATEST (v2); uppercased so the CAT OUTPUT
            // is a string no record input carries — proof the file was read
            'stub:exec {"command":"cat mnt/notes | tr a-z A-Z","mount":["notes"]}',
            // a PIN mounts the OLD version's bytes, at the literal name@vN —
            // same uppercase trick proves it is v1's content, not the latest
            "stub:exec {\"command\":\"cat 'mnt/notes@v1' | tr a-z A-Z\",\"mount\":[\"notes@v1\"]}",
            // an unknown name still refuses; a known name at an unknown
            // version refuses PRECISELY, naming the name that does exist
            'stub:exec {"command":"true","mount":["ghost"]}',
            'stub:exec {"command":"true","mount":["greet@v9"]}',
            'done',
        ],
    });
    const context = JSON.stringify(machine.agents.get(machine.fg).m.read());
    assert.match(context, /greetings from the registry/);
    assert.match(context, /THE PLAN CHANGED/); // mnt/notes read the LATEST (v2), catted and uppercased
    assert.match(context, /THE PLAN: MOUNT EVERYTHING/); // mnt/notes@v1 read the PIN (v1's bytes), not v2 — the ratchet held
    assert.match(context, /mount refused: nothing recorded under/); // ghost
    assert.match(context, /greet has no version 9/); // precise pin refusal
});

const drain = async (store: any) => {
    const records = [];
    for await (const record of store.replay()) records.push(record);
    return records;
};

test('the machine lives offline: input answered, the WAL written in order', async () => {
    const path = await scratch();
    const { machine } = await drive(Machine, { input: 'hello machine', store: new FsStore(path) });
    assert.match(lastAssistantText(machine), /echo: hello machine/);
    const kinds = (await drain(new FsStore(path))).map(record => record.kind);
    assert.equal(kinds[0], SPAWN); // birth precedes the first word
    assert.ok(kinds.includes(MESSAGE));
    assert.equal(kinds[kinds.length - 1], PARK); // shutdown parks coordinates
});

test('the compaction cycle: values survive into the seed, EPISODE is a keyed cursor', async () => {
    const path = await scratch();
    const { machine, events } = await drive(Machine, {
        input: 'remember: the staging port is 7343',
        lines: ['stub:pad 200', 'stub:pad 200', 'done?'],
        policy: { COMPACT_THRESHOLD: 150, BURSTS: 10 },
        store: new FsStore(path),
    });
    assert.ok(of(events, 'begin').length >= 1, 'a compaction committed');
    const context = machine.agents.get(machine.fg).m.read();
    const seed = context.find((message: any) => message.role === 'assistant' && String(message.content).includes('stub notes'));
    assert.ok(seed, 'the seed stands in the context');
    assert.match(String(seed.content), /7343/); // the projection carried the value
    // §6: the seed is the model's words ALONE — the machine writes no
    // suffix into it (a provenance suffix in the seed breeds a mimicry
    // cascade);
    // provenance is META on the message (CANON §8), not prose.
    assert.doesNotMatch(String(seed.content), /committed whole to memory/);
    assert.equal(seed.meta?.note?.kind, 'seed');
    assert.equal(typeof seed.meta?.note?.episode, 'number');
    const episode = (await drain(new FsStore(path))).find(record => record.kind === EPISODE);
    assert.equal(episode.skill, PROJECTION_ID); // the declared derivation key (CANON §4)
    assert.equal(episode.model, 'stub');
    assert.ok(Array.isArray(episode.window) && episode.window.length > 0);
    assert.equal(episode.episode, undefined); // a cursor, not a copy (CANON §8)
});

test('§2 write-back: an empty projection retries once, then buries loudly', async () => {
    const { machine, events } = await drive(Machine, {
        input: 'this stretch contains stub-empty-projection and will project empty',
        lines: ['stub:pad 200', 'stub:pad 200', 'done?'],
        policy: { COMPACT_THRESHOLD: 150, BURSTS: 10 },
    });
    assert.ok(of(events, 'recompact').length >= 1, 'the retry fired');
    // The loss is SAID through the machine's own channel (§6): no
    // tombstone message is fabricated in the model's role — the window
    // just moves, and the crossing note rides the next bare world line
    // as an ephemeral rider. Whether the note has already ridden or
    // still stands armed is the background projection's timing — §2 asks
    // that the loss be said, not where the saying currently lives.
    const said =
        of(events, 'crossing').some((event: any) => event.kind === 'empty') ||
        machine.agents.get(machine.fg).crossing?.notes.some((note: any) => note.kind === 'empty');
    assert.ok(said, 'the crossing note names the loss — ridden or armed');
    // And the seed slot holds the model's words or nothing: no machine
    // prose stands in the window or in memory wearing the assistant tag.
    const context = machine.agents.get(machine.fg).m.read();
    const committed = machine.memory.list().flatMap((entry: any) => machine.memory.read(entry.n) ?? []);
    assert.ok(![...context, ...committed].some((message: any) => String(message.content).includes('compacted without notes')));
});

test('the pin fold: a hit rides on similar input, a miss speaks and carries the index', async () => {
    // The stub embedder is a trigram bag — sparse texts keep the
    // geometry honest: banana-space and z-space share no bucket, so the
    // hit and the miss are certainties, not luck.
    const { events } = await drive(Machine, {
        input: `remember the banana: ${'banana banana bananas '.repeat(40)}`,
        lines: [
            'acknowledged, carry on', // one boundary for the background compaction to ripen
            'where are all the bananas kept, banana banana?', // near the compacted stretch -> hit
            'zzzz zzzzz zzzzzz', // no shared trigram -> miss, with the table of contents
            'done',
        ],
        policy: { COMPACT_THRESHOLD: 100, BURSTS: 12 },
    });
    assert.ok(of(events, 'begin').length >= 1, 'memory holds an episode');
    assert.ok(of(events, 'pin').length >= 1, 'the pin rode');
    assert.ok(of(events, 'pin-miss').length >= 1, 'the miss spoke');
});

test('the pin never serves an echoed pin note back — exhaust, not a scent', async () => {
    // The cascade this closes: a model echoes the ephemeral rider as
    // its answer, the echo compacts into an episode, the pin serves it
    // back, the model echoes again.
    const { pin } = await import('../machine/index.ts');
    const echo = '[memory — the 3 nearest compacted line(s) of 9 episode(s), newest first:]\n— episode 4 (sim 0.77): banana banana';
    const episode = [
        { role: 'assistant', content: echo },
        { role: 'user', content: 'the bananas are kept in the cellar' },
    ];
    const ctx = {
        embedder: { embed: async () => [1, 0] },
        memory: {
            count: 1,
            near: async () => [
                { n: 1, message: 1, score: 0.9 },
                { n: 1, message: 2, score: 0.8 },
            ],
            read: () => episode,
            gaps: () => [], // the open form: pin's embedder contact triggers the repair pass
        },
        meter: { clip: (text: any) => text },
        on: () => {},
        journal: () => {},
        down: () => false,
        repairing: false,
    };
    const agent = { id: 1, pinFlight: null, m: { read: () => [{ role: 'user', content: 'where are the bananas kept?' }] } };
    const rider = await pin(ctx as any, agent); // a partial test double — the slice type wants the real Memory
    assert.ok(rider !== null, 'the pin still rides — the live line beside the echo');
    assert.ok(rider.includes('the bananas are kept in the cellar'), 'the genuine line is the scent');
    assert.ok(!rider.includes('— episode 4 (sim 0.77)'), 'the echoed note never rides');
});

test('the secret sentry: a credential in the incoming line rides a warning; clean lines ride nothing', async () => {
    const { sentry } = await import('../machine/index.ts');
    const events: any[] = [];
    const ctx = { on: (event: any, data: any) => events.push({ event, ...data }) };
    const agentOf = (text: any) => ({ id: 1, m: { read: () => [{ role: 'user', content: text }] } });
    const note = sentry(ctx, agentOf('here is the key: TAVILY_API_KEY=tvly-dev-EXAMPLEexampleEXAMPLEexample1234'));
    assert.ok(note !== null, 'the sentry fired');
    assert.match(note, /looks like it carries a credential/);
    assert.match(note, /never repeat or quote the value/);
    assert.ok(!note.includes('tvly-dev'), 'the note itself never carries the value');
    assert.ok(events.some(e => e.event === 'sentry' && e.agent === 1));
    assert.equal(sentry(ctx, agentOf('how does compaction work?')), null); // prose rides nothing
    // a tool_result boundary carries no new world line — the sentry stays silent
    const mid = { id: 1, m: { read: () => [{ role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'API_KEY=abcdefghijkl' }] }] } };
    assert.equal(sentry(ctx, mid), null);
    // the model's own burst is not world input
    const own = { id: 1, m: { read: () => [{ role: 'assistant', content: 'token: ghp_AbCdEfGhIjKlMnOp1234' }] } };
    assert.equal(sentry(ctx, own), null);
});

test('the sentry rides the drive loop: a pasted key fires the event at the boundary', async () => {
    const { events } = await drive(Machine, {
        input: 'build a search tool. TAVILY_API_KEY=tvly-dev-EXAMPLEexampleEXAMPLEexample1234',
        lines: ['done'],
        policy: { BURSTS: 6 },
    });
    assert.ok(of(events, 'sentry').length >= 1, 'the sentry fired on the incoming line');
});

test('dispatch offline: record -> lookup roundtrip through the doors', async () => {
    const { machine, events } = await drive(Machine, {
        input: 'stub:record {"name":"note","body":"the word is crane"}',
        lines: ['stub:lookup {"name":"note"}', 'thanks'],
        policy: { BURSTS: 10 },
    });
    assert.ok(of(events, 'bind').length >= 1, 'the record landed');
    assert.ok(of(events, 'load').length >= 1, 'the lookup answered');
    const context = machine.agents.get(machine.fg).m.read();
    const text = JSON.stringify(context);
    assert.match(text, /recorded note@v1/);
    assert.match(text, /the word is crane/);
    assert.equal(machine.registry.lookup('note').version, 1);
});

test('the op channel: ONE raw fact per tool_use/tool_result pair — refusals and letters included', async () => {
    // The chat's SSOT (machine/crossing.ts): every tool_use/tool_result pair
    // — a door the model crossed OR a letter the world landed (letter) — speaks
    // exactly one 'op' event, carried RAW: the tool's name, the ask's input,
    // the result content. No per-door parsing and no letter branch; a refused
    // ask is a pair like any and speaks too. The look back replays the shape.
    const { events } = await drive(Machine, {
        input: 'stub:record {"name":"note","body":"the word is crane"}',
        lines: [
            'stub:lookup {"name":"note"}',
            'stub:lookup {"name":"ghost"}', // refused: no such record — still a pair, still an op fact
            'stub:spawn {"name":"note","input":"dig"}',
            'done',
        ],
        policy: { BURSTS: 10 },
    });
    const ops = of(events, 'op');
    // every op fact is { event, agent, name, input, content } plus two
    // machine-stamped annotations beside the raw pair — nothing parsed:
    // a letter carries its trust (the machine's trustOf over `via`), so
    // a window can mark an external delivery without re-deciding what
    // external means; a model-crossed door carries its ms (the turn's
    // account, §7), so a slow answer names its slow door.
    for (const o of ops)
        assert.deepEqual(
            Object.keys(o).sort(),
            o.name === 'letter' ? ['agent', 'content', 'event', 'input', 'name', 'trust'] : ['agent', 'content', 'event', 'input', 'ms', 'name'],
        );
    // the doors the model crossed — including the REFUSED lookup: no curation
    const names = ops.map((o: any) => o.name);
    assert.ok(names.includes('record') && names.includes('spawn'));
    assert.equal(names.filter((n: any) => n === 'lookup').length, 2, 'the refused lookup speaks too');
    // the content rides RAW — whatever the door said, verbatim
    assert.ok(ops.some((o: any) => o.name === 'record' && o.content.includes('recorded note@v1')));
    assert.ok(ops.some((o: any) => o.name === 'lookup' && o.content.includes('nothing recorded under "ghost"')));
    // the child's answer posts back as a LETTER — the letter door, the SAME 'op'
    // channel, the SAME raw shape: no separate "mail" kind — and its trust is
    // 'peer' (a sibling's post), stamped by via, not by the sender
    assert.ok(ops.some((o: any) => o.name === 'letter' && o.input?.via === 'post' && o.trust === 'peer'));
});

test('resurrection offline: a second machine wakes the context from the archive', async () => {
    const path = await scratch();
    await drive(Machine, { input: 'carry the number 6121 across the power boundary', store: new FsStore(path) });
    const second = new Machine({ store: new FsStore(path), policy: {} });
    const { agents } = await second.restore();
    assert.equal(agents, 1);
    const context = second.agents.get(second.fg).m.read();
    assert.match(JSON.stringify(context), /6121/);
});

test('identities: the stub run is keyed and honest about itself', () => {
    assert.match(INIT_ID, /^init\/\d+$/);
    assert.match(PROJECTION_ID, /^compact\/\d+$/);
});

test('foreign-space addresses never serve: a different embedder id degrades to unaddressed', async () => {
    const path = await scratch();
    const store = new FsStore(path);
    await store.append({ kind: 'spawn', agent: 1, system: 'init', episode: 1 });
    await store.append({ kind: 'message', agent: 1, seq: 1, role: 'user', content: 'the fact' });
    await store.append({ kind: 'message', agent: 1, seq: 2, role: 'assistant', content: 'seed' });
    await store.append({
        kind: 'episode', n: 1, by: 1, seqs: [1], addresses: [[1, 0]], window: [2],
        skill: 'compact/1', model: 'stub', embedder: 'some-other-model/9',
    });
    const { openEmbedder } = await import('../adapters/embed-http/index.ts');
    const events: any[] = [];
    const second = new Machine({
        store: new FsStore(path),
        embedder: await openEmbedder(),
        policy: {},
        on: (event, d) => events.push({ event, ...d }),
    });
    await second.restore();
    assert.ok(events.some(e => e.event === 'foreign-addresses' && e.embedder === 'some-other-model/9'));
    assert.equal(second.memory.nearest([1, 0]), null); // unaddressed: invisible to meaning search
    assert.equal(second.memory.read(1)[0].content, 'the fact'); // still readable — nothing lost
});

test('the post door: mail between siblings, dead letters said', async () => {
    const { machine } = await drive(Machine, {
        input: 'stub:post {"agent":2,"text":"hello sibling"}', // agent 2 exists: the window spawns it below? no — dead letter first
        lines: ['stub:post {"agent":99,"text":"to nobody"}', 'done'],
        policy: { BURSTS: 10 },
    });
    const context = JSON.stringify(machine.agents.get(machine.fg).m.read());
    assert.match(context, /post failed: no agent 2/); // nobody was there yet
    assert.match(context, /post failed: no agent 99/); // dead letters are said
    // now with a real sibling: the window births one, agent 1 posts to it
    const agent = await machine.spawn('init', 'you have mail coming');
    assert.ok(agent > 1);
});

test('the /machine view answers sizes, identities and walls', async () => {
    const { machine } = await drive(Machine, {
        input: 'stub:lookup {"name":"/machine"}',
        lines: ['done'],
        policy: { BURSTS: 8 },
    });
    const context = JSON.stringify(machine.agents.get(machine.fg).m.read());
    assert.match(context, /the context map:/);
    assert.match(context, /model\s+stub/);
    // the device manager's line: the model's declared senses ride
    // beside its id — unsaid abilities get guessed wrong (a
    // vision-capable model deciding "I am text-only" was the observed
    // live shape); the clause names the mechanism at the fact
    assert.match(context, /senses: text \+ vision — an image brought into view \(record\(file:\), lookup\) is SEEN by this model/);
    assert.match(context, /embedder\s+trigram-stub\/1/);
    assert.match(context, /meter\s+chars4-estimate\/1/);
});

test('the welcome skill stands from cold boot and lookup fetches its house rules', async () => {
    const { machine } = await drive(Machine, {
        input: 'stub:lookup {"name":"welcome-skill"}',
        lines: ['done'],
        policy: { BURSTS: 8 },
    });
    // it binds like the other boot texts (seq null), so lookup resolves it
    assert.equal(machine.registry.lookup('welcome-skill').version, 1);
    const context = JSON.stringify(machine.agents.get(machine.fg).m.read());
    assert.match(context, /House rules and orientation/);
    assert.match(context, /LOOK AROUND IN ONE CALL/); // it points at /machine
    assert.match(context, /MEMORY IS BY SIZE, NOT BY THE CLOCK/); // the compaction misconception, corrected
});

test('the fleet skill stands from cold boot and lookup fetches the composition patterns', async () => {
    const { machine } = await drive(Machine, {
        input: 'stub:lookup {"name":"fleet-skill"}',
        lines: ['done'],
        policy: { BURSTS: 8 },
    });
    assert.equal(machine.registry.lookup('fleet-skill').version, 1);
    const context = JSON.stringify(machine.agents.get(machine.fg).m.read());
    assert.match(context, /A FLEET is many agents run as one organization/);
    assert.match(context, /THE TWO RUN SHAPES/); // run-and-answer vs the detached worker
    assert.match(context, /FAN-OUT \+ JUDGE/); // the patterns, by name
    assert.match(context, /replicas wearing ONE resident all hear EVERY/); // the sharding caveat — broadcast is mechanics, splitting is protocol
});

test('the /machine view names the keyring — names only, never values', async () => {
    const { keyring } = await import('../core/secret/index.ts');
    const { machine } = await drive(Machine, {
        input: 'stub:lookup {"name":"/machine"}',
        lines: ['done'],
        policy: { BURSTS: 8 },
        computer: new HostComputer({ secrets: keyring({ TAVILY_API_KEY: 'tvly-dev-never-shown' }) }),
    });
    const context = JSON.stringify(machine.agents.get(machine.fg).m.read());
    assert.match(context, /keyring\s+TAVILY_API_KEY/);
    assert.match(context, /rides every call's env/);
    assert.ok(!context.includes('tvly-dev-never-shown'), 'the value never enters the conversation');
    // keyringless: the line still teaches the channel exists
    const bare = await drive(Machine, {
        input: 'stub:lookup {"name":"/machine"}',
        lines: ['done'],
        policy: { BURSTS: 8 },
        computer: new HostComputer(),
    });
    const plain = JSON.stringify(bare.machine.agents.get(bare.machine.fg).m.read());
    assert.match(plain, /keyring\s+empty — the operator provisions named secrets/);
});

test('the record door smells a credential and says the honest fact — a note, never a wall', async () => {
    const { machine } = await drive(Machine, {
        input: 'stub:record {"name":"tavily-key","body":"TAVILY_API_KEY=tvly-dev-EXAMPLEexampleEXAMPLEexample1234"}',
        lines: ['done'],
        policy: { BURSTS: 8 },
    });
    const context = JSON.stringify(machine.agents.get(machine.fg).m.read());
    assert.match(context, /recorded tavily-key@v1/); // the record LANDED — a note, not a refusal
    assert.match(context, /looks like it carries a credential/);
    // the EVIDENCE, masked to a glance: the note names WHAT matched so
    // a false alarm verifies in one look, and never leaks past 4 chars
    assert.match(context, /matched TAVILY_API_KEY=\\"tvly…\\", masked/);
    assert.ok(!context.includes('tvly-dev-EXAMPLEexampleEXAMPLEexample1234\\", masked'), 'the note itself never quotes the value whole');
    assert.match(context, /operator keyring/);
    assert.equal(machine.registry.lookup('tavily-key').version, 1);
    // an honest body records without the sermon
    const clean = await drive(Machine, {
        input: 'stub:record {"name":"note","body":"the compaction threshold is 4000"}',
        lines: ['done'],
        policy: { BURSTS: 8 },
    });
    const plain = JSON.stringify(clean.machine.agents.get(clean.machine.fg).m.read());
    assert.ok(!plain.includes('looks like it carries a credential'));
});

test('adoption: the same stretch at new coordinates compacts at cost zero — the daily task economy', async () => {
    // A continued conversation never repeats a span (the context
    // accumulates); adoption's domain is FRESH contexts over a shared
    // archive — a daily task re-living yesterday's input as a sibling.
    const { openSession } = await import('../actors/index.ts');
    const { openEmbedder } = await import('../adapters/embed-http/index.ts');
    const { model } = await import('../adapters/model/index.ts');
    const path = await scratch();
    const digest = `produce the daily digest: ${'item item items '.repeat(60)}`; // fat enough to compact alone
    const day = async () => {
        const events: any[] = [];
        const session = openSession({
            model,
            embedder: await openEmbedder(),
            store: new FsStore(path),
            policy: { COMPACT_THRESHOLD: 150, BURSTS: 10 },
            on: (event, d) => events.push({ event, ...d }),
        });
        const agent = await session.spawn('init', digest);
        await session.send('good, carry on'); // one more boundary: the background compaction ripens
        const t0 = Date.now();
        while (!events.some(e => e.event === 'begin' && e.agent === agent) && Date.now() - t0 < 5000) {
            await new Promise(r => setTimeout(r, 50));
        }
        await session.close();
        return events;
    };
    const one = await day();
    assert.ok(one.some(e => e.event === 'begin'), 'day one compacted');
    assert.ok(!one.some(e => e.event === 'compact-adopted'), 'day one paid for its projection');
    const two = await day();
    assert.ok(two.some(e => e.event === 'compact-adopted'), "yesterday's seed served today's identical span");
});

test('death survives the power boundary: an exited agent never wakes, its trajectory stays', async () => {
    const path = await scratch();
    const { events } = await drive(Machine, {
        input: 'stub:record {"name":"helper","body":"You are a quiet helper."}',
        lines: ['stub:spawn {"name":"helper","input":"dig the fact 7343"}', 'done'],
        store: new FsStore(path),
        until: events => of(events, 'exit').length > 0,
    });
    assert.equal(of(events, 'exit')[0].agent, 2);
    const kinds = (await drain(new FsStore(path))).map(record => record.kind);
    assert.ok(kinds.includes(EXIT), 'the death is on the journal');
    assert.ok(kinds.indexOf(EXIT) < kinds.lastIndexOf(PARK), 'the exit precedes the shutdown parks');
    // the second life: the author wakes, the dead child does not — and
    // the child's messages are still on the WAL (the trajectory is forever)
    const { machine: reborn } = await drive(Machine, { input: 'back again', store: new FsStore(path) });
    assert.ok(reborn.agents.has(1), 'the author woke');
    assert.equal(reborn.agents.has(2), false, 'the dead stay dead');
    const journal = JSON.stringify(await drain(new FsStore(path)));
    assert.match(journal, /dig the fact 7343/, "death is control-plane: the child's lines stay on the journal");
});

test('the kill door: a daemon sibling dies by a sibling hand; the focused agent refuses the model', async () => {
    const path = await scratch();
    const { machine, events } = await drive(Machine, {
        input: 'stub:record {"name":"helper","body":"You are a quiet helper."}',
        lines: [
            // the child subscribes: a daemon — the tool shape's auto-exit steps aside
            'stub:spawn {"name":"helper","input":"stub:subscribe {\\"query\\":\\"updates\\"}"}',
            // the author ends it by hand
            'stub:kill {"agent":2}',
            'done',
        ],
        store: new FsStore(path),
        until: events => of(events, 'exit').length > 0,
    });
    const [exit] = of(events, 'exit');
    assert.equal(exit.agent, 2);
    assert.equal(exit.by, 1, "a sibling's hand, named");
    assert.equal(machine.agents.has(2), false);
    const author = JSON.stringify(machine.agents.get(1).m.read());
    assert.match(author, /"meta":\{"letter":\{"via":"post","from":"agent:2","name":"answer"\}\}/, "the daemon child's answer arrived as an ordinary post, named an answer");
    assert.match(author, /killed agent 2/);

    // the focused agent is the world's window: a child may not close it
    const second = await drive(Machine, {
        input: 'stub:record {"name":"helper","body":"You are a quiet helper."}',
        lines: ['stub:spawn {"name":"helper","input":"stub:kill {\\"agent\\":1}"}', 'done'],
        until: events => of(events, 'exit').length > 0,
    });
    assert.ok(second.machine.agents.has(1), 'the foreground lives');
    const context = JSON.stringify(second.machine.agents.get(1).m.read());
    assert.doesNotMatch(context, /\[exiting/);
    assert.equal(of(second.events, 'exit').length, 1, 'the refused killer still exited by its own act afterwards');
});

test('the kill walls: the last agent never dies; the world may kill even the focused one — focus falls back', async () => {
    const { machine } = await drive(Machine, {
        input: 'stub:record {"name":"helper","body":"You are a quiet helper."}',
        lines: ['stub:spawn {"name":"helper","input":"stub:subscribe {\\"query\\":\\"updates\\"}"}', 'done'],
        until: events => of(events, 'park').some((e: any) => e.agent === 2),
    });
    assert.equal(machine.agents.size, 2);
    assert.equal(machine.fg, 1);
    // the world closes what it watches: focus falls back to the oldest live
    assert.equal(machine.kill(1, 0), true);
    assert.equal(machine.fg, 2, 'the terminal returned to the survivor');
    // the last context never dies — machines are closed, not emptied
    assert.equal(machine.kill(2, 0), false);
    assert.ok(machine.agents.has(2));
});

test('self-exit through the door: kill on your own agent ends the life at that boundary', async () => {
    const path = await scratch();
    const { machine, events } = await drive(Machine, {
        input: 'stub:record {"name":"helper","body":"You are a quiet helper."}',
        lines: ['stub:spawn {"name":"helper","input":"stub:kill {\\"agent\\":2}"}', 'done'],
        store: new FsStore(path),
        until: events => of(events, 'exit').length > 0,
    });
    const [exit] = of(events, 'exit');
    assert.deepEqual({ agent: exit.agent, by: exit.by }, { agent: 2, by: 2 });
    assert.equal(machine.agents.has(2), false);
    const journal = JSON.stringify(await drain(new FsStore(path)));
    assert.match(journal, /\[exiting — this life ends at this boundary/, 'the last word landed on the trajectory (§5)');
});

test('the table wall: AGENTS caps births — the door says it, the mechanism holds it for every hand', async () => {
    const { machine, events } = await drive(Machine, {
        policy: { AGENTS: 2 },
        input: 'stub:record {"name":"helper","body":"You are a quiet helper."}',
        lines: [
            // the first child subscribes and stands — the table is full at 2
            'stub:spawn {"name":"helper","input":"stub:subscribe {\\"query\\":\\"updates\\"}"}',
            'stub:spawn {"name":"helper","input":"never born"}',
            'done',
        ],
        until: events => of(events, 'op').some((e: any) => e.name === 'spawn' && /the agent table is full/.test(String(e.content))),
    });
    assert.equal(machine.agents.size, 2, 'the third birth never happened');
    const refusal = of(events, 'op').find((e: any) => e.name === 'spawn' && /refused/.test(String(e.content)));
    assert.match(String(refusal.content), /the agent table is full — 2 live agents/, 'the wall is said in words, with its size');
    // the mechanism holds for the operator's hand too, not only the model's door
    await assert.rejects(machine.spawn('helper', 'still refused'), /the agent table is full/);
});

test('a refused burst journals a FAULT — the silence survives power-off; nothing lands on M', async () => {
    // A model that refuses once (the spent cap) then answers: the fault
    // must reach the journal (a reopened window explains the silence)
    // and the glass, while M stays clean — a machine line there would
    // wake the agent into the identical failing burst.
    const path = await scratch();
    let refused = false;
    const capped = {
        id: 'capped-stub',
        budget: 64,
        complete: async () => {
            if (!refused) {
                refused = true;
                throw new Error('402 the monthly cap is spent');
            }
            return { content: [{ type: 'text' as const, text: 'answered' }], stop_reason: 'end_turn' as const };
        },
    };
    const events: any[] = [];
    const machine: any = new Machine({
        model: capped,
        store: new FsStore(path),
        sink: () => {},
        policy: { COMPACT_THRESHOLD: 4000, CONTEXT_WINDOW: 12000, PREEMPT: false },
        on: (event: any, d: any) => {
            events.push({ event, ...d });
            if (event === 'burst-fault') machine.port.put('the world changed — try again');
            if (event === 'park') machine.port.close();
        },
    });
    await machine.restore();
    await machine.run('hello');
    const fault = events.find(e => e.event === 'burst-fault');
    assert.ok(fault, 'the refusal reached the glass');
    assert.match(fault.message, /402 the monthly cap is spent/);
    const journal = await drain(new FsStore(path));
    const record: any = journal.find((r: any) => r.kind === 'fault');
    assert.ok(record, 'the fault is a journal fact — the look back can explain the silence');
    assert.equal(record.agent, 1);
    assert.match(record.message, /402 the monthly cap is spent/);
    assert.equal(typeof record.seq, 'number', 'the fault holds an M coordinate — the feed orders it beside the messages');
    // M stayed clean: no message record carries the fault's words
    assert.ok(!journal.some((r: any) => r.kind === 'message' && JSON.stringify(r.content).includes('monthly cap')), 'the fault never landed on the context');
    assert.match(JSON.stringify(machine.agents.get(1).m.read()), /answered/, 'the next world line bought the turn honestly');
});

test('the turn wall: a computation that never rests parks at TURNS, and a world line buys a fresh budget', async () => {
    // A model that ALWAYS answers cut-by-budget is the runaway loop in
    // its purest form: the auto-continue would burst forever. The wall
    // must stop it at TURNS, say so on the glass, and honour the next
    // world line with a fresh budget — then stop it again.
    let bursts = 0;
    const runaway = {
        id: 'runaway-stub',
        budget: 64,
        complete: async () => {
            bursts += 1;
            return { content: [{ type: 'text' as const, text: 'more' }], stop_reason: 'max_tokens' as const };
        },
    };
    let walls = 0;
    const machine: any = new Machine({
        model: runaway,
        sink: () => {},
        policy: { COMPACT_THRESHOLD: 4000, CONTEXT_WINDOW: 12000, PREEMPT: false, TURNS: 3 },
        on: (event: any) => {
            if (event !== 'turns') return;
            walls += 1;
            if (walls === 1) machine.port.put('one more line'); // the world speaks: a fresh computation
            else machine.port.close();
        },
    });
    await machine.restore();
    await machine.run('go');
    assert.equal(walls, 2, 'the wall fired, the budget refreshed, the wall held again');
    assert.equal(bursts, 6, 'exactly TURNS bursts per computation — never one more');
});

test('a letter call is refused by name — the receive channel is not an operation', async () => {
    // A model pattern-matching the letters it reads into a call gets the
    // honest refusal (§5: cause and cure — park, the letter arrives on
    // its own), and the computation ends by its own quiet.
    const { machine, events } = await drive(Machine, {
        input: 'stub:letter {"via":"resident","from":"watcher"}',
    });
    assert.equal(of(events, 'unbound').length, 1, 'the stray call is an unbound ask');
    const context = JSON.stringify(machine.agents.get(machine.fg).m.read());
    assert.match(context, /letter is the world's receive channel/);
    assert.ok(of(events, 'park').length >= 1, 'the computation rested through the normal door');
});

test('the shelf wall: ARTIFACTS caps recorded NAMES — a re-record is a version and rides free', async () => {
    // the boot volume binds its shipped names (init, compact, the
    // skills, the web pair); the wall is set to leave room for exactly
    // one more, whatever the volume's current size
    const { BOOT } = await import('../machine/index.ts');
    const wall = BOOT.size + 1;
    const { machine } = await drive(Machine, {
        policy: { ARTIFACTS: wall },
        input: 'stub:record {"name":"helper","body":"You are a quiet helper."}',
        lines: ['stub:record {"name":"too-many","body":"never lands"}', 'stub:record {"name":"helper","body":"You are a LOUD helper."}', 'done'],
    });
    const context = JSON.stringify(machine.agents.get(machine.fg).m.read());
    assert.match(context, new RegExp(`record refused: ${wall} names stand — the ARTIFACTS wall`));
    assert.equal(machine.registry.lookup('too-many'), null, 'the name past the wall never landed');
    assert.equal(machine.registry.lookup('helper').version, 2, 'a standing name re-records past the wall — a version, not a name');
});

test('speech answers the asker: a posted-to sibling replies by SPEAKING — the words land back as mail named "answer", and an answer never begets another', async () => {
    // The child SUBSCRIBES (standing state — the tool shape's auto-exit
    // steps aside), so the exchange under test is its SECOND turn: the
    // ping is posted only after the SIGCHLD answer arrived — the two
    // deliveries are deterministically separate turns.
    const { model } = await import('../adapters/model/index.ts');
    const { openEmbedder } = await import('../adapters/embed-http/index.ts');
    const events: any[] = [];
    const answers = (from: number) => events.filter(e => e.event === 'post' && e.answer === true && e.from === from);
    const queue = ['stub:spawn {"name":"helper","input":"stub:subscribe {\\"query\\":\\"updates\\"}"}'];
    let posted = false;
    let fillers = 0; // the fuse: a regression must fail the assertions, never hang the suite
    const machine: any = new Machine({
        model,
        embedder: await openEmbedder(), // the stub — the child's subscription must STAND (its standing state is the test's anchor)
        sink: () => {},
        policy: { COMPACT_THRESHOLD: 4000, CONTEXT_WINDOW: 12000, PREEMPT: false },
        on: (event: any, d: any) => {
            events.push({ event, ...d });
            if (event !== 'park' || d.agent !== machine.fg) return;
            if (queue.length > 0) return machine.port.put(queue.shift());
            if (answers(2).length >= 2 || fillers > 50) return machine.port.close();
            if (answers(2).length === 1 && !posted) {
                posted = true;
                return machine.port.put('stub:post {"agent":2,"text":"ping — are you listening?"}');
            }
            fillers += 1;
            machine.port.put('good, go on');
        },
    });
    await machine.restore();
    await machine.run('stub:record {"name":"helper","body":"You are a quiet helper."}');
    // both deliveries: the SIGCHLD first answer, then the ping's answer
    assert.equal(answers(2).length, 2, "the child's speech answered its author twice: the spawn baton, then the ping");
    const author = JSON.stringify(machine.agents.get(1).m.read());
    assert.match(author, /"meta":\{"letter":\{"via":"post","from":"agent:2","name":"answer"\}\}/, 'the answer is an ordinary letter, named');
    assert.match(author, /"text":"noted\."/, "the sibling's own speech landed, verbatim");
    // termination: the author consumed answers only — its speech opens
    // no exchange, so reply mail dies out by construction
    assert.equal(answers(1).length, 0, 'an answer never begets an auto-answer');
    assert.ok(machine.agents.has(2), 'the subscribed child stands — answering mail reaps nobody');
});

test('the letterbox wall: MAILBOX_DEPTH refuses a post to a flooded sibling, in words', async () => {
    // The receiver is held mid-dispatch by a gated computer — it cannot
    // take mail, so the depth is deterministic: the first post stacks,
    // the second meets the wall.
    let release: any;
    const gate = new Promise(r => (release = r));
    const slow = { exec: async () => { await gate; return { out: 'ok', err: '', exit: 0, ms: 1, killed: null }; } };
    const { machine } = await drive(Machine, {
        policy: { MAILBOX_DEPTH: 1 },
        computer: slow,
        input: 'stub:record {"name":"helper","body":"You are a quiet helper."}',
        lines: [
            'stub:spawn {"name":"helper","input":"stub:exec {\\"command\\":\\"#!/bin/sh\\\\ntrue\\"}"}',
            'stub:post {"agent":2,"text":"one"}',
            'stub:post {"agent":2,"text":"two"}',
            'done',
        ],
        until: events => {
            const hit = of(events, 'op').some((e: any) => e.name === 'post' && /the MAILBOX_DEPTH wall/.test(String(e.content)));
            if (hit) release(); // let the held sibling finish — the machine closes clean
            return hit;
        },
    });
    const context = JSON.stringify(machine.agents.get(1).m.read());
    assert.match(context, /posted to agent 2/, 'the first letter landed');
    assert.match(context, /post refused: agent 2's mailbox holds 1 unread letters — the MAILBOX_DEPTH wall/);
});

test('a FOREIGN prior is told its cure once: `read` names the doors that do the job', async () => {
    // another harness's tool name is an honest miss — but the generic
    // listing names no cure, and a model walks its prior list burning a
    // call per spelling (observed live: eight `read` asks in a row)
    const { machine } = await drive(Machine, {
        input: 'stub:read {"path":"/work/x.md"}',
        lines: ['done'],
    });
    const context = JSON.stringify(machine.agents.get(machine.fg).m.read());
    assert.match(context, /a computer file is exec's to read/);
    assert.match(context, /an adopted tree member is lookup/);
    assert.match(context, /the operations are recall, lookup/i);
});

test("the reap is SAID at the door: a call that backgrounded a server hears its processes died with it", async () => {
    const { HostComputer } = await import('../adapters/computer-host/index.ts');
    const { machine } = await drive(Machine, {
        computer: new HostComputer(),
        input: 'stub:exec {"command":"nohup sleep 39 >/dev/null 2>&1 & echo up"}',
        lines: ['done'],
    });
    const context = JSON.stringify(machine.agents.get(machine.fg).m.read());
    // without the note the call reads as "server up, exit 0" while the
    // orphan is already dead — the ghost the model then debugs
    assert.match(context, /process\(es\) the call left running were KILLED/);
    assert.match(context, /connect\(name, command\)/);
});

test('record(file:) quotes the CAUSE of a miss — "nothing there" is not a banned directory', async () => {
    const { HostComputer } = await import('../adapters/computer-host/index.ts');
    const { FsStore } = await import('../adapters/store-fs/index.ts');
    const { machine } = await drive(Machine, {
        computer: new HostComputer(),
        store: new FsStore(await scratch()),
        input: 'stub:record {"name":"pic","file":"/definitely/absent.png"}',
        lines: ['done'],
    });
    const context = JSON.stringify(machine.agents.get(machine.fg).m.read());
    assert.match(context, /could not read .*absent\.png/);
    assert.match(context, /nothing exists at this path/);
});

test('a media name teaches BOTH consumptions on the SUCCESS path: record(ref:) and lookup both name the mount door', async () => {
    const { HostComputer } = await import('../adapters/computer-host/index.ts');
    const { FsStore } = await import('../adapters/store-fs/index.ts');
    const store = new FsStore(await scratch());
    // a user upload: bytes on the blob plane, the ref in the conversation
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const ref = await store.put(png, 'image/png');
    const { machine } = await drive(Machine, {
        computer: new HostComputer(),
        store,
        input: `stub:record {"name":"raptor-bg","ref":"${ref}"}`,
        lines: ['stub:lookup {"name":"raptor-bg"}', 'done'],
    });
    const context = JSON.stringify(machine.agents.get(machine.fg).m.read());
    // the record success names the file edge — a right turn is never a dead end
    assert.match(context, /recorded raptor-bg@v1 — media \(image\/png\)/);
    assert.match(context, /as a FILE: exec\(mount: \[\\"raptor-bg\\"\]/);
    assert.match(context, /never cd first/);
    // and the lookup that lands on the name carries the same edge —
    // the standing /cas spelling first (an address cannot go stale),
    // the per-call farm for a writable copy
    assert.match(context, /raptor-bg@v1 \(as a FILE: it stands read-only at .*ratchet-cas.sha256-/);
    assert.match(context, /for a writable copy this call, exec\(mount:/);
});

test('record(file:) with a content address redirects to the ref knob and the mount door — never a disk hunt', async () => {
    const { HostComputer } = await import('../adapters/computer-host/index.ts');
    const { FsStore } = await import('../adapters/store-fs/index.ts');
    const ref = `sha256:${'a'.repeat(64)}`;
    const { machine } = await drive(Machine, {
        computer: new HostComputer(),
        store: new FsStore(await scratch()),
        input: `stub:record {"name":"hero-video","file":"${ref}"}`,
        lines: ['done'],
    });
    const context = JSON.stringify(machine.agents.get(machine.fg).m.read());
    assert.match(context, /content ADDRESS, not a file path/);
    assert.match(context, /record\(name, ref:/);
    assert.match(context, /exec\(mount:/);
    // a bare 64-hex (the label's address re-typed without its prefix)
    // takes the same redirect, canonicalized — the ref knob's own rule
    const bare = await drive(Machine, {
        computer: new HostComputer(),
        store: new FsStore(await scratch()),
        input: `stub:record {"name":"hero-video","file":"${'a'.repeat(64)}"}`,
        lines: ['done'],
    });
    const bareContext = JSON.stringify(bare.machine.agents.get(bare.machine.fg).m.read());
    assert.match(bareContext, /content ADDRESS, not a file path/);
    assert.match(bareContext, new RegExp(`ref: .{0,3}sha256:${'a'.repeat(64)}`));
});

test('the park grace cuts a burst still on the wire — a shutdown never waits out a dead provider', async () => {
    let cut = false;
    // a wire that never answers: only the preemption line ends it —
    // without PARK_GRACE_MS the shutdown would hold the park hostage
    // to the adapter's own timeout (minutes), and a supervisor's kill
    // would land mid-append: a crash where a park was ordered
    const hung = {
        id: 'stub/hung',
        budget: 128,
        complete: (_m: any, { signal }: any) =>
            new Promise<any>(resolve => {
                signal?.addEventListener('abort', () => {
                    cut = true;
                    resolve({ content: [], stop_reason: 'preempted' });
                });
            }),
    };
    const { openEmbedder } = await import('../adapters/embed-http/index.ts');
    const machine: any = new Machine({
        model: hung,
        embedder: await openEmbedder(),
        sink: () => {},
        policy: { COMPACT_THRESHOLD: 4000, CONTEXT_WINDOW: 12000, PREEMPT: false, PARK_GRACE_MS: 250 },
        on: () => {},
    });
    const run = machine.run('a line the wire will never answer');
    await new Promise(r => setTimeout(r, 100)); // the burst is on the wire
    const t0 = Date.now();
    machine.port.close(); // the shutdown
    await run;
    assert.ok(cut, 'the grace cut the wire');
    assert.ok(Date.now() - t0 < 5000, 'the park landed at the grace, never at the wire timeout');
});

test("the ASK is said the moment it forms: 'ask' names the door before 'op' answers it — the window never reads a call as frozen", async () => {
    const { HostComputer } = await import('../adapters/computer-host/index.ts');
    const { events, machine } = await drive(Machine, {
        computer: new HostComputer(),
        input: 'stub:exec {"command":"echo formed"}',
        lines: ['done'],
    });
    const named = events.filter((e: any) => e.event === 'ask' && e.name === 'exec');
    assert.ok(named.length >= 1, "the glass said the ask (the stub's composing witness and the dispatch seam both speak)");
    const firstAsk = events.findIndex((e: any) => e.event === 'ask' && e.name === 'exec');
    const answered = events.findIndex((e: any) => e.event === 'op' && e.name === 'exec');
    assert.ok(answered > firstAsk, 'the ask precedes the op — the pair brackets the run');
    machine.port.close();
});
