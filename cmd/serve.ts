#!/usr/bin/env node
import './resources.ts'; // FIRST: the machine spec folds into env before any adapter reads a knob
import { standMachine } from './stand.ts';
import { ConsoleLog } from '../adapters/log-console/index.ts';
import { noopLog } from '../core/log/index.ts';

// The server executable — the composition root, aimed at a port:
// ONE machine stood from
// process.env (cmd/stand.ts holds the composition itself, shared with
// the multi-machine host cmd/pod.ts), plus everything that belongs to
// a PROCESS and not to a machine: the fatal-fault handlers, the
// signals, the boot line.
const log = process.env.LOG === 'json' ? new ConsoleLog() : noopLog;
process.on('uncaughtException', err => {
    log.emit('error', 'uncaught', { message: String((err as any)?.message ?? err) });
    console.error(`[fatal: ${(err as any)?.stack ?? err}]`);
    process.exit(1);
});
process.on('unhandledRejection', err => {
    log.emit('error', 'unhandled-rejection', { message: String((err as any)?.message ?? err) });
    console.error(`[fatal: ${(err as any)?.stack ?? err}]`);
    process.exit(1);
});

let stood: Awaited<ReturnType<typeof standMachine>>;
try {
    stood = await standMachine(process.env);
} catch (cause: any) {
    console.error(`serve: ${String(cause?.message ?? cause)}`);
    process.exit(1);
}
console.error(`ratchet: listening on http://${process.env.HOST ?? 'localhost'}:${stood.port} (POST /input, GET /stream, /metrics, /healthz)`);

// The world's close is the operator's signal: park, release, report.
let closing = false;
const shutdown = async () => {
    if (closing) process.exit(130);
    closing = true;
    console.error('ratchet: closing — parking registers to the archive');
    const stats = await stood.close();
    if (stats) console.error(`ratchet: ${stats.lives} episode(s) lived, ${stats.inMemory} in memory`);
    process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
