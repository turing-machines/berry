import {invoke, latestDraft} from './invoke.mjs'
import {emailCard} from './email-card.mjs'

/**
 * Create or revise an editable email. For a new letter supply to, subject and text. To edit the same letter pass previous with its exact surface/revision and ONLY the fields to change; omitted fields preserve the person's saved edits. Inspect ui_inspect to find the current source. An accepted send cannot be edited into another send. Import this routine and export send_email from the same composition.
 * @param {{to?: string[], cc?: string[], subject?: string, text?: string, from?: string, previous?: {surface: string, revision: number}, attachments?: {file: {$ref: string}, bytes: number, mediaType: string, filename: string, metadata?: object}[]}} input
 * @returns {object}
 */
export async function compose_email(input, ctx) {
  if (input.to !== undefined && (input.to.length < 1 || input.to.length > 20)) throw new RangeError("Invalid to")
  if (input.cc !== undefined && (input.cc.length > 20)) throw new RangeError("Invalid cc")
  if (input.previous !== undefined && (!Number.isInteger(input.previous.revision))) throw new RangeError("Invalid previous")
  if (input.attachments !== undefined && (input.attachments.length > 20 || input.attachments.some(item => !Number.isInteger(item.bytes) || item.bytes < 0))) throw new RangeError("Invalid attachments")
  const previous = input.previous ? await invoke(ctx.call('ui_inspect', {source: input.previous, draft: 'email'})) : undefined
  if (previous?.publication.cancelled) throw new Error('This letter was cancelled.')
  if (previous?.interactions.items.length) throw new Error('This letter already has a sending attempt.')
  if (!previous && (!input.to?.length || typeof input.subject !== 'string' || typeof input.text !== 'string'))
    throw new Error('A new email needs recipients, subject and body.')
  const held = previous ? await invoke(ctx.call('state_read', {key: 'email/' + input.previous.surface})) : null
  if (previous && !held.value) throw new Error('The original reviewed letter is unavailable.')
  // Keep the original offer when editing a draft. Reordering or reconnecting
  // accounts must never redirect a human's selection to a different mailbox.
  const senders = held ? held.value.senders : await availableSenders(ctx)
  const attachments = input.attachments ?? held?.value.attachments ?? []
  const draft = previous ? {...previous.draft.value} : {from: senders.length === 1 ? senders[0].address : '', to: '', cc: '', subject: '', text: ''}
  if (input.from !== undefined) draft.from = input.from
  for (const field of ['to', 'cc']) if (input[field] !== undefined) draft[field] = input[field].join(', ')
  for (const field of ['subject', 'text']) if (input[field] !== undefined) draft[field] = input[field]
  const review = {senders, attachments}
  return {resume: published, state: {review, version: held?.version ?? 0},
    wait: {operation: 'call', binding: 'ui_publish', access: {permissions: ['ui_publish', './send_email.mjs#send_email']}, io: {output: 'parent'}, input: {
      format: 'html', title: draft.subject || 'New message', fallback: draft.to, document: emailCard(review),
      ...(input.previous ? {previous: input.previous} : {}),
      draft: {name: 'email', version: previous?.draft.version ?? 0, value: draft},
      actions: senders.length ? [{name: 'Send', entry: './send_email.mjs#send_email', uses: 1}] : []}}}
}

async function availableSenders(ctx) {
  const {mailboxes} = await invoke(ctx.call('mail_list', {}))
  const boxes = mailboxes.filter(box => box.sending)
  return boxes.map(({id, revision, address, provider}, index) => ({
    id, revision, address, label: boxes.some((box, other) => index !== other && box.address === address)
      ? address + ' (' + provider + ', ' + (index + 1) + ')' : address
  }))
}

export async function published(step, ctx) {
  const {status, value: source} = step.outcome
  if (status !== 'completed') throw new Error('Could not publish the letter: ' + status)
  // Editable fields never carry sending authority or attachment identities.
  // The same session owns the original offer through edits and host restarts.
  const {version, review} = step.state
  await invoke(ctx.call('state_write', {key: 'email/' + source.surface, version, value: review}))
  const selected = await latestDraft(ctx)
  if (selected.value !== source.surface)
    await invoke(ctx.call('state_write', {key: selected.key, version: selected.version, value: source.surface}))
  return source
}
