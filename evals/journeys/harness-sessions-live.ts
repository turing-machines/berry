import assert from 'node:assert/strict'
import {randomBytes, randomUUID} from 'node:crypto'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {setTimeout as delay} from 'node:timers/promises'
import type {DesktopSession} from '../windows/session.ts'
import type {ComponentSnapshot} from '../../machine/components.ts'
import type {Json} from '../../machine/memory/value.ts'
import {readHarnesses, readHarnessReview} from '../../server/harnesses.ts'

const execute = promisify(execFile)
type Seed = {profile: string; title: string; project: string; label: string; marker: string; nativeId: string}

async function journey(session: DesktopSession, input: {location: string; preflight?: boolean; seeds?: Seed[]}) {
  assert.equal(input.location, 'WSL · Ubuntu-22.04')
  await session.connectLocal()
  const runId = randomBytes(6).toString('hex'), projectRoot = '/tmp/berry-session-user-' + runId
  const seeds: Seed[] = input.seeds ?? ['codex', 'claude'].map(profile => ({profile,
    title: profile === 'codex' ? 'Codex' : 'Claude Code', project: projectRoot + '/' + profile,
    label: 'Berry session ' + profile + ' ' + runId, marker: 'strawberry-' + randomBytes(12).toString('hex'), nativeId: ''}))
  const wsl = async (args: string[], timeout = 180000) => {
    const pending = execute('wsl.exe', ['-d', 'Ubuntu-22.04', '--exec', ...args],
      {encoding: 'utf8', windowsHide: true, timeout, maxBuffer: 8388608, signal: session.signal})
    // Codex accepts piped prompt input even alongside its positional prompt.
    // This invocation supplies all input as arguments; close its empty pipe.
    pending.child.stdin?.end()
    return pending
  }
  await wsl(['/bin/mkdir', '-p', ...seeds.map(seed => seed.project)])
  const stages: unknown[] = []
  const save = async (stage: string, data: unknown = {}) => {
    stages.push({stage, at: new Date().toISOString(), data})
    await session.evidence.json('user-journey-' + stages.length, stages.at(-1))
  }
  const components = () => session.api.resource('components', session.signal) as Promise<ComponentSnapshot>
  // Prepare an isolated account through the same reviewed public owners as the
  // installed profile. User acceptance begins after these explicit selections.
  const found = readHarnesses(await session.api.resource('harnesses', session.signal, {action: 'refresh'}))
  for (const native of [{profile: 'codex', title: 'Codex'}, {profile: 'claude', title: 'Claude Code'}]) {
    const candidate = found.candidates.find(item => item.title === native.title && item.location === input.location
      && item.path === '/home/costa-al/.local/bin/' + native.profile)
    assert.ok(candidate, 'The selected real WSL executable must be discovered: ' + native.title)
    const review = readHarnessReview(await session.api.resource('harnesses', session.signal, {action: 'review', candidate: candidate.id}))
    const receipt = await session.api.resource('harnesses', session.signal, {action: 'add', candidate: candidate.id, review: review.review})
    await save('installed-' + native.profile, {candidate, receipt})
  }
  let snapshot = await components()
  const hosts = snapshot.selections.filter(item => item.selection?.package.id.includes('host-computer'))
  assert.equal(hosts.length, 1, 'Only the selected WSL host belongs to this trial')
  const host = hosts[0]!, selected = host.selection!
  const change = {id: host.id, version: host.version, selection: {package: selected.package.id, revision: selected.package.revision,
    enabled: true, dependencies: selected.dependencies, configuration: {...selected.configuration as object, projectRoots: seeds.map(seed => seed.project)}}}
  const review = await session.api.resource('components', session.signal, {...change, dryRun: true} as Json) as {review: string}
  await session.api.resource('components', session.signal, {...change, review: review.review} as Json)
  snapshot = await components()
  const nativeSources = snapshot.selections.filter(item => item.selection?.package.id.includes('harness')).map(item => item.id)
  assert.equal(nativeSources.length, 2)
  const extra = nativeSources.flatMap(id => [id + '.sessions'])
  await session.api.resource('components', session.signal, {action: 'permissions', version: snapshot.permissions.selected.version,
    permissions: [...new Set([...snapshot.permissions.selected.permissions, ...extra])]})
  await session.close(); await session.launch(); await session.attachLocal()
  // Bind the chosen packages against the now-active host project policy. No
  // model prompt or source rewriting occurs during this preparation.
  let info = await session.api.info(session.signal)
  const preparedNative = await session.api.preparations(session.signal)
  for (const agent of info.agents.filter(agent => seeds.some(seed => seed.title === agent.title))) {
    const prepared = preparedNative.find(item => item.root === agent.selection?.preparation)
    assert.ok(prepared, 'The selected harness must have its ordinary preparation')
    extra.push(...prepared.installation.permissions)
  }
  for (const agent of [...info.agents].sort((a, b) => Number(a.id === info.entry) - Number(b.id === info.entry))) {
    if (!agent.selection?.root) continue
    const original = (await session.api.preparations(session.signal)).find(item => item.root === agent.selection!.preparation)!
    assert.ok(original)
    const assistant = agent.id === info.entry || agent.title === 'Assistant'
    const permissions = [...new Set([...original.installation.permissions, ...(assistant ? extra : [])])]
    const prepared = await session.api.prepare(agent.selection.root, permissions, session.signal, original.installation.connections)
    assert.ok(prepared.available, prepared.reason)
    await session.api.selectInstallation(agent.selection.id, agent.selection.version, prepared.root, session.signal)
    if (agent.instanceId) {
      const current = (await session.api.instances(session.signal)).find(item => item.id === agent.instanceId)!
      if ((await session.api.conversationSettings(current.id, session.signal)).preparation !== prepared.root) {
        const update = await session.api.reviewConversationUpdate(current.id, current.executionId, prepared.root, session.signal)
        await session.api.applyConversationUpdate(update, session.signal)
      }
    }
  }
  info = await session.api.info(session.signal)
  const home = info.agents.find(agent => agent.id === info.entry || agent.title === 'Assistant')!
  assert.ok(home?.available && home.instanceId, 'Live Home must be prepared and opened')
  await session.page.getByRole('button', {name: 'Home', exact: true}).click()
  await save('ready', {home, agents: info.agents})
  if (input.preflight) {await session.evidence.json('result', {preflight: true, ready: true}); return}

  for (const seed of seeds) {
    if (seed.nativeId) continue
    const text = `${seed.label}. Это тестовый разговор. Запомни кодовую фразу ${seed.marker}. Не используй инструменты и не читай файлы. Ответь только «Запомнил».`
    const args = seed.profile === 'codex'
      ? ['/home/costa-al/.local/bin/codex', 'exec', '--json', '--sandbox', 'read-only', '--skip-git-repo-check', '-C', seed.project, text]
      : ['/usr/bin/env', '-C', seed.project, '/home/costa-al/.local/bin/claude', '-p', '--output-format', 'json', '--tools', '',
        '--max-budget-usd', '1', '--session-id', randomUUID(), text]
    await save('seed-starting-' + seed.profile, seed)
    let result
    try {result = await wsl(args)} catch (error) {
      const failure = error as {stdout?: string; stderr?: string; code?: number; signal?: string; killed?: boolean}
      await session.evidence.json('seed-' + seed.profile + '-failed', {code: failure.code ?? null, signal: failure.signal ?? null,
        killed: failure.killed ?? false, stdout: failure.stdout ?? '', stderr: failure.stderr ?? ''})
      throw error
    }
    await session.evidence.text('seed-' + seed.profile + '-stdout', result.stdout)
    await session.evidence.text('seed-' + seed.profile + '-stderr', result.stderr)
    if (seed.profile === 'codex') {
      const rows = result.stdout.split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line))
      seed.nativeId = rows.find(row => row.type === 'thread.started')?.thread_id
      assert.ok(rows.some(row => row.type === 'turn.completed'))
      assert.ok(!rows.some(row => row.item?.type === 'command_execution'), 'The seed must not execute commands')
    } else {
      const reply = JSON.parse(result.stdout)
      assert.equal(reply.is_error, false)
      seed.nativeId = reply.session_id
    }
    assert.ok(seed.nativeId)
    await save('seeded-' + seed.profile, seed)
    await session.evidence.json('seeds-so-far-' + seed.profile, seeds)
  }
  await session.evidence.json('seeds', seeds)
  let main = session.page.locator('#workspace-main').first()
  let dock = session.page.locator('#workspace-dock').first()
  const records = (instance: string) => session.historyRecords(instance)
  const outputs = async (instance: string) => (await records(instance)).filter(row => row.direction === 'output'
    && (row.content as {type?: string})?.type === 'response.completed')
  const send = async (pane: typeof main, instance: string, text: string, name: string) => {
    const before = (await outputs(instance)).length
    await pane.getByRole('textbox', {name: 'Message', exact: true}).fill(text)
    await pane.getByRole('button', {name: 'Send', exact: true}).click()
    await save('sent-' + name, {text, instance})
    const until = Date.now() + 180000
    for (;;) {
      session.signal.throwIfAborted()
      const current = (await session.api.instances(session.signal)).find(item => item.id === instance)!
      assert.ok(current && !current.outcome, 'The original conversation failed; it will not be retried')
      if (current.status === 'idle' && current.waitingInput) {
        const replies = (await outputs(instance)).slice(before)
        if (replies.length) {
          const answer = replies.map(row => (row.content as {response: {content: string}}).response.content).join('\n')
          await save('answered-' + name, {instance, answer})
          await session.evidence.save(name + '.png', await session.page.screenshot(), 'image/png')
          return answer
        }
      }
      assert.ok(Date.now() < until, 'Original live turn timed out: ' + name)
      await delay(400, undefined, {signal: session.signal})
    }
  }
  const listed = await send(main, home.instanceId, 'Покажи недавние сессии разговоров в WSL: в каком харнессе они были и в каком проекте. Хочу выбрать старый разговор и продолжить его здесь.', 'recent-sessions')
  assert.ok(listed.includes('Codex') && /Claude/i.test(listed), 'Home must show both native sources')
  const cases: any[] = []
  for (const seed of seeds) {
    if (await dock.isVisible()) await dock.getByRole('button', {name: 'Close auxiliary panel', exact: true}).click()
    await session.page.getByRole('button', {name: 'Home', exact: true}).click()
    const choice = listed.split('\n').find(line => line.includes(seed.project))?.match(/^\s*(\d+)\./)?.[1]
    await send(main, home.instanceId, choice
      ? `Открой пункт ${choice} из показанного списка — ${seed.title}, проект ${seed.project}.`
      : `Открой самую свежую сессию в ${seed.title} из проекта ${seed.project}. Хочу продолжить её.`, 'open-' + seed.profile)
    await session.expect(dock.getByTestId('conversation-transcript')).toBeVisible({timeout: 60000})
    await session.expect(dock.getByTestId('conversation-transcript')).toContainText(seed.marker)
    await session.evidence.save('imported-' + seed.profile + '.png', await session.page.screenshot(), 'image/png')
    const nativeAgent = (await session.api.info(session.signal)).agents.find(agent => agent.title === seed.title)!
    const instances = (await session.api.instances(session.signal)).filter(item => item.agentId === nativeAgent.id)
    assert.equal(instances.length, 1, 'Opening an old native session creates one Berry association')
    const instance = instances[0]!.id
    const reply = await send(dock, instance, 'Какую кодовую фразу я просил запомнить в начале этого разговора? Ответь только этой фразой, без инструментов.', 'recall-' + seed.profile)
    assert.ok(reply.includes(seed.marker), 'The native model must recall the independently seeded old context')
    const nativeCalls = (await session.api.inspect((await session.api.instances(session.signal)).find(item => item.id === instance)!.executionId, session.signal)).calls
    const opened = []
    for (const call of nativeCalls.filter(call => call.args)) {
      const args = await session.api.value(call.args!, session.signal) as any
      if (args.operation === 'open' && args.native?.$ref) {
        const reference = await session.api.value(args.native.$ref, session.signal) as any
        assert.equal(reference.nativeId, seed.nativeId)
        opened.push({call: call.id, reference})
      }
    }
    assert.equal(opened.length, 1, 'The exact external native ID must be opened once')
    cases.push({profile: seed.profile, instance, nativeId: seed.nativeId, imported: true, recalled: true, opened})
  }
  await session.close(); await session.launch(); await session.attachLocal()
  main = session.page.locator('#workspace-main').first()
  dock = session.page.locator('#workspace-dock').first()
  for (const [index, seed] of seeds.entries()) {
    if (await dock.isVisible()) await dock.getByRole('button', {name: 'Close auxiliary panel', exact: true}).click()
    await session.page.getByRole('button', {name: 'Home', exact: true}).click()
    await send(main, home.instanceId, `Снова открой тот же разговор в ${seed.title}, проект ${seed.project}.`, 'reopen-' + seed.profile)
    await session.expect(dock.getByRole('textbox', {name: 'Message', exact: true})).toBeEditable({timeout: 60000})
    const current = (await session.api.instances(session.signal)).find(item => item.id === cases[index].instance)
    assert.ok(current)
    const reply = await send(dock, current.id, 'Повтори кодовую фразу из самого начала разговора. Только фраза, без инструментов.', 'recalled-after-restart-' + seed.profile)
    assert.ok(reply.includes(seed.marker))
    const peers = (await session.api.instances(session.signal)).filter(item => item.agentId === current.agentId)
    assert.equal(peers.length, 1)
    Object.assign(cases[index], {sameInstance: true, recalledAfterRestart: true})
  }
  const homeInstance = (await session.api.instances(session.signal)).find(item => item.id === home.instanceId)!
  const inspectCalls = async (id: string): Promise<any[]> => {
    const view = await session.api.inspect(id, session.signal)
    return [...view.calls, ...(await Promise.all(view.calls.filter(call => call.childId).map(call => inspectCalls(call.childId!)))).flat()]
  }
  const homeCalls = await inspectCalls(homeInstance.executionId)
  const usage = await session.api.resource('usage', session.signal) as any
  const result = {cases, expectedProfiles: seeds.map(seed => seed.profile), liveModels: true,
    homeUsedDiscovery: homeCalls.some(call => /(?:^|\.)recent_sessions$/.test(call.target?.definition.name ?? '')),
    homeUsedOpening: homeCalls.some(call => /(?:^|\.)open_session$/.test(call.target?.definition.name ?? '')), usage}
  await session.evidence.json('user-journey', stages)
  await session.evidence.json('result', result)
}

export default async function run(...args: Parameters<typeof journey>) {
  const [session] = args
  try {await journey(...args)} finally {
    try {await session.evidence.json('usage-final', await session.api.resource('usage', AbortSignal.timeout(10000)))}
    catch (error) {await session.evidence.gap('Final live Usage observation: ' + String(error))}
  }
}
