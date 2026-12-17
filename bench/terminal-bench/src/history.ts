import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {publishFile} from '../../../adapters/files/publish.ts'
import {historySequence} from '../../../adapters/history/json-sequence.ts'
import {historyLimits} from '../../../host/execution-limits.ts'
import {HostStorage} from '../../../host/host-storage.ts'
import {packageLimits} from '../../../host/package-limits.ts'
import {SessionCatalog} from '../../../sdk/node/runtime.ts'
import {historyQueries} from '../../../runtime/observations/history-search.ts'

const localOperator = 'operator'
const logs = process.argv[2]!
const {runtimeId, sessionId} = JSON.parse(await readFile(join(logs, 'execution.json'), 'utf8'))
const signal = AbortSignal.timeout(120_000)
await HostStorage.observe(runtimeId, join(logs, 'runtime.sqlite'), historyLimits(packageLimits.valueBytes).valueBytes, signal, async storage => {
  const catalog = new SessionCatalog(storage.runtimeId, 'report', storage, undefined, undefined, historyQueries())
  const entries = historySequence.encode({url: storage.runtimeId, history: {
    readEntries: (id, page, active) => catalog.history(localOperator, id, page, active),
  }}, sessionId, signal)
  await publishFile(join(logs, 'history.json-seq'), entries, 'replace', signal)
  const {status, model, config, usage} = await catalog.read(localOperator, sessionId, signal, 'model')
  process.stdout.write(JSON.stringify({status, model, effort: config?.effort, usage}) + '\n')
})
