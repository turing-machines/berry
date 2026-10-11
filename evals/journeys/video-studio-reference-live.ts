import {modelDefaults} from '../../composition/model-defaults.ts'
import assert from 'node:assert/strict'
import {copyFile, constants, stat, readFile} from 'node:fs/promises'
import {createReadStream} from 'node:fs'
import {createHash} from 'node:crypto'
import {join, win32} from 'node:path'
import type {DesktopSession} from '../windows/session.ts'
import type {Observation} from '../../clients/shared/api.ts'
import type {ComponentSnapshot} from '../../machine/components.ts'
import type {SecretsSnapshot} from '../../machine/secrets.ts'
import {readFile as fileManifest} from '../../machine/files.ts'
import {videoStudioConnections} from '../../scripts/video-studio-package.ts'
import {isObject} from '../../utils/object.ts'
import {allAgents} from '../../tests/fixtures/client-navigation.ts'
import {references} from '../../machine/memory/memory.ts'
import {retainedProject} from '../fixtures/video-studio-budget-recovery.ts'
import {readEvent} from '../../machine/control/events.ts'

export type ReferenceTrial = {reference: {path: string; filename: string; bytes: number; sha256: string};
  ffmpeg: string; ffprobe: string; request: string; durationSeconds: number; budgetUSD: string; retainedMediaRoot?: string;
  higgsfield?: {model: string; parameters: Record<string, string | number | boolean>; maxCredits: number};
  restore?: {path: string; sha256: string}; planning?: {path: string; sha256: string}; replaceUnresolvedImage?: {reason: string}}
export type ReferenceResult = {reference: {sha256: string; bytes: number}; expected: {sha256: string; bytes: number};
  seconds: number; requestedSeconds: number; playbackSeconds: number; samples: number; imageDelivered: boolean;
  statusWhilePending: boolean; workers: number; restoredWithoutGeneration: boolean; uploads: number;
  imageSelections: {profile: string; model: string; quality: string}[]; retainedProject?: boolean}
export function validateInput(input: ReferenceTrial) {
  assert.ok(input.reference && /^[a-zA-Z]:\\/.test(input.reference.path), 'Supply an explicit original Windows reference path')
  assert.match(input.reference.sha256, /^sha256:[a-f0-9]{64}$/)
  assert.ok(Number.isSafeInteger(input.reference.bytes) && input.reference.bytes > 0 && input.reference.bytes <= 100 * 1024 * 1024)
  assert.equal(win32.basename(input.reference.path), input.reference.filename)
  assert.ok(input.request?.trim() && Number.isSafeInteger(input.durationSeconds) && input.durationSeconds > 0)
  assert.match(input.budgetUSD, /^(?:0|[1-9]\d*)(?:\.\d+)?$/)
  assert.ok(Number(input.budgetUSD) > 0 && Number(input.budgetUSD) <= 50, 'This finite live witness requires an explicit budget of at most USD 50')
  for (const path of [input.ffmpeg, input.ffprobe]) assert.match(path, /^[a-zA-Z]:\\/)
  if (input.retainedMediaRoot !== undefined) assert.match(input.retainedMediaRoot, /^sha256:[a-f0-9]{64}$/)
  if (input.restore) {assert.ok(win32.isAbsolute(input.restore.path)); assert.match(input.restore.sha256, /^sha256:[a-f0-9]{64}$/)}
  if (input.replaceUnresolvedImage) assert.ok(input.restore && input.replaceUnresolvedImage.reason?.trim(), 'Replacement requires an explicit operator decision and original project')
  if (input.planning) {
    assert.ok(input.restore && win32.isAbsolute(input.planning.path)); assert.match(input.planning.sha256, /^sha256:[a-f0-9]{64}$/)
  }
  if (input.higgsfield) {
    assert.ok(input.higgsfield.model.trim())
    assert.ok(Number.isFinite(input.higgsfield.maxCredits) && input.higgsfield.maxCredits > 0)
    assert.ok(isObject(input.higgsfield.parameters))
    assert.equal(input.retainedMediaRoot, undefined, 'The current Higgsfield film witness uses current resource components')
  }
}
const digest = async (bytes: AsyncIterable<Uint8Array>) => {
  const hash = createHash('sha256')
  for await (const chunk of bytes) hash.update(chunk)
  return 'sha256:' + hash.digest('hex')
}
const object = (value: unknown) => {assert.ok(isObject(value)); return value}

export async function configureReferenceMachine(session: DesktopSession, input: ReferenceTrial) {
  const {signal} = session
  await session.connectLocal()
  let api = session.api
  const connections = {...videoStudioConnections, ...(input.retainedMediaRoot ? {
    'video.clip': 'video.clip', 'video.music': 'video.music', 'video.collect': 'video.collect',
  } : {})}
  // Configure ordinary owners in this fresh profile. No user's selection, vault,
  // preparation or execution is borrowed; media is the only imported user data.
  let components = await api.resource('components', signal) as ComponentSnapshot
  for (const [name, environment, destination] of [
    ['evaluation-router', 'OPENROUTER_API_KEY', 'model:openrouter'],
    ['evaluation-media', 'GEMINI_API_KEY', input.retainedMediaRoot ? 'video:video-tools' : 'model:gemini-media'],
  ]) {
    const custody = await api.resource('secrets', signal) as SecretsSnapshot
    const vault = custody.stores.find(item => item.id === 'vault')!
    await api.resource('secrets', signal, {action: 'create', store: vault.id, identity: vault.identity, revision: vault.revision,
      name: name!, value: session.credential(environment!), uses: [destination!], hint: 'Isolated original-reference film evaluation'})
  }
  const router = components.selections.find(item => item.id === 'openrouter')!
  await api.resource('components', signal, {id: router.id, version: router.version, selection: {
    package: router.selection!.package.id, revision: router.selection!.package.revision, enabled: true, configuration: {secret: 'evaluation-router'}}})
  for (const [id, extra] of [
    ['files', {}], ...(!input.retainedMediaRoot ? [['gemini-media', {configuration: {secret: 'evaluation-media'}}] as const] : []),
    ['ffmpeg', {dependencies: {computer: 'computer'}, configuration: {ffmpeg: input.ffmpeg, ffprobe: input.ffprobe}}],
  ] as const) await api.resource('components', signal, {id, version: components.selections.find(item => item.id === id)?.version ?? 0, selection: {
    package: id, revision: components.packages.find(item => item.id === id)!.revision, enabled: true, ...extra}})
  if (input.higgsfield) await api.resource('components', signal, {id: 'higgsfield', version: components.selections.find(item => item.id === 'higgsfield')?.version ?? 0, selection: {
    package: 'higgsfield', revision: components.packages.find(item => item.id === 'higgsfield')!.revision, enabled: true,
    configuration: {authorization: 'evaluation-higgsfield', authentication: 'cli',
      tools: ['balance', 'models_explore', 'generate_video', 'job_status', 'media_upload', 'media_confirm']}}})
  if (input.retainedMediaRoot) {
    // Qualify the user's exact retained implementation using the existing frozen
    // predecessor fixture and ordinary component admission, with isolated keys.
    const bytes = await readFile(new URL('../../tests/fixtures/video-tools-predecessor.bundle', import.meta.url))
    const source = join(session.workspace, 'retained-video-tools.bundle')
    await copyFile(new URL('../../tests/fixtures/video-tools-predecessor.bundle', import.meta.url), source, constants.COPYFILE_EXCL)
    const acquired = await api.resource('components', signal, {action: 'acquire', source,
      integrity: 'sha256:' + createHash('sha256').update(bytes).digest('hex')}) as {package: {id: string; revision: string}}
    assert.equal(acquired.package.revision, input.retainedMediaRoot)
    await api.resource('components', signal, {id: 'video-tools', version: 0, selection: {
      package: acquired.package.id, revision: acquired.package.revision, enabled: true, trusted: true,
      configuration: {secret: 'evaluation-media', ffmpeg: input.ffmpeg, ffprobe: input.ffprobe}}})
  }
  // Credential-owning providers supply model resources only after opening.
  // Declare grants against the actual opened catalog, as in the Reset witness.
  await session.close(); await session.launch(undefined, {credentials: false}); await session.attachLocal()
  api = session.api
  components = await api.resource('components', signal) as ComponentSnapshot
  if (input.higgsfield) {
    const view = components.activation.views.find(item => item.owner === 'higgsfield' && item.profile === 'oauth-connections-v1')!
    assert.ok(view?.available)
    const custody = await api.resource('secrets', signal) as SecretsSnapshot
    const vault = custody.stores.find(item => item.id === 'vault')!
    await api.resource(view.resource, signal, {action: 'import', connection: 'higgsfield', credential: session.credential('HIGGSFIELD_CLI_SECRET'),
      version: null, store: {store: vault.id, identity: vault.identity, revision: vault.revision}})
    const authorization = await api.resource(view.resource, signal) as {connections: {status: string}[]}
    assert.equal(authorization.connections[0]?.status, 'ready')
  }
  const permissions = [...new Set([...components.permissions.selected.permissions, 'read_file', modelDefaults.classification, ...Object.values(connections),
    ...(input.higgsfield ? ['higgsfield.mcp', 'upload_file', 'download_file'] : [])])]
  await api.resource('components', signal, {action: 'permissions', version: components.permissions.selected.version, permissions})
  await session.close(); await session.launch(undefined, {credentials: false}); await session.attachLocal()
  api = session.api
  const captured = await api.resource('configuration', signal, {action: 'capture', package: 'example/video-studio@1'}) as {root: string}
  const prepared = await api.prepare(captured.root, permissions, signal, connections)
  assert.equal(prepared.available, true, prepared.reason)
  await api.selectInstallation('video-studio', 0, prepared.root, signal)
  const usageStart = object(await api.resource('usage', signal))
  assert.equal(usageStart.budget_usd, input.budgetUSD)
  assert.equal(usageStart.completed, 0)
  await session.evidence.json('configuration', {package: captured.root, preparation: prepared.root, connections,
    retainedMediaRoot: input.retainedMediaRoot ?? null, usage: usageStart})
}

export default async function run(session: DesktopSession, input: ReferenceTrial) {
  validateInput(input)
  const {expect, signal} = session
  const source = join(session.workspace, input.reference.filename)
  await copyFile(input.reference.path, source, constants.COPYFILE_EXCL)
  assert.equal((await stat(source)).size, input.reference.bytes)
  assert.equal(await digest(createReadStream(source)), input.reference.sha256)
  await session.evidence.json('reference-source', input.reference)
  await configureReferenceMachine(session, input)
  let api = session.api, page = session.page
  let originalProject: Record<string, any> | undefined, originalDesign: unknown
  if (input.restore) {
    const held = await retainedProject(input.restore, signal, false)
    try {
      // Continue this exact partial project without clearing an uncertain effect,
      // changing old accounting or generating its retained soundtrack again.
      originalProject = held.project
      if (originalProject.pending?.kind === 'image') {
        assert.ok(input.replaceUnresolvedImage, 'Do not replay an unresolved image without separately authorized replacement')
        const pending = originalProject.pending
        assert.equal(pending.role, 'frame'); assert.equal(pending.index, originalProject.shots.length)
        const generation = [...held.calls.values()].filter(call => call.target?.definition.name === 'generate_image').at(-1)
        assert.ok(generation?.args && !held.outcomes.has(generation.id))
        assert.deepEqual(await held.history.value(generation.args), pending.image)
        let provider: string | undefined, dispatched = false
        for (const commit of held.history.commits) for (const raw of commit.events) if (isObject(raw) && ['execution.stepped', 'call.dispatched'].includes(String(raw.type))) {
          const event = await readEvent(raw, ref => held.history.value(ref))
          if (event.type === 'execution.stepped' && event.executionId === generation.childId)
            provider ??= event.calls.find(call => call.target?.id?.startsWith('openrouter-gpt-image-'))?.id
          if (event.type === 'call.dispatched' && event.callId === provider) dispatched = true
        }
        assert.ok(provider && !held.outcomes.has(provider) && dispatched, 'Retain the original dispatched operation with unknown outcome')
        await session.evidence.json('replacement-authorization', {source: input.restore!.sha256, reason: input.replaceUnresolvedImage.reason,
          originalCall: provider, outcome: 'unknown', originalAccountingUnchanged: true})
      } else if (originalProject.pending) {
        const pending = originalProject.pending
        assert.equal(pending.kind, 'clip'); assert.equal(pending.role, 'clip')
        assert.equal(pending.index, originalProject.shots.length)
        const operation = pending.higgsfield
        assert.ok(operation && ['prepared', 'collecting', 'uploading'].includes(operation.phase))
        const prepared = operation.phase === 'prepared'
        const uploading = operation.phase === 'uploading'
        if (uploading) {
          assert.equal(operation.jobId, undefined); assert.equal(operation.quote, undefined)
          assert.equal(operation.upload.method, 'PUT'); assert.equal(typeof operation.upload.url, 'string')
          const registrations = [], uploads = []
          for (const call of held.calls.values()) {
            if (!call.args) continue
            const args = object(await held.history.value(call.args)), outcome = held.outcomes.get(call.id)
            if (call.target?.id === 'upload_file' && args.url === operation.upload.upload_url) {
              assert.deepEqual(args.file, operation.reference); uploads.push(call.id)
            }
            if (call.target?.id !== originalProject.videoProvider.connection || args.action !== 'call') continue
            if (args.tool === 'generate_video') {
              const params = object(JSON.parse(String(args.arguments))).params
              assert.ok(isObject(params))
              assert.ok(!Array.isArray(params.medias) || !params.medias.some(media => isObject(media) && media.value === operation.upload.media_id),
                'Uncertain reference recovery cannot repeat an original video submission')
            }
            if (args.tool !== 'media_upload' || outcome?.status !== 'completed') continue
            const parts = object(outcome.content).parts
            assert.ok(Array.isArray(parts) && isObject(parts[0]) && typeof parts[0].text === 'string')
            const response = JSON.parse(parts[0].text).result?.structuredContent
            if (response?.uploads?.some((item: {media_id: string}) => item.media_id === operation.upload.media_id)) {
              assert.deepEqual(response.uploads, [operation.upload]); registrations.push(call.id)
            }
          }
          assert.equal(registrations.length, 1); assert.equal(uploads.length, 1)
          let dispatched = false
          for (const commit of held.history.commits) for (const raw of commit.events) if (isObject(raw) && raw.type === 'call.dispatched') {
            const event = await readEvent(raw, ref => held.history.value(ref))
            if (event.type === 'call.dispatched' && event.callId === uploads[0]) dispatched = true
          }
          assert.ok(dispatched, 'Observe the original dispatched upload; do not invent a receipt')
          await session.evidence.json('upload-recovery', {source: input.restore.sha256, originalCall: uploads[0],
            originalPutOutcome: held.outcomes.get(uploads[0]!)?.status ?? 'unknown',
            strategy: 'Agent reads the original provider object and compares retained byte count and SHA-256 before confirmation; no repeated PUT'})
        }
        if (prepared) {
          for (const key of ['jobId', 'submission', 'quote', 'upload']) assert.equal(Object.hasOwn(operation, key), false)
          assert.ok(operation.mediaId && operation.uploadReceipt?.accepted && operation.uploadReceipt.status === 200)
          assert.deepEqual(operation.uploadReceipt.file, operation.reference)
        } else if (!uploading) assert.equal(operation.submission.id, operation.jobId)
        let confirmations = 0, quotations = 0
        for (const call of held.calls.values()) {
          if (call.target?.id !== originalProject.videoProvider.connection || !call.args) continue
          const args = object(await held.history.value(call.args)), outcome = held.outcomes.get(call.id)
          if (args.action !== 'call' || args.tool !== 'generate_video') continue
          if (prepared) {
            assert.equal(typeof args.arguments, 'string')
            const params = object(JSON.parse(args.arguments as string)).params
            assert.ok(isObject(params)); assert.equal(params.get_cost, true, 'Prepared recovery cannot repeat a submitted or unknown generation')
            assert.deepEqual(params, {...operation.request.params, medias: [{value: operation.mediaId, role: 'start_image'}], get_cost: true})
            assert.equal(outcome?.status, 'completed')
          }
          if (outcome?.status !== 'completed') continue
          const parts = object(outcome.content).parts
          assert.ok(Array.isArray(parts) && isObject(parts[0]) && typeof parts[0].text === 'string')
          const response = JSON.parse(parts[0].text).result?.structuredContent
          if (prepared) {
            assert.equal(response?.notice?.type, 'preset_recommendation')
            assert.equal(response?.results?.length ?? 0, 0); assert.equal(response?.cost, undefined)
            quotations++
          }
          confirmations += response?.results?.filter((job: {id: string; model: string; type: string}) =>
            job.id === pending.higgsfield.jobId && job.model === pending.higgsfield.model && job.type === 'video').length ?? 0
        }
        if (prepared) assert.equal(quotations, 1, 'Prepared recovery requires the original quote-only refusal and no submitted generation')
        else if (!uploading) assert.equal(confirmations, 1, 'Recovery requires the original accepted video submission, not only a project-shaped claim')
      }
      assert.equal(originalProject.brief, input.request)
      assert.equal(originalProject.seconds, input.durationSeconds)
      assert.ok(originalProject.music && originalProject.shots.length < originalProject.plan.shots.length && originalProject.edits.length === 0)
      assert.deepEqual(originalProject.videoProvider, {kind: 'higgsfield', connection: 'higgsfield.mcp', ...input.higgsfield})
      const reference = fileManifest(await held.history.value(originalProject.plan.references[0].file.$ref))
      assert.equal(reference.sha256, input.reference.sha256); assert.equal(reference.bytes, input.reference.bytes)
      const planning = input.planning ? await retainedProject(input.planning, signal, false) : held
      try {
        assert.deepEqual(originalProject.plan, planning.project.plan)
        assert.deepEqual(originalProject.music, planning.project.music)
        const design = [...planning.calls.values()].find(call => call.target?.definition.name === 'design_film')
        assert.ok(design?.args && planning.outcomes.get(design.id)?.status === 'completed')
        originalDesign = await planning.history.value(design.args)
        if (input.planning) await session.evidence.save('original/planning.bundle', createReadStream(input.planning.path), 'application/octet-stream')
      } finally {if (planning !== held) await planning.history.close()}
      for (const ref of references(originalProject)) assert.equal(await api.admit(await held.history.export(ref), signal), ref)
      await session.evidence.save('original/history.bundle', createReadStream(input.restore.path), 'application/octet-stream')
      await session.evidence.json('original-project', originalProject)
      await session.evidence.json('recovery', {source: input.restore.sha256, changedProjectFields: [], reusedSoundtrack: originalProject.music,
        originalAccountingUnchanged: true, newMachineAllowance: input.budgetUSD})
    } finally {await held.history.close()}
  }
  await page.setViewportSize({width: 1440, height: 1000})
  await allAgents(page)
  await page.getByRole('button', {name: 'Open Video Studio', exact: true}).click()
  const composer = page.getByRole('textbox', {name: 'Message', exact: true})
  await expect(composer).toBeEditable()
  const frame = page.frameLocator('#workspace-dock iframe')
  await expect(page.getByRole('button', {name: 'Interface', exact: true})).toBeVisible()
  if (!(await page.locator('#workspace-dock').isVisible())) await page.getByRole('button', {name: 'Interface', exact: true}).click()
  await expect(frame.getByText('No project yet. Describe the film you want in the conversation.', {exact: true})).toBeVisible({timeout: 30000})
  if (originalProject) {
    await composer.fill(JSON.stringify({operation: 'restore_project', source: input.restore!.sha256,
      project: originalProject}))
    await composer.press('Enter')
    const opened = (await session.wait(async () => (await api.instances(signal)).find(item => item.title === 'Video Studio'), Boolean))!
    await expect.poll(async () => (await api.calls(opened.executionId, signal)).calls
      .filter(call => call.name === 'restore_project' && call.outcome?.status === 'completed').length, {timeout: 180000}).toBe(1)
    const restored = (await api.calls(opened.executionId, signal)).calls.find(call => call.name === 'restore_project')!
    assert.deepEqual(object(restored.outcome!.content).project, originalProject)
    await session.wait(() => api.inspect(opened.executionId, signal), view => view.waitingInput && view.calls.every(call => call.outcome))
    assert.ok(!(await api.calls(opened.executionId, signal)).calls.some(call => call.name === 'video_studio'), 'Restoration must not start production')
    if (input.replaceUnresolvedImage) {
      // A separate original user command carries the explicit operator decision.
      // Code preserves the unknown intent; no fixture rewrites project State.
      await composer.fill(JSON.stringify({operation: 'replace_pending_image', reason: input.replaceUnresolvedImage.reason,
        instruction: 'Inspect the project, then allow this one replacement using its exact version. Generate nothing yet; wait for my creative request.'}))
      await composer.press('Enter')
      await expect.poll(async () => (await api.calls(opened.executionId, signal)).calls
        .filter(call => call.name === 'replace_pending_image' && call.outcome?.status === 'completed').length, {timeout: 180000}).toBe(1)
      await session.wait(() => api.inspect(opened.executionId, signal), view => view.waitingInput && view.calls.every(call => call.outcome))
      assert.ok(!(await api.calls(opened.executionId, signal)).calls.some(call => call.name === 'video_studio'), 'Replacement authorization generates no media')
    }
  }
  if (input.higgsfield) {
    // This is an explicit earlier user decision in the same conversation. The
    // subsequent original creative request and reference stay byte-for-byte exact.
    const selection = {kind: 'higgsfield', connection: 'higgsfield.mcp', ...input.higgsfield}
    await composer.fill((originalProject
      ? 'My upcoming creative request continues the restored project, using resume:true. Reuse its existing plan, soundtrack, visual mode and retained assets. Keep this videoProvider selection: '
      : 'For my next film use this videoProvider selection: ') + JSON.stringify(selection)
      + '. This is the authorized total Higgsfield credit allowance including revisions. Keep the separate USD limit for other resources. Do not generate anything yet; wait for my reference and creative request.')
    await composer.press('Enter')
    const opened = (await session.wait(async () => (await api.instances(signal)).find(item => item.title === 'Video Studio'), Boolean))!
    await session.wait(() => api.inspect(opened.executionId, signal), view => view.waitingInput && view.calls.every(call => call.outcome))
    const prior = await api.calls(opened.executionId, signal)
    assert.ok(!prior.calls.some(call => call.name === 'video_studio' || call.name === 'generate_image'), 'Profile selection cannot start a film')
    await session.evidence.json('provider-selection', selection)
  }
  let uploads = 0
  page.on('request', request => {if (request.method() === 'POST' && new URL(request.url()).pathname.endsWith('/files')) uploads++})
  const uploading = page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname.endsWith('/files'), {timeout: 180000})
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', {name: 'Attach files', exact: true}).click()
  await (await chooser).setFiles(source)
  const upload = await uploading
  assert.equal(upload.ok(), true)
  await expect(page.getByRole('button', {name: 'Remove ' + input.reference.filename, exact: true})).toBeVisible()
  // Chromium can evict DevTools response bodies when the request contains a
  // large upload. Read the client's own compact saved descriptor instead.
  const attachment = await page.evaluate(filename => {
    const attachments = Object.entries(localStorage).filter(([key]) => key.startsWith('berry:'))
      .flatMap(([, value]) => {try {return JSON.parse(value).draft?.attachments ?? []} catch {return []}})
      .filter(part => part.filename === filename)
    if (attachments.length !== 1 || !attachments[0].file?.$ref) throw new Error('Expected one saved original attachment')
    return attachments[0] as {file: {$ref: string}}
  }, input.reference.filename)
  const reference = fileManifest(await api.value(attachment.file.$ref, signal))
  assert.equal(reference.sha256, input.reference.sha256)
  assert.equal(reference.bytes, input.reference.bytes)
  assert.equal(await digest(api.file(attachment.file.$ref, signal)), input.reference.sha256)
  await session.evidence.json('reference', {file: attachment.file, manifest: reference})
  await expect(page.getByRole('button', {name: 'Remove ' + input.reference.filename, exact: true})).toBeVisible()
  await composer.fill(input.request)
  await page.reload()
  await page.getByRole('button', {name: 'Switch to Video Studio', exact: true}).click()
  await expect(composer).toHaveValue(input.request)
  await expect(page.getByRole('button', {name: 'Remove ' + input.reference.filename, exact: true})).toBeVisible()
  await composer.press('Enter')
  const instance = (await session.wait(async () => (await api.instances(signal)).find(item => item.title === 'Video Studio'), Boolean))!
  const production = (calls: Observation['calls']) => calls.filter(call => call.name === 'video_studio' && call.executionId === instance.executionId)
  try {
    // Fail promptly on a refusal/clarification rather than quietly sending a
    // different prompt. The submitted UI request is the entire production input.
    await expect.poll(async () => production((await api.calls(instance.executionId, signal)).calls).length, {timeout: 180000}).toBe(1)
    const started = await api.calls(instance.executionId, signal), worker = production(started.calls)[0]!
    assert.ok(worker.childId)
    const args = object(worker.args)
    assert.equal(args.brief, input.request)
    if (originalProject) {
      assert.equal(args.resume, true)
      if (args.references !== undefined) assert.deepEqual(args.references, [attachment.file])
    } else assert.deepEqual(args.references, [attachment.file])
    assert.equal(args.reference, undefined, 'A style video is not a character image')
    if (input.higgsfield && (!originalProject || args.videoProvider !== undefined))
      assert.deepEqual(args.videoProvider, {kind: 'higgsfield', connection: 'higgsfield.mcp', ...input.higgsfield})
    assert.equal((await api.inspect(worker.childId, signal)).outcome, null)
    await session.wait(() => api.inspect(instance.executionId, signal), view => view.waitingInput)
    const beforeStatus = await api.history(instance.id, signal)
    const after = beforeStatus.end
    await composer.fill('What is the current status? Do not start another film.'); await composer.press('Enter')
    await expect.poll(async () => (await api.history(instance.id, signal, {after})).records
      .filter(record => record.direction === 'output' && record.kind === 'message').length, {timeout: 120000}).toBeGreaterThan(0)
    const during = await api.inspect(worker.childId, signal)
    assert.equal(during.outcome, null, 'The status answer must arrive before the original worker finishes')
    await session.evidence.json('status', {worker: worker.id, childId: worker.childId, pending: true, history: await api.history(instance.id, signal, {after})})
    await session.evidence.save('pending.png', await page.screenshot(), 'image/png')
    const completed = await session.wait(() => api.inspect(worker.childId!, signal), view => view.outcome !== null)
    await session.evidence.json('worker', completed)
    assert.equal(completed.outcome?.status, 'completed', JSON.stringify(completed.outcome))
    const output = object(completed.outcome!.content), project = object(output.project), plan = object(project.plan)
    await session.evidence.json('project', project)
    assert.equal(output.seconds, input.durationSeconds)
    assert.equal(project.seconds, input.durationSeconds)
    assert.ok(Array.isArray(plan.references) && plan.references.length === 1)
    const observed = object(plan.references[0])
    assert.deepEqual(observed.file, attachment.file)
    assert.ok(Array.isArray(observed.samples) && observed.samples.length > 0)
    assert.ok(typeof plan.referenceObservations === 'string' && plan.referenceObservations.trim())
    const trace = await api.calls(instance.executionId, signal)
    await session.evidence.json('trace', trace)
    assert.equal(production(trace.calls).length, 1)
    assert.ok(Array.isArray(project.generations))
    if (originalProject) {
      assert.deepEqual(project.music, originalProject.music)
      assert.deepEqual(project.generations.slice(0, originalProject.generations.length), originalProject.generations)
      assert.ok(!trace.calls.some(call => ['plan_film', 'video.music', 'gemini-media.music'].includes(call.name ?? '')))
    }
    if (input.higgsfield) {
      assert.deepEqual(project.videoProvider, {kind: 'higgsfield', connection: 'higgsfield.mcp', ...input.higgsfield})
      const generated = project.generations.filter(value => isObject(value) && ['clip', 'revision-clip'].includes(String(value.role)))
      assert.ok(generated.length > 0)
      const jobs = generated.map(value => {
        const provider = object(object(object(value).result).provider)
        assert.equal(provider.kind, 'higgsfield'); assert.equal(provider.model, input.higgsfield!.model)
        assert.equal(typeof provider.jobId, 'string')
        return provider.jobId
      })
      assert.equal(new Set(jobs).size, jobs.length)
      assert.ok(typeof project.higgsfieldCredits === 'number' && project.higgsfieldCredits <= input.higgsfield.maxCredits)
      assert.ok(!trace.calls.some(call => call.name !== null && ['video.clip', 'gemini-media.clip'].includes(call.name)))
      await session.evidence.json('higgsfield-film', {model: input.higgsfield.model, jobs, quotedCredits: project.higgsfieldCredits})
    }
    const imageSelections = project.generations.flatMap(value => {
      const generation = object(value)
      if (!isObject(generation.result) || !isObject(generation.result.imageSelection)) return []
      const result = generation.result, selected = object(result.imageSelection), settings = object(selected.settings)
      assert.ok(selected.id === 'sunburst_final' || selected.id === 'flare_final', 'The unchanged brief requests a finished film, not a draft')
      assert.equal(settings.quality, 'max')
      assert.equal(result.model, selected.id === 'sunburst_final' ? 'openai/gpt-image-2.5-sunburst' : 'openai/gpt-image-2.5-flare')
      assert.ok(isObject(result.file) && typeof result.file.$ref === 'string')
      return [{profile: String(selected.id), model: String(result.model), quality: String(settings.quality)}]
    })
    assert.ok(imageSelections.length > 0, 'The full film must exercise the installed image selection chain')
    const originalImages = originalProject?.generations.filter((generation: Record<string, unknown>) =>
      isObject(generation.result) && isObject(generation.result.imageSelection)).length ?? 0
    assert.equal(trace.calls.filter(call => call.name === 'choose_image' && call.outcome?.status === 'completed').length, imageSelections.length - originalImages)
    await session.evidence.json('image-selections', imageSelections)
    const design = trace.calls.find(call => call.name === 'design_film')
    const parts = object(originalDesign ?? design?.args).parts
    assert.ok(Array.isArray(parts))
    const image = parts.find(part => isObject(part) && part.mediaType === 'image/jpeg')
    assert.ok(isObject(image) && typeof image.raw === 'string' && image.raw.length > 100)
    const contact = object(observed.contact)
    const originalImage = Buffer.concat(await Array.fromAsync(api.file(String(contact.$ref), signal)))
    assert.equal(image.raw, originalImage.toString('base64'), 'Planning receives the actual sampled pixels')
    await session.evidence.save('reference-contact.jpg', originalImage, 'image/jpeg')
    const film = object(output.file)
    await session.evidence.save('film.mp4', api.file(String(film.$ref), signal), 'video/mp4')
    const refresh = frame.getByRole('button', {name: 'Refresh', exact: true})
    await refresh.click()
    // Refresh preserves the viewer's saved source selection. Explicitly open
    // the completed edit before checking the film, rather than measuring a
    // previously selected six-second source scene.
    assert.ok(Array.isArray(project.edits) && project.edits.length > 0)
    const filmVersion = `edit:Edit ${project.edits.length}:${film.$ref}`
    const versions = frame.getByRole('combobox', {name: 'Film version', exact: true})
    await expect(versions.locator('option')).toHaveCount(project.edits.length + 1)
    await expect(refresh).toBeEnabled()
    await versions.selectOption(filmVersion)
    await expect(versions).toHaveValue(filmVersion)
    const player = frame.locator('video')
    await expect(player).toBeVisible()
    const playbackSeconds = await session.wait(() => player.evaluate(el => (el as HTMLVideoElement).duration),
      seconds => Number.isFinite(seconds) && Math.abs(seconds - input.durationSeconds) < 0.1)
    assert.ok(Math.abs(playbackSeconds - input.durationSeconds) < 0.1)
    await player.evaluate(async el => {const video = el as HTMLVideoElement; video.muted = true; await video.play()})
    await session.wait(() => player.evaluate(el => (el as HTMLVideoElement).currentTime), seconds => seconds > 0.2)
    const seekTime = Math.min(12, input.durationSeconds / 2)
    await player.evaluate((el, seconds) => {const video = el as HTMLVideoElement; video.pause(); video.currentTime = seconds}, seekTime)
    await session.wait(() => frame.locator('body').evaluate(async () => (await (window as any).berryUI.readDraft('playback')).value?.seconds), seconds => seconds === seekTime)
    await session.evidence.save('film.png', await page.screenshot(), 'image/png')
    // Wait for the correlated completion reply before measuring inert viewing.
    await session.wait(() => api.inspect(instance.executionId, signal), view => view.waitingInput && view.calls.every(call => call.outcome !== null))
    const usageBefore = await api.resource('usage', signal)
    await session.evidence.json('usage-before-restoration', usageBefore)
    await session.close(); await session.launch(undefined, {credentials: false}); await session.attachLocal()
    api = session.api; page = session.page
    await page.getByRole('button', {name: 'Switch to Video Studio', exact: true}).click()
    const restored = page.frameLocator('#workspace-dock iframe')
    await expect(page.getByRole('textbox', {name: 'Message', exact: true})).toBeEditable()
    await expect(restored.getByRole('heading', {name: String(plan.title), exact: true})).toBeVisible()
    await session.wait(() => restored.locator('video').evaluate(el => (el as HTMLVideoElement).currentTime), seconds => Math.abs(seconds - seekTime) < 0.1)
    assert.deepEqual(await api.resource('usage', signal), usageBefore)
    assert.equal(production((await api.calls(instance.executionId, signal)).calls).length, 1)
    await session.evidence.save('restored.png', await page.screenshot(), 'image/png')
    await session.evidence.json('result', {reference: {sha256: reference.sha256, bytes: reference.bytes}, expected: input.reference,
      seconds: output.seconds, requestedSeconds: input.durationSeconds, playbackSeconds, samples: observed.samples.length,
      imageDelivered: true, statusWhilePending: true, workers: 1, uploads, restoredWithoutGeneration: true, imageSelections,
      ...(originalProject ? {retainedProject: true} : {})} satisfies ReferenceResult)
  } finally {
    const captureSignal = AbortSignal.timeout(15000)
    await session.evidence.json('usage', await api.resource('usage', captureSignal))
    await session.evidence.json('final-calls', await api.calls(instance.executionId, captureSignal))
  }
}
