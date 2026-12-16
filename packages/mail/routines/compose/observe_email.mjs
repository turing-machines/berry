import {latestDraft, latestSubmission} from './invoke.mjs'

/**
 * Read the current email draft and the last submission in this conversation.
 * @param {{}} _
 */
export async function observe_email(_, ctx) {
  const selected = await latestDraft(ctx)
  const mail = await observeSubmission(ctx)
  if (!selected.value) return mail
  const observed = await (await ctx.call('ui_inspect', {source: {surface: selected.value}})).wait()
  const publication = observed.status === 'completed' && observed.value.publication
  if (!publication?.draft || publication.draft.name !== 'email') return mail
  const {subject, to} = publication.draft.value
  return {...mail, draft: {source: publication.source, subject, to, cancelled: publication.cancelled === true}}
}

async function observeSubmission(ctx) {
  const {key, version, value} = await latestSubmission(ctx)
  if (!value?.submission?.accepted) return value
  const observed = await (await ctx.call('mail_status', {receipt: value.submission})).wait()
  // Loss of access or a temporarily unavailable provider cannot erase a
  // delivery fact already witnessed in this conversation.
  if (observed.status !== 'completed') return {...value, refreshed: false}
  const current = {...value, deliveryEvidence: observed.value}
  if (JSON.stringify(observed.value) !== JSON.stringify(value.deliveryEvidence))
    await (await ctx.call('state_write', {key, version, value: current})).wait()
  return {...current, refreshed: true}
}
