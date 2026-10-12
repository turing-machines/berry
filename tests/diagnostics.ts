import {mkdirSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {Diagnostics} from '../evals/diagnostics.ts'
import {Logger} from '../utils/log.ts'
import {writeJson} from '../evals/evidence.ts'

let owner: Diagnostics | undefined
// A test process owns its file, including spawned fixture processes. The test
// runner provides a unique retained directory for the whole invocation.
export function testLog(): Logger {
  const directory = process.env.BERRY_TEST_LOG_DIRECTORY
  if (!directory) return Logger.silent()
  if (!owner) {
    const name = `process-${process.pid}-${randomUUID()}`
    mkdirSync(directory, {recursive: true, mode: 0o700})
    const level = process.env.BERRY_LOG ?? 'debug'
    owner = new Diagnostics(join(directory, name + '.jsonl'), level, 'test')
    const manifest = {file: process.argv[1], pid: process.pid, level, started: new Date().toISOString(), log: name + '.jsonl'}
    writeFileSync(join(directory, name + '.json'), JSON.stringify({...manifest, complete: false}) + '\n', {mode: 0o600})
    process.once('beforeExit', async () => {
      const complete = await owner!.close()
      try {await writeJson(join(directory, name + '.json'), {...manifest, complete, finished: new Date().toISOString()})}
      catch {process.stderr.write('Test diagnostic receipt could not be written: ' + name + '\n')}
      if (!complete) process.stderr.write('Test diagnostics incomplete: ' + name + '\n')
    })
  }
  return owner.log
}
