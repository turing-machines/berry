// The state of referenced work, as its card and its pane name it: it runs,
// has answered and takes the next message, or ended. One vocabulary for every
// place that shows it.
export type ReferenceStatus = 'working' | 'ready' | 'done' | 'failed' | 'stopped' | 'unknown'
export const referenceLabels: Readonly<Record<ReferenceStatus, string>> = {working: 'Working', ready: 'Ready', done: 'Done',
  failed: 'Failed', stopped: 'Stopped', unknown: 'Interrupted'}
