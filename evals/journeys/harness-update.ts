import assert from 'node:assert/strict'
import {copyFile, mkdir, readFile, realpath, rmdir, symlink, utimes, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import type {DesktopSession} from '../windows/session.ts'
import {allAgents, history} from '../../tests/fixtures/client-navigation.ts'
import {readHarnesses} from '../../server/harnesses.ts'

// A real Windows executable speaks the independent ACP fixture protocol. Only
// the peer's inference is controlled; discovery, update, login and restart use
// the installed application's ordinary owners and isolated persistent profile.
// The command directory is a junction into an installation directory, so the
// same command can later start another installation, as a reinstall does.
export default async function run(session: DesktopSession) {
  const {page, expect} = session
  await session.connectLocal()
  const local = join(session.profile, '.local'), bin = join(local, 'bin'), executable = join(bin, 'opencode.exe')
  const install = async (name: string) => {
    const directory = join(session.profile, 'opencode-installations', name)
    await mkdir(directory, {recursive: true})
    await copyFile(process.execPath, join(directory, 'opencode.exe'))
    return realpath(join(directory, 'opencode.exe'))
  }
  await mkdir(local, {recursive: true})
  const original = await install('1')
  await symlink(join(original, '..'), bin, 'junction')
  await writeFile(join(session.workspace, 'acp'), await readFile(new URL('../../tests/fixtures/acp-peer.mjs', import.meta.url)))
  await writeFile(join(session.profile, 'require-login'), '')
  await writeFile(join(session.profile, 'terminal-login'), '')
  const scan = async () => readHarnesses(await session.api.resource('harnesses', session.signal, {action: 'refresh'}))
  const found = (await scan()).candidates.find(item => item.title === 'OpenCode' && item.path === executable)!
  assert.ok(found)
  await allAgents(page)
  await page.getByRole('button', {name: `Add OpenCode from ${found.location}`, exact: true}).click()
  await expect(page.getByText('Sign in to OpenCode', {exact: true}).first()).toBeVisible({timeout: 45000})
  // Human authentication must not own the entire agent selector.
  await allAgents(page)
  const installed = (await scan()).candidates.find(item => item.id === found.id)!.installed!
  await expect(page.getByTestId('agent-' + installed).getByRole('button', {name: 'Open OpenCode', exact: true})).toBeEnabled()
  await page.getByTestId('agent-' + installed).getByRole('button', {name: 'Open OpenCode', exact: true}).click()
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
  const openChat = async (id: string) => {
    await history(page)
    await page.getByTestId('instance-' + id).getByRole('button', {name: 'Open OpenCode', exact: true}).click()
  }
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

  // The installed program updates itself in place: a new executable identity
  // at the approved installation. Berry uses it without a notice or review.
  const stamp = new Date(Date.now() + 2000)
  await utimes(executable, stamp, stamp)
  const updated = (await scan()).candidates.find(item => item.id === found.id)!
  assert.deepEqual(updated.changes?.map(change => [change.kind, change.review]), [['updated', false]])
  await allAgents(page)
  await expect(page.getByRole('button', {name: `Review update for OpenCode from ${found.location}`, exact: true})).toHaveCount(0)
  await expect(page.getByText('Update available', {exact: true})).toHaveCount(0)
  await page.getByTestId('agent-' + installed).getByRole('button', {name: 'Manage OpenCode', exact: true}).click()
  await expect(page.getByTestId('agent-change-updated')).toContainText('Updated on this computer · ')
  await session.evidence.save('self-update-quiet.png', await page.screenshot(), 'image/png')
  await openChat(first.id)
  await expect(composer).toHaveValue('First retained draft')
  await send('Chat 0 after self-update', 'Reply 2: Chat 0 after self-update')

  // The same command now starts another installation: Berry asks, with the reason.
  const replacement = await install('2')
  await rmdir(bin)
  await symlink(join(replacement, '..'), bin, 'junction')
  const moved = (await scan()).candidates.find(item => item.id === found.id)!
  assert.deepEqual(moved.changes?.map(change => change.kind === 'moved' ? [change.kind, change.review, change.from, change.to] : [change.kind]),
    [['moved', true, original, replacement]])
  await allAgents(page)
  const row = page.getByTestId('discovered-agent-' + found.id)
  await expect(row.getByText('Update available', {exact: true})).toBeVisible()
  await expect(row.getByTestId('agent-update-summary-' + found.id)).toHaveText('OpenCode now starts from a different installation')
  await expect(row.getByRole('button', {name: `Review update for OpenCode from ${found.location}`, exact: true})).toContainText('Review and use the new version')
  await session.evidence.save('moved-notice.png', await page.screenshot(), 'image/png')
  await row.getByRole('button', {name: `Review update for OpenCode from ${found.location}`, exact: true}).click()
  const reason = page.getByTestId('agent-update-reason')
  await expect(reason.getByText('The OpenCode command on this computer now starts a different installation.', {exact: true})).toBeVisible()
  await expect(reason.getByText(`Before: ${original}`, {exact: true})).toBeVisible()
  await expect(reason.getByText(`Now: ${replacement}`, {exact: true})).toBeVisible()
  await expect(page.getByText('Until you confirm, Berry does not start OpenCode from the new installation.', {exact: true})).toBeVisible()
  await expect(page.getByText(/^Confirming saves this update and reconnects the machine/)).toBeVisible()
  await session.evidence.save('moved-review.png', await page.screenshot(), 'image/png')
  await page.getByRole('button', {name: 'Update OpenCode', exact: true}).click()
  await expect(page.getByText(/Applying your update and reconnecting|Restoring your conversations|Applying your changes|Opening Berry/).first()).toBeVisible({timeout: 45000})
  // The saved card lasts until the machine has reopened and the list remounts.
  await expect(page.getByText('OpenCode saved', {exact: true})).toHaveCount(0, {timeout: 90000})
  await session.attachLocal()
  await allAgents(page)
  await expect(page.getByText('Update available', {exact: true})).toHaveCount(0)
  await page.getByTestId('agent-' + installed).getByRole('button', {name: 'Manage OpenCode', exact: true}).click()
  await expect(page.getByRole('button', {name: `Manage access for OpenCode from ${found.location}`, exact: true})).toBeEnabled({timeout: 90000})
  await session.wait(instances, items => items.length === 2 && items.every(item => item.available))
  assert.deepEqual((await scan()).candidates.find(item => item.id === found.id)!.changes, [])
  await openChat(second.id)
  await expect(composer).toHaveValue('Second retained draft')
  await send('Chat 1 after update', 'Reply 2: Chat 1 after update')
  await openChat(first.id)
  await send('Chat 0 after update', 'Reply 3: Chat 0 after update')
  for (const [index, item] of [first, second].entries()) {
    const records = await session.historyRecords(item.id)
    assert.deepEqual(records.slice(0, originals[index]!.length), originals[index])
  }
  await page.reload()
  await session.attachLocal()
  assert.deepEqual((await instances()).map(item => item.id).sort(), [first.id, second.id].sort())
  const trace = (await readFile(join(session.profile, 'native.log'), 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  const prompts = trace.filter(item => item.type === 'prompt')
  assert.deepEqual(prompts.map(item => item.text), ['First chat before update', 'Second chat before update', 'Chat 0 after self-update',
    'Chat 1 after update', 'Chat 0 after update'])
  assert.equal(prompts[0].native, prompts[2].native)
  assert.equal(prompts[0].native, prompts[4].native)
  assert.equal(prompts[1].native, prompts[3].native)
  assert.notEqual(prompts[0].native, prompts[1].native)
  await session.evidence.save('updated-chats.png', await page.screenshot(), 'image/png')
  await session.evidence.json('result', {login: true, selectorDuringLogin: true, selfUpdateQuiet: true, movedReason: true, progress: true,
    existingChats: true, nativeContinuity: true, drafts: true, originalHistory: true, reload: true, prompts: prompts.length})
}
