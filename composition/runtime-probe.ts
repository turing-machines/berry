import {RuntimeCompatibility} from './runtime-compatibility.ts'
import {HostStorageClient, type StorageResult} from './host-storage.ts'
import {FileStore} from '../adapters/stores/file.ts'

// Execute this entrypoint from the staged candidate, after releasing the writer.
// No environment loading, host startup, or component construction is performed.
const shared = process.argv[2] === '--shared'
const [path, candidate, expectedHead, ...extra] = process.argv.slice(shared ? 3 : 2)
if (!path || !candidate || extra.length || shared && !process.send)
  throw new Error('Usage: runtime-probe.ts [--shared] <journal-path> <candidate-sha256> [expected-history-head]; shared inspection requires its owner IPC')
// A shared journal remains at its existing physical owner. The candidate gets
// one read-only namespace through the same storage transport as machine groups.
const storage: HostStorageClient | undefined = shared ? new HostStorageClient(message => {
  if (!process.connected) throw new Error('Inspection journal owner disconnected')
  process.send!(message, error => {if (error) storage?.disconnect(error)})
}) : undefined
const receive = (result: StorageResult) => storage?.receive(result), disconnected = () => storage?.disconnect()
if (storage) {process.on('message', receive); process.once('disconnect', disconnected)}
let reader: RuntimeCompatibility | undefined
try {
  reader = await RuntimeCompatibility.open(storage ? new FileStore(path, {readOnly: true}, storage) : path)
  process.stdout.write(JSON.stringify(reader.inspect(candidate, expectedHead)) + '\n')
} finally {
  try {try {await reader?.close()} finally {await storage?.close()}}
  finally {
    process.off('message', receive); process.off('disconnect', disconnected)
    if (storage && process.connected) process.disconnect()
  }
}
