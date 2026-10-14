import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import { evaluator as javascript } from '../adapters/code/evaluate.ts'
import { JavaScript } from '../adapters/code/javascript.ts'
import { parseSource } from '../native/parse.ts'
import { HostComponents } from '../composition/components.ts'
import { limits } from '../adapters/code/limits.ts'

const worker = new JavaScript()
after(() => worker.close())

const input = { state: null, input: 'hello', calls: [], results: [], messages: [], budget: { calls: 20, steps: 20, time_ms: 9000 } }
const completed = (expression: string) => `export default function(input) { return ${expression} }`

test('portable JavaScript evaluates real code with lossless input and no hidden state between steps', async () => {
  const step = javascript.compile(`let counter = 0
    export default function(input) { ++counter; return input }`)
  assert.equal((await step(input)).result?.content, 'hello')
  assert.equal((await step(input)).result?.content, 'hello')
  const value = JSON.parse('{"__proto__":{"data":true},"text":"Unicode: 日本語"}')
  assert.deepEqual((await step({ ...input, input: value })).result?.content, value)
  assert.deepEqual((await javascript.compile(completed('input'))(input)).result?.content, input.input)
  assert.deepEqual((await javascript.compile(completed('typeof input'))({ ...input, input: undefined })).result?.content, 'undefined')
  assert.throws(() => parseSource('---\nname: invalid\ndescription: Invalid code\nlanguage: javascript\n---\nexport function step('))
  await assert.rejects(async () => (await javascript.compile('export function step() { return Promise.resolve({}) }')(input)))
})

test('guest code has no host capabilities, time or randomness and cannot load host modules', async () => {
  const step = javascript.compile(completed('[typeof process, typeof require, typeof fetch, typeof Date, typeof Math.random].join(",")'))
  assert.equal((await step(input)).result?.content, 'undefined,undefined,undefined,undefined,undefined')
  assert.throws(() => parseSource('---\nname: invalid\ndescription: Invalid import\nlanguage: javascript\n---\nimport fs from "node:fs"; export default function() { return fs }'))
  await assert.rejects(async () => (await javascript.compile(completed('({}).constructor.constructor("return process")()'))(input)))
})

test('infinite computation and excessive allocation are bounded; the next step still works', async () => {
  await assert.rejects(Promise.resolve(worker.compile('export default function() { while (true) {} }')(input)))
  await assert.rejects(Promise.resolve(worker.compile('export default function() { const a = []; for (;;) a.push("x".repeat(100000)) }')(input)))
  assert.equal((await worker.compile(completed('input.toUpperCase()'))(input)).result?.content, 'HELLO')
})

test('larger step envelopes retain independent source, input and output bounds', async () => {
  const source = completed('input')
  for (const runtime of [javascript, worker]) {
    assert.throws(() => runtime.compile(' '.repeat(limits.source + 1)), /source limit exceeded/)
    await assert.rejects(async () => (await runtime.compile(source)({...input,input:'x'.repeat(limits.bytes)})), /input limit exceeded/)
  }
  await assert.rejects(Promise.resolve(worker.compile(completed(`'x'.repeat(${limits.bytes})`))(input)), /output limit exceeded/)
  assert.equal((await worker.compile(source)(input)).result?.content, 'hello')
})

test('guest proposals reject lossy JSON, cycles, accessors and hidden properties before admission', async () => {
  for (const expression of ['undefined', 'NaN', 'Infinity', '1n', '(() => {const a = {}; a.x = a; return a})()',
    'Object.defineProperty({}, "secret", {value: 1})', '({get x() {return 1}})', '[,1]']) {
    await assert.rejects(async () => (await javascript.compile(completed(expression))(input)), expression)
  }
})

test('authored computation runs outside the server event loop and a failed worker request does not poison later work', async () => {
  assert.equal((await worker.compile(completed('"ready"'))(input)).result?.content, 'ready')
  const pending = Promise.resolve(worker.compile('export default function() { while (true) {} }')(input))
  const failed = assert.rejects(pending, /JavaScript step failed: interrupted/)
  // A worker message can beat setImmediate in the next event-loop phase.
  // A parent microtask must run before that message, regardless of host load.
  const observed = await Promise.race([pending.then(() => 'computed', () => 'computed'), new Promise(resolve => queueMicrotask(() => resolve('responsive')))])
  assert.equal(observed, 'responsive')
  await failed
  assert.equal((await worker.compile(completed('"still available"'))(input)).result?.content, 'still available')
})

test('each host owns its runtime; closing one rejects pending work without affecting another', async () => {
  const first = await new HostComponents().open(), second = await new HostComponents().open()
  try {
    assert.notEqual(first.code, second.code)
    assert.equal(first.code.version, second.code.version)
    const closedStep = first.code.compile(completed('"first"'))
    const pending = assert.rejects(first.code.compile('export default function() { while (true) {} }')(input), /closed/)
    const survivor = second.code.compile(completed('"second"'))(input)
    await first.close()
    await pending
    assert.equal((await survivor).result?.content, 'second')
    await assert.rejects(async () => closedStep(input), /closed/)
    assert.throws(() => first.code.compile(completed('"late"')), /closed/)
    await first.close()
    assert.equal((await second.code.compile(completed('"still available"'))(input)).result?.content, 'still available')
  } finally { await first.close(); await second.close() }
})

test('queued proposals receive their own compute allowance after worker initialization and earlier work', async () => {
  const runtime = new JavaScript()
  try {
    const rows = Array.from({length: 4096}, (_, row) => ({row, text: 'bounded payload '.repeat(4)}))
    const step = runtime.compile('export default input => input.rows.reduce((sum, row) => sum + row.row, input.index)')
    const results = await Promise.all(Array.from({length: 24}, async (_, index) => (await step({...input, input: {index, rows}}))))
    for (const [index, result] of results.entries()) assert.equal(result.result?.content, 4096 * 4095 / 2 + index)
  } finally {await runtime.close()}
})

test('a burst exceeding transport capacity waits without failing valid proposals and close releases all waiters', async () => {
  const runtime = new JavaScript()
  try {
    const step = runtime.compile('export default input => input * 2')
    const results = await Promise.all(Array.from({length: 96}, (_, index) => step({...input, input: index})))
    assert.deepEqual(results.map(result => result.result?.content), Array.from({length: 96}, (_, index) => index * 2))
    const blocked = runtime.compile('export default function () {while (true) {}}')
    const pending = Array.from({length: 64}, () => assert.rejects(blocked(input), /closed/))
    await runtime.close()
    await Promise.all(pending)
    await assert.rejects(step(input), /closed/)
  } finally {await runtime.close()}
})

test('closing a runtime during startup joins its worker without aborting the host process', async () => {
  const source = `
    import assert from 'node:assert/strict';
    import {setTimeout as delay} from 'node:timers/promises';
    import {JavaScript} from ${JSON.stringify(new URL('../adapters/code/javascript.ts', import.meta.url).href)};
    const input = ${JSON.stringify(input)};
    let closed = 0;
    for (let round = 0; round < 4; round++) for (const milliseconds of [0, 10, 25, 50, 100, 200]) {
      const runtime = new JavaScript();
      const pending = Promise.resolve(runtime.compile('export default function(input) { return input }')(input))
        .then(step => assert.equal(step.result.content, input.input), error => assert.match(error.message, /closed/));
      if (milliseconds) await delay(milliseconds);
      await runtime.close();
      await pending;
      closed++;
    }
    console.log(JSON.stringify({closed}));
  `
  const result = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', source], {timeout: 30000, maxBuffer: 65536})
  assert.deepEqual(JSON.parse(result.stdout), {closed: 24})
})

test('a Tool-length idle gap reuses compute transport with fresh guest state and does not keep the host alive', async () => {
  const source = `
    import assert from 'node:assert/strict';
    import {setTimeout as delay} from 'node:timers/promises';
    import {JavaScript} from ${JSON.stringify(new URL('../adapters/code/javascript.ts', import.meta.url).href)};
    let opened = 0;
    process.on('worker', () => opened++);
    const runtime = new JavaScript();
    const step = runtime.compile('let count = 0; export default input => ({count: ++count, input})');
    const input = ${JSON.stringify(input)};
    assert.deepEqual((await step(input)).result.content, {count: 1, input: 'hello'});
    await delay(1500);
    assert.deepEqual((await step({...input, input: 'another invocation'})).result.content,
      {count: 1, input: 'another invocation'});
    assert.equal(opened, 1, 'Waiting for a Tool must not reinitialize the executor');
    console.log(JSON.stringify({opened}));
    // Deliberately omit close: idle transport must not hold the host open.
  `
  const result = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', source], {timeout: 15000, maxBuffer: 65536})
  assert.deepEqual(JSON.parse(result.stdout), {opened: 1})
})
