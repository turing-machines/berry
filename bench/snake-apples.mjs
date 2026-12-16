#!/usr/bin/env node
// Autoresearch benchmark: print one score line for examples/snake-ai/move.md.
// Runs the headless `bench` export of the snake package from the current
// worktree and reports how many apples the classifier snake ate.
import {spawn} from 'node:child_process'

const timeoutMs = process.env.SNAKE_BENCH_TIMEOUT ?? '900000'
const child = spawn('berry', [
  'run', './examples/snake-ai',
  '--export', 'bench',
  '--json',
  '--timeout', timeoutMs,
], {stdio: ['ignore', 'pipe', 'pipe']})

let buffer = ''
let outcome = null
child.stdout.setEncoding('utf8')
child.stdout.on('data', chunk => {
  buffer += chunk
  let index
  while ((index = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, index).trim()
    buffer = buffer.slice(index + 1)
    if (!line.startsWith('{')) continue
    try {
      const event = JSON.parse(line)
      if (event.type === 'outcome') outcome = event.value
    } catch {}
  }
})

let stderr = ''
child.stderr.setEncoding('utf8')
child.stderr.on('data', chunk => { stderr += chunk })

child.on('close', code => {
  if (code !== 0) {
    process.stderr.write('berry run exited with ' + code + '\n' + stderr)
    process.exit(1)
  }
  if (!outcome || outcome.status !== 'completed') {
    process.stderr.write('No completed outcome: ' + JSON.stringify(outcome) + '\n' + stderr)
    process.exit(1)
  }
  const value = outcome.value
  if (typeof value?.apples !== 'number') {
    process.stderr.write('Missing apples in outcome: ' + JSON.stringify(value) + '\n')
    process.exit(1)
  }
  process.stderr.write('games=' + value.games + ' turns=' + value.turns +
    ' deaths=' + value.deaths + ' detail=' + JSON.stringify(value.detail) + '\n')
  process.stdout.write('apples: ' + value.apples + '\n')
})
