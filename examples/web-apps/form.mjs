// Copied into each packaged UI by prepare.mjs. The manifest supplies the work routine.
export function form(input) {
  if (input !== null) return {resume: finished, wait: {operation: 'call', binding: 'work', input}}
  return {resume: received, wait: {operation: 'io.read'}}
}

export function received({message}) {
  if (message.done) return null
  const {request, text} = message.value
  return {resume: answered, state: request, wait: {operation: 'call', binding: 'work', input: text}}
}

export function answered({state, outcome}) {
  return {resume: next, wait: {operation: 'io.write', value: {request: state, outcome}}}
}

export function next() {
  return form(null)
}

export function finished({outcome}) {
  if (outcome.status !== 'completed') throw new Error(JSON.stringify(outcome.value))
  return outcome.value
}
