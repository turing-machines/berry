import assert from 'node:assert/strict'
import type {DesktopSession} from '../windows/session.ts'

export default async function run(session: DesktopSession) {
  const {page, expect, api, signal} = session
  await page.getByRole('button', {name: 'Agents', exact: true}).click()
  await page.getByRole('button', {name: 'Open studio', exact: true}).click()
  const composer = page.getByRole('textbox', {name: 'Message', exact: true})
  const send = async (text: string) => {await expect(composer).toBeEditable(); await composer.fill(text); await composer.press('Enter')}
  const passes = []
  for (let pass = 0; pass < 2; pass++) {
    await send(pass ? 'Измени первую сцену' : 'Сделай клип')
    const instance = await session.wait(async () => (await api.instances(signal)).find(item => item.name === 'studio'), value => !!value)
    const pending = await session.wait(() => api.inspect(instance!.executionId, signal), value => value.waitingInput
      && value.calls.filter(call => call.childId && ['video_studio', 'revise_shot'].includes(call.target!.definition.name)).length === pass + 1)
    const worker = pending.calls.filter(call => call.childId && ['video_studio', 'revise_shot'].includes(call.target!.definition.name)).at(-1)!
    assert.equal(worker.outcome, null)
    await send('Статус?')
    await expect(page.getByText('Чат отвечает, пока сцена ещё создаётся.', {exact: true}).last()).toBeVisible()
    assert.equal((await api.inspect(worker.childId!, signal)).outcome, null)
    await session.evidence.save('pending-' + pass + '.png', await page.screenshot(), 'image/png')
    await send('Продолжай')
    await expect(page.getByText('Фоновая работа завершилась: completed', {exact: true})).toHaveCount(pass + 1)
    assert.equal((await api.inspect(worker.childId!, signal)).outcome?.status, 'completed')
    passes.push({pending: true, reply: true, completed: true})
  }
  await session.evidence.json('result', {passes})
}
