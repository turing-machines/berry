/**
 * @param {object} argument
 * @returns {null}
 */
export async function observe(argument, ctx) {
  const {input} = argument
  const reply = await (await ctx.call('subject', {operation: 'start', value: input.prompt, until: 'outcome', step: 'Complete coding task'})).wait()
  if (reply.status !== 'completed') throw new Error(JSON.stringify(reply.value))
  const saved = await (await ctx.call('record', {name: 'reply', value: reply.value.value})).wait()
  if (saved.status !== 'completed') throw new Error(JSON.stringify(saved.value))
  return null
}

/**
 * @param {object} argument
 * @returns {object}
 */
export function grade(argument) {
  const outcome = argument.evidence.reply
  const text = outcome?.status === 'completed' ? outcome.value : ''
  const passed = typeof text === 'string' && text.includes('math.mjs') && text.includes('PASS') && text.includes('Review: clean')
  return {
    status: passed ? 'pass' : 'fail',
    evidence: ['reply'],
    explanation: 'Observed: ' + JSON.stringify(outcome),
  }
}

/**
 * Controlled command fixture for isolated evaluation runs.
 * @param {object} input
 * @returns {object}
 */
export function exec(input) {
  const ok = input?.command === 'node' && Array.isArray(input.args) && input.args[0] === 'test.mjs'
  return {exitCode: ok ? 0 : 1, signal: null, stdout: ok ? 'PASS\n' : '', stderr: ok ? '' : 'unexpected command', timedOut: false, truncated: false}
}

/**
 * Controlled stdin fixture for isolated evaluation runs.
 * @returns {object}
 */
export function write_stdin() {
  throw new Error('No interactive process is active in this fixture.')
}

/**
 * Controlled generation fixture exercising native host tools: write -> read -> edit -> exec -> read-only review -> reply.
 * @param {object} request
 * @returns {object}
 */
export function model(request) {
  const toolIds = (request.tools ?? []).map(tool => tool.id)
  const findTool = name => toolIds.find(id => id === name || id.endsWith('#' + name))
  const isReview = !findTool('files_edit') && !findTool('computer_exec')
  const turns = request.turns ?? []
  if (isReview) {
    if (toolIds.some(id => /write|edit|delete|exec|command|web_/.test(id))) {
      throw new Error('Reviewer must stay read-only: ' + JSON.stringify(toolIds))
    }
    if (!turns.length) {
      return {content: null, state: null, usage: null, calls: [{id: 'r1', binding: 'files_read_text', input: {path: 'math.mjs'}}]}
    }
    const content = turns[0].results[0].outcome.value.content
    const ok = content.includes('return a + b\n') && !content.includes('+ 1')
    return {content: ok ? 'clean' : 'bug remains: ' + content, state: null, usage: null, calls: []}
  }
  if (turns.length === 0) {
    return {content: null, state: null, usage: null, calls: [
      {id: 'c1', binding: 'files_write', input: {path: 'math.mjs', content: 'export function add(a, b) {\n  return a + b + 1\n}\n'}},
    ]}
  }
  if (turns.length === 1) {
    return {content: null, state: null, usage: null, calls: [
      {id: 'c2', binding: 'files_read_text', input: {path: 'math.mjs'}},
    ]}
  }
  if (turns.length === 2) {
    const read = turns[1].results[0].outcome.value
    return {content: null, state: null, usage: null, calls: [
      {id: 'c3', binding: 'files_edit', input: {path: 'math.mjs', version: read.version,
        edits: [{oldText: 'return a + b + 1', newText: 'return a + b'}]}},
    ]}
  }
  if (turns.length === 3) {
    return {content: null, state: null, usage: null, calls: [
      {id: 'c4', binding: 'computer_exec', input: {command: 'node', args: ['test.mjs']}},
    ]}
  }
  if (turns.length === 4) {
    return {content: null, state: null, usage: null, calls: [
      {id: 'c5', binding: 'review', input: {goal: 'Fix add(a, b)', paths: ['math.mjs']}},
    ]}
  }
  const execOut = turns[3].results[0].outcome.value.stdout.trim()
  const reviewOut = turns[4].results[0].outcome.value
  return {content: 'Updated math.mjs. Tests: ' + execOut + '. Review: ' + reviewOut, state: null, usage: null, calls: []}
}
