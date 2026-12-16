export function parent() {
  return {resume: finished, state: null, wait: {operation: 'call', binding: './main.mjs#main', input: null}}
}
export function finished(step) {return step.outcome.status}
