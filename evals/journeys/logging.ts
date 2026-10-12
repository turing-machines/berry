import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import type {DesktopSession} from '../windows/session.ts'
import {parseLog, type LogRecord} from '../../utils/log.ts'

export default async function run(session: DesktopSession) {
  await session.connectLocal()
  assert.equal(await session.page.evaluate('window.berry.diagnostic("private-logging-diagnostic-input")'), false)
  const original = await session.api.info(session.signal)
  // A refused resource request has no provider dispatch or accepted input.
  await assert.rejects(session.api.resource('private-logging-sentinel', session.signal, {secret: 'private-logging-password'}))
  await session.page.evaluate(() => window.dispatchEvent(new ErrorEvent('error', {error: new TypeError('private-renderer-sentinel')})))
  await session.close()
  const first: Record<string, LogRecord[]> = {}
  const read = async (name: string, path: string) => {
    const text = await readFile(join(session.profile, path), 'utf8')
    assert.equal(/private-logging-|private-renderer-/.test(text), false)
    await session.evidence.text(name, text)
    return text.trimEnd().split('\n').map(line => {const record = parseLog(line); assert.ok(record); return record})
  }
  first.desktop = await read('logs/desktop-first', 'logs/desktop.jsonl')
  first.runtime = await read('logs/runtime-first', 'machine/logs/runtime.jsonl')
  assert.ok(first.desktop.some(record => record.name === 'desktop.ready'))
  assert.ok(first.desktop.some(record => record.name === 'client.failure' && record.attributes.errorType === 'TypeError'))
  assert.ok(first.runtime.some(record => record.name === 'http.request' && record.attributes.statusCode === 404))
  for (const records of Object.values(first)) {
    assert.ok(records.some(record => record.name === 'process.stopped'))
    assert.ok(records.every(record => typeof record.attributes.artifactId === 'string'))
  }
  await session.launch(); await session.attachLocal()
  const restored = await session.api.info(session.signal)
  assert.equal(restored.machineId, original.machineId); assert.equal(restored.generation, original.generation)
  // Capture the original machine while its API still owns the profile. Final
  // file-output inspection happens after its ordinary, joined shutdown.
  await session.capture()
  await session.close()
  const final = {desktop: await read('logs/desktop-final', 'logs/desktop.jsonl'), runtime: await read('logs/runtime-final', 'machine/logs/runtime.jsonl')}
  for (const [name, records] of Object.entries(final)) {
    assert.deepEqual(records.slice(0, first[name]!.length), first[name])
    const starts = records.filter(record => record.name === 'process.started')
    assert.equal(starts.length, 2); assert.notEqual(starts[0]!.attributes.runId, starts[1]!.attributes.runId)
    assert.equal(starts[0]!.attributes.artifactId, starts[1]!.attributes.artifactId)
  }
  await session.evidence.json('result', {machineId: original.machineId, generation: original.generation,
    restartRetained: true, payloadExcluded: true, rendererFailureObserved: true, diagnosticAdmissionRefused: true,
    desktopRecords: final.desktop.length, runtimeRecords: final.runtime.length})
}
