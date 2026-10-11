import {test} from 'node:test'
import assert from 'node:assert/strict'
import {History} from '../machine/history/history.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {compose} from '../composition/compose.ts'
import {Memory} from '../machine/memory/memory.ts'
import {exportBundle} from '../machine/memory/bundle.ts'

test('queued content admission retains the supplied Buffer before its caller reuses it', async () => {
  const memory = new Memory(), original = memory.put({text: 'original'}), replacement = memory.put({text: 'replaced'})
  const supplied = Buffer.from(exportBundle(memory, original)), changed = exportBundle(memory, replacement)
  assert.equal(supplied.length, changed.length)
  const history = await History.open(new MemoryStore(), () => 'content-owner')
  try {
    const admission = history.admit(supplied)
    supplied.set(changed)
    assert.equal(await admission, original)
    assert.deepEqual(await history.value(original), {text: 'original'})
    assert.equal(history.has(replacement), false)
  } finally {await history.close()}
})

async function snapshot(id: string): Promise<Uint8Array> {
  const history = await History.open(new MemoryStore(), () => id)
  try {return await history.export()} finally {await history.close()}
}

test('History restores the supplied bytes even when its caller reuses the buffer during storage inspection', async () => {
  const original = await snapshot('original'), replacement = await snapshot('replaced')
  assert.equal(original.length, replacement.length)
  // Node Buffer.slice is an alias; restoration must also own this input form.
  const supplied = Buffer.from(original)
  const opening = History.open(new MemoryStore(), () => 'unused', {bundle: supplied})
  supplied.set(replacement)
  const restored = await opening
  try {assert.deepEqual(await restored.export(), original)} finally {await restored.close()}
})

test('History cannot expand a supplied restoration allowance while checking empty storage', async () => {
  const bundle = await snapshot('original'), allowance = {bytes: bundle.length - 1, values: 1}
  const opening = History.open(new MemoryStore(), () => 'unused', {bundle, bundleLimits: allowance})
  allowance.bytes = bundle.length
  await assert.rejects(opening, /byte limit/i)
})

test('composition validation and destination restoration use the same supplied machine snapshot', async () => {
  const original = await snapshot('original'), replacement = await snapshot('replaced')
  assert.equal(original.length, replacement.length)
  const supplied = Buffer.from(original), destination = new MemoryStore(), observed: Uint8Array[] = []
  const machine = await compose(destination, async candidate => {
    observed.push(await candidate.export())
    supplied.set(replacement)
    return []
  }, 1, {bundle: supplied})
  try {
    assert.equal(observed.length, 2)
    assert.deepEqual(observed, [original, original])
    assert.deepEqual(await machine.export(), original)
  } finally {await machine.close()}
})

test('composition retains the selected restoration allowance across semantic validation', async () => {
  const bundle = await snapshot('original'), allowance = {bytes: bundle.length, values: 1}
  const machine = await compose(new MemoryStore(), () => {
    allowance.bytes = 1
    return []
  }, 1, {bundle, bundleLimits: allowance})
  try {assert.deepEqual(await machine.export(), bundle)} finally {await machine.close()}
})
