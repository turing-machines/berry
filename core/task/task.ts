// The task noun — intent, execution and result behind one
// handle: the task record is the
// COMMAND, the execution is the machine's own trajectory (the agent
// that lives it), and STATUS IS A PURE FOLD — never stored, always
// rebuilt, so a re-run moves a done task back through 'running'
// honestly. Core folds; who journals and who drives is the actors
// plane's business.
//
// The little log's dialect:
//   { kind: 'task', id, title, input, system, agent, at }
//   { kind: 'task-done', id, at, answer }        the agent parked after answering
//   { kind: 'task-cancelled', id, at }           the operator's interrupt
export function fold(records: any) {
    const tasks = new Map();
    for (const record of records) {
        if (record.kind === 'task') {
            tasks.set(record.id, { ...record, status: 'running', answer: null });
        } else if (record.kind === 'task-done' && tasks.has(record.id)) {
            const task = tasks.get(record.id);
            task.status = 'done';
            task.answer = record.answer ?? null;
            task.finished = record.at;
        } else if (record.kind === 'task-cancelled' && tasks.has(record.id)) {
            const task = tasks.get(record.id);
            task.status = 'cancelled';
            task.finished = record.at;
        }
    }
    return tasks;
}
