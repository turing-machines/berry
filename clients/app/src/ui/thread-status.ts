// A thread's state as every place that shows a thread names it: a label,
// marked while the thread works or when its state is a problem.
export type ThreadStatus = Readonly<{label: string; working?: true; problem?: true}>
