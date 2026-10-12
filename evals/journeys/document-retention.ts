import assert from 'node:assert/strict'
import {dirname, join} from 'node:path'
import {pathToFileURL} from 'node:url'
import type {DesktopSession} from '../windows/session.ts'
import {documentRetention} from '../fixtures/document-retention.ts'

export default async function run(session: DesktopSession) {
  assert.equal(process.platform, 'win32')
  // Execute the distributed runtime's owners with its own Node, then verify
  // its ordinary application still restores. All model responses are local.
  const root = join(dirname(process.execPath), '../host')
  const load = (path: string) => import(pathToFileURL(join(root, path)).href)
  const results = []
  for (const nested of [false, true]) results.push(await documentRetention(nested, load, session.log))
  await session.connectLocal()
  const before = await session.api.info(session.signal)
  await session.close(); await session.launch(); await session.attachLocal()
  const after = await session.api.info(session.signal)
  assert.equal(before.machineId, after.machineId)
  assert.equal(before.generation, after.generation)
  await session.evidence.json('result', {results, restartRetained: true})
}
