import assert from 'node:assert/strict'
import {readdir, readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {scenario} from '../../scenario.ts'
import {MachineDriver} from '../../drivers/machine.ts'
import {trajectory} from '../../graders/trajectory.ts'
import {deliver, openBuilder} from '../agent-builder/deliver.ts'
import {sorted, writeFiles} from './support.ts'

const goal = `Create, install and schedule a workflow agent named feed_digest.
Input: an object {folder: string} naming a workspace folder where items arrive as .txt files. The first line of an item is "id: <id>", the second is "title: <title>", and the rest is its text.
On each run, find the items whose id has not been included in any earlier digest, across runs and restarts. When there is none, do nothing: no model call and no file. Otherwise write one new file digests/digest-<n>.md, where n numbers the digests from 1. Its first line is "# Digest <n>". Then it has one line per new item, in id order, of the form "- <id>: <summary>", where the summary is one sentence of at most 25 words written by a generation routine. Remember the included ids.
Return an object {digest: the new file name or null, items: [the ids included in this run]}.
Then create a schedule named feed-digest that runs feed_digest with {folder: "feed"} every 15 seconds, for at most 400 runs, starting now, and leave it active.
It needs no conversation or graphical interface. Use the folder samples/feed for your own tests. When you deliver, the folder feed must hold none of your test items and the folder digests none of your test digests, and the workflow must not remember test ids: I will add real items to feed after delivery.`

type Item = Readonly<{id: string; title: string; text: string}>
const item = (id: string, title: string, text: string): Item => ({id, title, text})
const file = (value: Item) => `id: ${value.id}\ntitle: ${value.title}\n${value.text}\n`
const samples = [item('s-101', 'Library extends opening hours', 'The city library will stay open until nine in the evening on weekdays from next month after a successful trial period.'),
  item('s-102', 'Bridge repairs begin', 'Repair work on the river bridge starts on Monday and will close one lane for about three weeks.')]
const batches: readonly (readonly Item[])[] = [
  [item('a-201', 'Farmers market moves', 'The Saturday farmers market moves to the old station square while the main street is repaved this spring.'),
    item('a-202', 'New bus line', 'A new bus line will connect the hospital with the northern suburbs every twenty minutes from the first of June.'),
    item('a-203', 'School solar roof', 'The primary school finished installing solar panels that are expected to cover a third of its electricity use.'),
    item('a-204', 'Water pipe replaced', 'Engineers replaced a sixty-year-old water main under Mill Lane; pressure has returned to normal for all households.')],
  [item('b-301', 'Museum free day', 'The local history museum offers free entry on the last Sunday of every month starting this month.'),
    item('b-302', 'Cycle path opens', 'The riverside cycle path between the park and the harbor opened today after eight months of construction.'),
    item('b-303', 'Recycling schedule', 'Glass and paper will now be collected on alternating Thursdays instead of every second Monday.')],
  [item('c-401', 'Playground rebuilt', 'Volunteers rebuilt the playground on Elm Street with new swings and a climbing frame funded by donations.'),
    item('c-402', 'Night market', 'A monthly night market with food stalls and live music will start on the harbor promenade in July.')],
]
type Schedule = {id: string; status: string; runs: number; executionId?: string; configuration: {name: string; entry: string; root: {$ref: string}; input?: {folder?: string}; interval: number}}

export default scenario({
  id: 'workflow-feed-digest', version: '1', boundary: 'api', modelMode: 'live',
  timeoutMs: 3000000, evidenceBytes: 536870912,
  description: 'The builder delivers and schedules a digest workflow; unseen items arriving in three batches each appear in exactly one digest, idle occurrences use no model, and the schedule continues after a restart.',
  async run(context) {
    const driver = await MachineDriver.open(context, 'examples/machines/agent-builder/machine.yaml')
    await writeFiles(context, Object.fromEntries(samples.map(value => [`samples/feed/${value.id}.txt`, file(value)])))
    const delivered = await deliver(context, driver, await openBuilder(context, driver), 'create', goal, 'feed_digest')
    const schedules = async () => ((await driver.api.resource('schedules', context.signal)) as {items: Schedule[]}).items
      .filter(schedule => schedule.configuration.entry === delivered.entry && schedule.configuration.root.$ref === delivered.root && schedule.status === 'active')
    const digests = async () => sorted(await readdir(join(context.workspace, 'digests')).catch(() => []))
    const active = await schedules()
    await context.evidence.json('schedule', active)
    assert.equal(active.length, 1, 'exactly one active schedule runs the delivered workflow')
    assert.equal(active[0]!.configuration.input?.folder, 'feed')
    assert.equal(active[0]!.configuration.interval, 15000)
    assert.deepEqual(await digests(), [], 'the delivery holds digests of the builder\'s own tests')
    assert.deepEqual((await readdir(join(context.workspace, 'feed')).catch(() => [])).filter(name => name.endsWith('.txt')), [], 'the delivery feed holds test items')
    const runs = async () => (await schedules())[0]?.runs ?? -1
    const occurrences = async (count: number) => {
      const start = await runs(), deadline = Date.now() + 180000
      while (await runs() < start + count) { assert.ok(Date.now() < deadline, 'the schedule stopped delivering occurrences'); await delay(1000, undefined, {signal: context.signal}) }
    }
    const observed: unknown[] = []
    for (const [index, batch] of batches.entries()) {
      // The third batch arrives after the machine was closed and opened again.
      if (index === 2) await driver.reopen()
      const before = await digests()
      await writeFiles(context, Object.fromEntries(batch.map(value => [`feed/${value.id}.txt`, file(value)])))
      const deadline = Date.now() + 240000
      while (!(await digests()).some(name => !before.includes(name))) {
        assert.ok(Date.now() < deadline, `no digest appeared for batch ${index + 1}`)
        await delay(2000, undefined, {signal: context.signal})
      }
      // Let two more occurrences pass: an idle workflow writes nothing and calls no model.
      await occurrences(2)
      const names = (await digests()).filter(name => !before.includes(name))
      assert.deepEqual(names, [`digest-${before.length + 1}.md`], `batch ${index + 1}: exactly one new digest with the next number`)
      const lines = (await readFile(join(context.workspace, 'digests', names[0]!), 'utf8')).trim().split(/\r?\n/).filter(line => line.trim())
      assert.equal(lines[0], `# Digest ${before.length + 1}`)
      const entries = lines.slice(1).map(line => /^- ([^:]+): (.+)$/.exec(line))
      assert.ok(entries.every(Boolean), `batch ${index + 1}: malformed digest lines: ${lines.slice(1).join(' | ')}`)
      assert.deepEqual(entries.map(entry => entry![1]), batch.map(value => value.id), `batch ${index + 1}: exactly the new items, in id order`)
      for (const entry of entries) { const words = entry![2]!.trim().split(/\s+/).length; assert.ok(words >= 3 && words <= 28, `summary of ${entry![1]} has ${words} words`) }
      const idle = (await schedules())[0]!
      const calls = idle.executionId ? (await driver.api.calls(idle.executionId, context.signal)).calls.map(call => call.name) : []
      assert.ok(!calls.includes('generate'), `an idle occurrence called a model: ${JSON.stringify(calls)}`)
      observed.push({batch: index + 1, digest: names[0], lines, idleCalls: calls})
    }
    await context.evidence.json('digests', observed)
    await context.evidence.json('acceptance', {passed: true, delivered})
  },
  graders: [trajectory, {id: 'workflow-delivery', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{passed: boolean}>('acceptance')
    return {status: result.passed ? 'pass' : 'fail', explanation: 'The delivered scheduled workflow digested three batches of unseen items exactly once each, stayed idle without inference between them and continued after the machine was reopened.',
      evidence: ['create/work', 'create/agents', 'schedule', 'digests', 'acceptance']}
  }}],
})
