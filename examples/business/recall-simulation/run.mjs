import {readFile} from 'node:fs/promises'
import {runSessions} from '../sessions.mjs'
import {assess, conversation} from '../product-recall/evals/conversation.mjs'

const [repetitions = '1', concurrency = '8'] = process.argv.slice(2)
const repeat = Number(repetitions)
if (!Number.isSafeInteger(repeat) || repeat < 1) throw new Error('Expected a positive number of repetitions.')
const bindings = [process.env.BERRY_BASELINE_BINDING, process.env.BERRY_BINDING].filter(Boolean)
if (!process.env.BERRY_BINDING) throw new Error('Set BERRY_BINDING to the deployed recall entry.')
if (new Set(bindings).size !== bindings.length) throw new Error('Choose two distinct installed revisions for a comparison.')
const {cases} = JSON.parse(await readFile(new URL('../product-recall/evals/suite.json', import.meta.url)))
const scenarios = Object.entries(cases)
const scripts = new Map()
const totals = bindings.map(() => ({passed: 0, failed: 0, errors: 0}))
const pairs = new Map()
let improved = 0, regressed = 0, unavailable = 0
const started = performance.now()
await runSessions(scenarios.length * repeat * bindings.length, Number(concurrency), index => {
  const pair = Math.floor(index / bindings.length)
  const [name, {input, parameters}] = scenarios[pair % scenarios.length]
  const claim = name + '-' + (Math.floor(pair / scenarios.length) + 1)
  const script = conversation(parameters)
  const subject = {...input, claim}
  scripts.set(index, {script, name, subject, parameters})
  return {binding: bindings[index % bindings.length], input: subject, respond: script.respond}
}, (index, {requestId, session, value, error, elapsedMs}) => {
  const version = index % bindings.length, pair = Math.floor(index / bindings.length)
  const {script, name, subject, parameters} = scripts.get(index)
  scripts.delete(index)
  const grade = assess(subject, parameters, script.observation(value))
  const verdict = error && !grade.mismatch ? 'errors' : grade.passed ? 'passed' : 'failed'
  totals[version][verdict]++
  console.log(JSON.stringify({case: name, claim: subject.claim, binding: bindings[version], requestId, session, elapsedMs, verdict, ...grade, error}))
  if (bindings.length === 2) {
    const result = pairs.get(pair) ?? []
    result[version] = verdict
    if (result[0] && result[1]) {
      if (result.includes('errors')) unavailable++
      else if (result[0] === 'failed' && result[1] === 'passed') improved++
      else if (result[0] === 'passed' && result[1] === 'failed') regressed++
      pairs.delete(pair)
    } else pairs.set(pair, result)
  }
})
console.log(JSON.stringify({sessions: scenarios.length * repeat * bindings.length, bindings, totals,
  ...(bindings.length === 2 && {improved, regressed, unavailable}), elapsedMs: Math.round(performance.now() - started)}))
if (totals.at(-1).passed !== scenarios.length * repeat || unavailable) process.exitCode = 1
