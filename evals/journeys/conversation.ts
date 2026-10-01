import type {DesktopSession} from '../windows/session.ts'

export default async function run(session: DesktopSession, input: {prompt: string; expected: string; agent: string}) {
  await session.connectLocal()
  const {page, expect} = session
  const openAgent = async () => {
    if (input.agent === 'assistant') return
    const agent = (await session.api.info(session.signal)).agents.find(item => item.name === input.agent)
    if (!agent) throw new Error('Configured agent is unavailable: ' + input.agent)
    await session.page.getByRole('button', {name: 'Agents', exact: true}).click()
    await session.page.getByRole('button', {name: `Open ${agent.title ?? agent.name}`, exact: true}).click()
  }
  await openAgent()
  const composer = page.getByRole('textbox', {name: 'Message', exact: true})
  await expect(composer).toBeEditable()
  await session.evidence.json('user-input', input)
  await composer.fill(input.prompt); await composer.press('Enter')
  // Exclude the user's bubble: a matching prompt is not an agent answer.
  const instance = await session.wait(() => session.api.instances(session.signal), values => values.some(item => item.name === input.agent))
  const execution = instance.find(item => item.name === input.agent)!.executionId
  const output = await session.wait(() => session.api.read(execution, 0, session.signal), page =>
    page.records.some(record => record.direction === 'output' && JSON.stringify(record.content).includes(input.expected)))
  await expect(page.getByText(input.expected, {exact: true}).last()).toBeVisible({timeout: Math.max(1, session.deadline - Date.now())})
  await session.wait(() => session.api.inspect(execution, session.signal), view => view.status === 'idle' || view.outcome !== null)
  const before = await session.api.info(session.signal)
  await session.close(); await session.launch(); await session.attachLocal()
  await expect(page.isClosed()).toBe(true)
  await openAgent()
  const restored = (await session.api.instances(session.signal)).find(item => item.name === input.agent)
  await expect(restored?.executionId).toBe(execution)
  await expect(session.page.getByText(input.expected, {exact: true}).last()).toBeVisible()
  const after = await session.api.info(session.signal)
  await session.evidence.json('restart', {before: before.machineId, after: after.machineId, execution})
  await session.evidence.json('result', {expected: input.expected, text: await session.page.locator('body').innerText(), records: output.records})
}
