import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { model } from '../adapters/model/index.ts';
import { openEmbedder } from '../adapters/embed-http/index.ts';
import { connectMcp } from '../adapters/mcp-sdk/index.ts';
const embedder = await openEmbedder();

// The live-test harness: a scripted world without timers — the
// machine's own boundaries are the clock. Shared by every LIVE suite;
// Machine comes in as a parameter because each suite dynamic-imports it
// after setting its env (BURST_BUDGET must precede llm.js).

export const scratch = async () => join(await mkdtemp(join(tmpdir(), 'ratchet-live-')), 'archive.jsonl');

// Speak one item at every park of the focused agent (a string line or a
// block array — the upload door's shape), close the world when the
// script runs dry. `until(events)` holds the world open past the
// script with filler small-talk until the condition shows up (e.g. a
// background projection ripening into 'begin').
interface DriveOptions {
    input?: string | any[];
    lines?: (string | any[])[];
    policy?: Record<string, any>;
    store?: any;
    computer?: any;
    scheduler?: any;
    init?: string;
    until?: ((events: any[]) => boolean) | null;
}

export async function drive(Machine: any, { input, lines = [], policy = {}, store, computer, scheduler, init, until = null }: DriveOptions = {}) {
    const events: any[] = [];
    const queue = [...lines];
    const machine = new Machine({
        init,
        model,
        embedder,
        // the full composition, exactly as the production roots stand it
        // (cmd/stand.ts): a driven machine must be able to stand residents
        mcp: connectMcp,
        sink: () => {},
        store,
        computer,
        scheduler,
        policy: { COMPACT_THRESHOLD: 4000, CONTEXT_WINDOW: 12000, PREEMPT: false, BOOT_RESIDENTS: 0, ...policy },
        on: (event: any, d: any) => {
            events.push({ event, ...d });
            // rest is rest whichever door declared it: the quiet park,
            // or a wall's forced one (turns) — the scripted
            // world speaks at either, like the human it plays
            if ((event === 'park' || event === 'turns') && d.agent === machine.fg) {
                if (queue.length > 0) machine.port.put(queue.shift());
                else if (until !== null && !until(events)) machine.port.put('good, go on');
                else machine.port.close();
            }
        },
    });
    await machine.restore();
    const stats = await machine.run(input);
    return { machine, events, stats };
}

export const of = (events: any, name: any) => events.filter((x: any) => x.event === name);

export const messageText = (message: any) =>
    typeof message.content === 'string'
        ? message.content
        : message.content
              .filter((block: any) => block.type === 'text')
              .map((block: any) => block.text)
              .join('');

export const lastAssistantText = (machine: any) => {
    const context = machine.agents.get(machine.fg).m.read();
    const last = context.filter((message: any) => message.role === 'assistant').pop();
    return last ? messageText(last) : '';
};
