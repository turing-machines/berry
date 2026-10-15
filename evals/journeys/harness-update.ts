import assert from 'node:assert/strict'
import {copyFile, mkdir, readFile, utimes, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import type {DesktopSession} from '../windows/session.ts'
import {allAgents, history} from '../../tests/fixtures/client-navigation.ts'
import {readHarnesses} from '../../server/harnesses.ts'

// A real Windows executable speaks the independent ACP fixture protocol. Only
// the peer's inference is controlled; discovery, update, login and restart use
// the installed application's ordinary owners and isolated persistent profile.
export default async function run(session: DesktopSession) {
  const {page, expect} = session
  await session.connectLocal()
  const bin = join(session.profile, '.local', 'bin'), executable = join(bin, 'opencode.exe')
  await mkdir(bin, {recursive: true})
  await copyFile(process.execPath, executable)
  await writeFile(join(session.workspace, 'acp'), await readFile(new URL('../../tests/fixtures/acp-peer.mjs', import.meta.url)))
  await writeFile(join(session.profile, 'require-login'), '')
  await writeFile(join(session.profile, 'terminal-login'), '')
  const scan = async () => readHarnesses(await session.api.resource('harnesses', session.signal, {action: 'refresh'}))
  const found = (await scan()).candidates.find(item => item.title === 'OpenCode' && item.path === executable)!
  assert.ok(found)
  await allAgents(page)
  await page.getByRole('button', {name: `Add OpenCode from ${found.location}`, exact: true}).click()
  await page.getByRole('button', {name: 'Add and open OpenCode', exact: true}).click()
  await expect(page.getByText('Sign in to Independent peer', {exact: true}).first()).toBeVisible({timeout: 45000})
  // Human authentication must not own the entire agent selector.
  await allAgents(page)
  const installed = (await scan()).candidates.find(item => item.id === found.id)!.installed!
  await expect(page.getByTestId('agent-' + installed).getByRole('button', {name: 'Open OpenCode', exact: true})).toBeEnabled()
  await page.getByTestId('agent-' + installed).getByRole('button', {name: 'Open OpenCode', exact: true}).click()
  const question = page.getByRole('button', {name: 'Answer question', exact: true})
  await expect(question.last()).toBeVisible()
  await question.last().click()
  await expect(page.getByRole('radio', {name: 'Native subscription', exact: true})).toBeEnabled()
  await page.getByRole('radio', {name: 'Native subscription', exact: true}).click()
  await page.getByRole('button', {name: 'Send answers', exact: true}).click()
  await page.getByRole('button', {name: 'Take terminal control', exact: true}).click()
  await expect(page.getByLabel('Terminal input', {exact: true})).toBeVisible()
  await page.getByLabel('Terminal input', {exact: true}).fill('controlled-authorization')
  await page.getByRole('button', {name: 'Send to terminal', exact: true}).click()
  await expect(page.getByText('Sign-in process finished. Continue below.', {exact: true})).toBeVisible()
  await page.getByRole('button', {name: 'Continue after sign-in', exact: true}).click()
  const composer = page.getByRole('textbox', {name: 'Message', exact: true})
  const send = async (text: string, reply: string) => {
    await composer.fill(text)
    await page.getByRole('button', {name: 'Send', exact: true}).click()
    await expect(page.getByText(reply, {exact: true})).toBeVisible({timeout: 45000})
  }
  const instances = async () => (await session.api.instances(session.signal)).filter(item => item.agentId === installed)
  await send('First chat before update', 'Reply 1: First chat before update')
  const first = (await instances())[0]!
  await composer.fill('First retained draft')
  await allAgents(page)
  await page.getByTestId('agent-' + installed).getByRole('button', {name: 'Manage OpenCode', exact: true}).click()
  await page.getByRole('button', {name: 'New conversation with OpenCode', exact: true}).click()
  await send('Second chat before update', 'Reply 1: Second chat before update')
  const second = (await instances()).find(item => item.id !== first.id)!
  await composer.fill('Second retained draft')
  const originals = await Promise.all([first, second].map(item => session.historyRecords(item.id)))
  // A new reviewed executable observation takes the same production path as
  // changed native bytes without rewriting a live Windows executable image.
  const stamp = new Date(Date.now() + 2000)
  await utimes(executable, stamp, stamp)
  assert.equal((await scan()).candidates.find(item => item.id === found.id)!.changed, true)
  await allAgents(page)
  await page.getByRole('button', {name: `Review update for OpenCode from ${found.location}`, exact: true}).click()
  await page.getByRole('button', {name: 'Update connection for OpenCode', exact: true}).click()
  await expect(page.getByText(/Applying your update and reconnecting|Restoring your conversations|Preparing your updated connections|Reconnecting your workspace/).first()).toBeVisible({timeout: 45000})
  await expect(page.getByRole('button', {name: `Manage access for OpenCode from ${found.location}`, exact: true})).toBeEnabled({timeout: 90000})
  await session.attachLocal()
  await session.wait(instances, items => items.length === 2 && items.every(item => item.available))
  for (const [index, item] of [first, second].entries()) {
    await history(page)
    await page.getByTestId('instance-' + item.id).getByRole('button', {name: 'Open instance of OpenCode', exact: true}).click()
    await expect(composer).toHaveValue(index === 0 ? 'First retained draft' : 'Second retained draft')
    await send(`Chat ${index} after update`, `Reply 2: Chat ${index} after update`)
    const records = await session.historyRecords(item.id)
    assert.deepEqual(records.slice(0, originals[index]!.length), originals[index])
  }
  await page.reload()
  await session.attachLocal()
  assert.deepEqual((await instances()).map(item => item.id).sort(), [first.id, second.id].sort())
  const trace = (await readFile(join(session.profile, 'native.log'), 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  const prompts = trace.filter(item => item.type === 'prompt')
  assert.equal(prompts.length, 4)
  assert.equal(prompts[0].native, prompts[2].native)
  assert.equal(prompts[1].native, prompts[3].native)
  assert.notEqual(prompts[0].native, prompts[1].native)
  await session.evidence.save('updated-chats.png', await page.screenshot(), 'image/png')
  await session.evidence.json('result', {login: true, selectorDuringLogin: true, progress: true,
    existingChats: true, nativeContinuity: true, drafts: true, originalHistory: true, reload: true, prompts: prompts.length})
}
