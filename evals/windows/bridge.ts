import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {setTimeout as delay} from 'node:timers/promises'
import {DesktopSession, type DesktopConfiguration} from './session.ts'
import {writeJson} from '../evidence.ts'
import {sourcePath} from '../snapshot.ts'

const config = JSON.parse(await readFile(process.argv[2]!, 'utf8')) as DesktopConfiguration
const session = new DesktopSession(config)
let failure: unknown, polling = false
const cancellation = setInterval(async () => {
  if (polling) return
  polling = true
  try {
    if (await readFile(join(config.directory, 'cancel.json'), 'utf8').catch(error => {if (error.code !== 'ENOENT') throw error})) session.cancel()
  } catch (error) {failure ??= error; session.cancel()}
  finally {polling = false}
}, 100)

try {
  await session.launch()
  await writeJson(join(config.directory, 'ready.json'), {origin: new URL(session.page.url()).origin, profile: session.profile})
  let command
  while (!command) {
    session.signal.throwIfAborted()
    command = await readFile(join(config.directory, 'command.json'), 'utf8').then(JSON.parse).catch(error => {
      if (error.code !== 'ENOENT') throw error
    })
    if (!command) await delay(100, undefined, {signal: session.signal})
  }
  const module = sourcePath(config.source, command.module)
  const journey = await import(pathToFileURL(join(config.source, module)).href)
  if (command.connection) await session.connectRemote(command.connection)
  await journey.default(session, command.input)
  session.throwIfFailed()
} catch (error) {failure = error; process.exitCode = 1}
finally {clearInterval(cancellation); await session.finish(failure)}
