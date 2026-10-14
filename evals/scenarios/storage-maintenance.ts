import assert from 'node:assert/strict'
import {readFile, readdir} from 'node:fs/promises'
import {join} from 'node:path'
import close from './desktop-close-windows.ts'
import {scenario} from '../scenario.ts'
import {browserCaches} from '../host/storage-files.ts'

export default scenario({...close, id: 'storage-maintenance',
  description: 'Actual packaged desktop exit retires disposable caches and transferred evidence, preserving the complete collected record.',
  graders: [...close.graders, {id: 'closed-trial-retention', version: '1', required: true, async assess(evidence) {
    const {directory} = await evidence.json<{directory: string}>('desktop/location')
    const cleaned = JSON.parse(await readFile(join(directory, 'cache-cleanup.json'), 'utf8')) as {removed?: string[]; error?: string}
    assert.equal(cleaned.error, undefined)
    const remaining = await readdir(join(directory, 'profile'))
    assert.ok(browserCaches.every(name => !remaining.includes(name)))
    const retired = JSON.parse(await readFile(join(directory, 'evidence/retired.json'), 'utf8'))
    assert.equal(retired.prefix, 'desktop/')
    assert.equal((await readdir(join(directory, 'evidence/objects'))).length, 0)
    await evidence.verify()
    return {status: 'pass', explanation: 'The original desktop process exited; browser caches and transferred native evidence objects were retired. The destination record still verifies.',
      evidence: ['desktop/location', 'desktop/result', 'desktop/closed/1']}
  }}],
})
