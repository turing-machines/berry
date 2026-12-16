import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {digest, writeJson} from '../evidence.ts'
import {identity} from './process.ts'
import {runNight, type NightPlan} from './runner.ts'

const directory = process.argv[2]!
const plan: NightPlan = JSON.parse(await readFile(join(directory, 'plan.json'), 'utf8'))
const accepted = JSON.parse(await readFile(join(directory, 'started.json'), 'utf8'))
if (accepted.plan !== digest(JSON.stringify(plan))) throw new Error('Nightly plan changed after launch admission')
const controller = new AbortController()
process.once('SIGTERM', () => controller.abort(new Error('Supervisor received SIGTERM')))
process.once('SIGINT', () => controller.abort(new Error('Supervisor received SIGINT')))
await writeJson(join(directory, 'owner.json'), {...await identity(), plan: accepted.plan})
const environment = Object.fromEntries(['OPENROUTER_API_KEY', 'SERPER_API_KEY'].flatMap(key => process.env[key] ? [[key, process.env[key]!]] : []))
const result = await runNight(plan, directory, environment, controller.signal, accepted.initialUSD ?? '0')
process.exitCode = result.status === 'completed' ? 0 : 1
