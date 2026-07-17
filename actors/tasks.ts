import { randomBytes } from 'node:crypto';
import { readRecords, appendRecord } from './little-log.ts';
import { fold } from '../core/task/index.ts';
import { systemClock } from '../adapters/clock-system/index.ts';

// The task manager — named work over the session door. A task is a
// SIBLING agent (session.spawn: focus unmoved — a task never steals
// the foreground), its execution is that agent's own trajectory on the
// machine's journal, and this plane keeps only the OPERATOR's records:
// the command, the completion, the cancellation — a little log beside
// the scheduler's, folded on open, never a stored status (core/task).
// Done-ness is observed, not declared: the task's agent parking after
// its input was answered IS the completion; the answer is what it
// spoke. An agent never exits (it parks) — the task is the ephemeral
// noun over the durable life.
export function openTasks({ session, file, log, clock = systemClock, quota = 64 }: { session?: any; file?: any; log?: any; clock?: any; quota?: number }) {
    let tasks = new Map();

    const append = (record: any) => appendRecord(file, record);

    // The observer: a park on a running task's agent completes it — the
    // answer is what the agent's context says it spoke (a background
    // emission is never buffered; the context is the buffer).
    const off = session.stream((frame: any) => {
        if (frame.type !== 'event' || frame.event !== 'park') return;
        const running = [...tasks.values()].find(task => task.agent === frame.agent && task.status === 'running');
        if (!running) return;
        running.status = 'done';
        running.answer = session.speech(frame.agent);
        running.finished = clock.now();
        log?.emit('info', 'task-done', { id: running.id, agent: frame.agent });
        void append({ kind: 'task-done', id: running.id, at: running.finished, answer: running.answer });
    });

    return {
        async open() {
            tasks = fold(await readRecords(file));
            // tasks that were 'running' when the process died are honest
            // orphans: their agents parked to the archive; mark them done
            // with no observed answer rather than running forever
            for (const task of tasks.values()) {
                if (task.status === 'running') {
                    task.status = 'done';
                    task.answer = null;
                    await append({ kind: 'task-done', id: task.id, at: clock.now(), answer: null });
                }
            }
            return this;
        },

        async create({ title, input, system = 'init' }: any) {
            if (typeof input !== 'string' || input.length === 0) throw new Error('task: input is required');
            // The queue wall (§11.1) — RUNNING tasks, not history: each
            // running task is a live sibling driver, and a create loop
            // must hit a wall said in words, never an unbounded fleet
            // of drivers. 0 disarms.
            const running = [...tasks.values()].filter(task => task.status === 'running').length;
            if (quota > 0 && running >= quota) {
                throw new Error(`task refused: ${running} tasks already run — the TASKS_QUOTA wall; cancel one or let one finish`);
            }
            const agent = await session.spawn(system, input);
            if (agent === null) throw new Error(`task: nothing recorded under "${system}"`);
            const task = {
                kind: 'task',
                id: randomBytes(6).toString('hex'),
                title: title ?? input.slice(0, 60),
                input,
                system,
                agent,
                at: clock.now(),
            };
            // the map BEFORE the disk: a stub-fast sibling can park while
            // the intent is still being written — the observer must
            // already know the task, or the completion drops silently
            tasks.set(task.id, { ...task, status: 'running', answer: null });
            await append(task);
            log?.emit('info', 'task', { id: task.id, agent });
            return task.id;
        },

        async cancel(id: any) {
            const task = tasks.get(id);
            if (!task || task.status !== 'running') return false;
            session.interrupt(task.agent); // best effort: a parked agent has nothing to cut
            task.status = 'cancelled';
            task.finished = clock.now();
            await append({ kind: 'task-cancelled', id, at: task.finished });
            return true;
        },

        get(id: any) {
            const task = tasks.get(id);
            if (!task) return null;
            const { kind, ...view } = task;
            return view;
        },

        list() {
            return [...tasks.values()].map(({ id, title, status, agent, at, finished }) => ({ id, title, status, agent, at, finished }));
        },

        close() {
            off();
        },
    };
}
