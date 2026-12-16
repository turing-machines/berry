import {setTimeout as delay} from 'node:timers/promises'
import {readFile} from 'node:fs/promises'
import {createRequire} from 'node:module'

// Keep the standalone build's configuration and HTTP lifecycle. An isolated
// launcher asks the kernel for a port and learns the actual listener from Next.
const dir = import.meta.dirname
process.chdir(dir)
process.env.NODE_ENV = 'production'
const {config} = JSON.parse(await readFile(new URL('./.next/required-server-files.json', import.meta.url), 'utf8'))
process.env.__NEXT_PRIVATE_STANDALONE_CONFIG = JSON.stringify(config)
const require = createRequire(import.meta.url)
require('next')
const {startServer} = require('next/dist/server/lib/start-server')
const keepAliveTimeout = Number.parseInt(process.env.KEEP_ALIVE_TIMEOUT ?? '', 10)
await startServer({dir, config, isDev: false, hostname: process.env.HOSTNAME || '0.0.0.0',
  port: Number(process.env.PORT ?? 3000), ...(keepAliveTimeout >= 0 && {keepAliveTimeout})})
const origin = 'http://127.0.0.1:' + process.env.PORT
const deadline = AbortSignal.timeout(30000)
try {
  for (;;) {
    deadline.throwIfAborted()
    if (await fetch(origin + '/publication.json', {signal: AbortSignal.any([deadline, AbortSignal.timeout(1000)])})
      .then(response => response.ok, () => false)) break
    await delay(100, undefined, {signal: deadline})
  }
  process.send?.({ready: true, url: origin})
} catch (error) {
  console.error('Documentation readiness failed', error)
  process.exit(1)
}
