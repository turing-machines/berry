import {readFile} from 'node:fs/promises'
import {HostPoolServer} from './host-pool-server.ts'
import {hostConfiguration} from './host-configuration.ts'
import {hasKeys, isObject} from '../utils/object.ts'
import {NodeLogging} from '../adapters/log/node.ts'
import {logError} from '../utils/log.ts'

const logging = new NodeLogging({service: 'machine-pool'})
let pool: HostPoolServer | undefined
try {
  const [path, ...extra] = process.argv.slice(2)
  if (!path || extra.length) throw new Error('Usage: node composition/serve-pool.ts <private-config.json>')
  const bytes = await readFile(path)
  if (bytes.length > 16_384) throw new Error('Pool configuration exceeds 16384 bytes')
  const config: unknown = JSON.parse(bytes.toString('utf8'))
  if (!isObject(config) || !hasKeys(config, ['socket', 'root', 'bundle', 'capacity', 'codeWorkers', 'codeQueue'], ['bind', 'clientOrigin', 'storageWorkers', 'leaseMs', 'idleMs'])
    || typeof config.socket !== 'string' || typeof config.root !== 'string' || typeof config.bundle !== 'string'
    || typeof config.capacity !== 'number' || typeof config.codeWorkers !== 'number' || typeof config.codeQueue !== 'number'
    || config.storageWorkers !== undefined && typeof config.storageWorkers !== 'number'
    || config.leaseMs !== undefined && typeof config.leaseMs !== 'number'
    || config.idleMs !== undefined && typeof config.idleMs !== 'number'
    || config.bind !== undefined && config.bind !== 'loopback' && config.bind !== 'all-ipv4'
    || config.clientOrigin !== undefined && typeof config.clientOrigin !== 'string') throw new Error('Invalid pool configuration')
  const {workspaceIdentity, ...constraints} = hostConfiguration(process.env)
  if (workspaceIdentity !== undefined) throw new Error('Pool workspace identity must be supplied per activation')
  pool = new HostPoolServer({root: config.root, bundle: await readFile(config.bundle), capacity: config.capacity,
    codeWorkers: config.codeWorkers, codeQueue: config.codeQueue,
    ...(config.storageWorkers === undefined ? {} : {storageWorkers: config.storageWorkers}),
    ...(config.leaseMs === undefined ? {} : {leaseMs: config.leaseMs}),
    ...(config.idleMs === undefined ? {} : {idleMs: config.idleMs}),
    ...(config.bind ? {bind: config.bind} : {}), ...(config.clientOrigin ? {clientOrigin: config.clientOrigin} : {}),
    components: {...constraints, environment: {PATH: '/usr/bin:/bin', LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8'}}}, logging.log)
  const stopped = Promise.withResolvers<void>(), stop = () => {stopped.resolve()}
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)
  if (process.connected) process.once('disconnect', stop)
  try {
    await pool.listen(config.socket)
    console.log(JSON.stringify({contract: 'berry-host-pool-v2', incarnation: pool.incarnation}))
    await stopped.promise
  } finally {
    process.removeListener('SIGTERM', stop)
    process.removeListener('SIGINT', stop)
    process.removeListener('disconnect', stop)
    await pool.close()
  }
} catch (error) {
  logging.log.emit('error', 'pool.failed', logError(error))
  process.exitCode = 1
  await pool?.close().catch(() => {})
} finally {
  await logging.close()
}
