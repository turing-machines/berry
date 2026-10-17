import {allAgents} from '../../tests/fixtures/client-navigation.ts'
import assert from 'node:assert/strict'
import type {DesktopSession} from '../windows/session.ts'
import type {ComponentSnapshot} from '../../machine/components.ts'
import type {Json} from '../../machine/memory/value.ts'
import {buildComposition} from '../../native/build.ts'
import {packageBundle} from '../../machine/package.ts'

type Configuration = {configuration: {packages: {id?: string; package: string; config?: Json; preparation?: string}[]}; versions: Record<string, number>}

export default async function run(session: DesktopSession) {
  await session.connectLocal()
  const read = () => session.api.resource('configuration', session.signal) as Promise<Configuration>
  const select = (id: string, version: number, selection: Json) => session.api.resource('configuration', session.signal, {id, version, selection}) as Promise<Configuration>
  const reopen = async () => {await session.close(); await session.launch(); await session.attachLocal()}
  const initial = await read()
  assert.ok(initial.configuration.packages.some(item => item.package === 'berry/serper@1'))
  const source = "---\nname: partial_witness\ndescription: Available work with an optional search component\nlanguage: javascript\ntools: [serper.search]\n---\nexport default (input, tools) => input === \"search\" ? tools[\"serper.search\"]({query: \"must never dispatch\"}) : \"available result\"\n"
  const content = await session.api.admit(packageBundle(buildComposition([{path: 'agent.md', content: source}], 'partial_witness', [], ["serper.search"]),
    {name: 'test/configuration-witness', version: '1'},
    {partial_witness: {title: 'partial_witness', description: 'Available work with an optional search component', entry: 'partial_witness'}}), session.signal)
  const prepared = await session.api.prepare(content, ["serper.search"], session.signal)
  await select('partial-witness', 0, {package: content, preparation: prepared.root})
  const selection = (await session.api.installations(session.signal)).find(item => item.id === 'partial-witness')!
  const run = async (input: string, request: string) => {
    const {executionId: execution} = await session.api.invoke(prepared.root, 'partial_witness', request, session.signal, input)
    return session.wait(() => session.api.inspect(execution, session.signal), value => value.outcome !== null)
  }
  const before = await run('ready', 'before-removal')
  assert.deepEqual(before.outcome, {status: 'completed', content: 'available result'})
  const configured = await select('browser', initial.versions.browser!, {package: 'berry/playwright-browser@1', config: {headless: false}})
  await session.evidence.save('configured', Buffer.from(JSON.stringify(configured)), 'application/json')
  await select('serper', initial.versions.serper!, null)
  await reopen()
  const removed = await read()
  assert.ok(!removed.configuration.packages.some(item => item.package === 'berry/serper@1'))
  assert.deepEqual(removed.configuration.packages.find(item => item.package === 'berry/playwright-browser@1')!.config, {headless: false})
  const agent = (await session.api.info(session.signal)).agents.find(item => item.name === 'partial_witness')!
  assert.equal(agent.available, true)
  assert.match(agent.reason!, /Work may be incomplete.*serper\.search/)
  assert.deepEqual(agent.selection, selection)
  await allAgents(session.page)
  await session.expect(session.page.getByText('Some tools need attention', {exact: true}).first()).toBeVisible()
  await session.page.getByRole('button', {name: 'Manage partial_witness', exact: true}).click()
  await session.page.getByRole('button', {name: 'Technical details', exact: true}).click()
  await session.expect(session.page.getByText(agent.reason!, {exact: true}).first()).toBeVisible()
  await session.evidence.save('warning.png', await session.page.screenshot({fullPage: true}), 'image/png')
  assert.deepEqual((await run('ready', 'after-removal')).outcome, before.outcome)
  const refused = await run('search', 'missing-search')
  assert.equal(refused.calls.length, 1)
  assert.equal(refused.calls[0]!.target!.id, "serper.search")
  assert.match(JSON.stringify(refused.outcome), /resource_unavailable/)
  const components = await session.api.resource('components', session.signal) as ComponentSnapshot
  assert.equal(components.selections.find(item => item.id === 'serper')!.selection, null)
  await session.evidence.save('removed', Buffer.from(JSON.stringify({configuration: removed, agent, before, refused})), 'application/json')
  await select('serper', removed.versions.serper!, {package: 'berry/serper@1'})
  await reopen()
  const returned = (await session.api.info(session.signal)).agents.find(item => item.name === 'partial_witness')!
  assert.equal(returned.available, true)
  assert.equal(returned.reason, undefined)
  assert.deepEqual(returned.selection, selection)
  assert.deepEqual((await session.api.inspect(before.id, session.signal)).outcome, before.outcome)
  await session.evidence.save('restored', Buffer.from(JSON.stringify({configuration: await read(), agent: returned})), 'application/json')
  // The two available branches make no calls. The only Tool attempt above has
  // an explicit missing-resource refusal, so it never reaches a search provider.
  assert.equal(before.calls.length, 0)
  await session.evidence.json('result', {configurationRetained: true, selectionRetained: true, warningVisible: true,
    missingCallRefused: true, availableWorkCompleted: true, restored: true, externalCalls: 0})
}
