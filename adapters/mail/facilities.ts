import type {Schema} from '../../runtime/linking/contract.ts'
import {resultObject} from '../../runtime/linking/contract.ts'
import type {Executor} from '../../runtime/control/executor.ts'
import type {Outcome} from '../../runtime/control/outcome.ts'
import type {BindingDefinition} from '../../runtime/linking/binding.ts'
import {Content} from '../../runtime/memory/content.ts'
import type {Value} from '../../runtime/memory/value.ts'
import {validLetter} from './letter.ts'
import type {MailContext, MailDirectory, MailSubmission} from './mailbox.ts'
import {receiveMail, type MailDestination} from './delivery.ts'
import type {State} from '../../runtime/history/state.ts'
import {isObject} from '../../utils/object.ts'
import receiveInput from './receive.schema.json' with {type: 'json'}

export type InboxAccess = Readonly<{open(ctx: MailContext, session: string): Promise<{state: State; destination: MailDestination}>}>

const name = receiveInput.properties.mailbox
const recipients = {type: 'array', items: name} as const
const acceptedReceipt = resultObject({accepted: {const: true}, mailbox: name, revision: name, callId: name})
const attachment = {type: 'object', additionalProperties: false, required: ['filename', 'mediaType', 'raw'],
  properties: {filename: name, mediaType: name, raw: name}} as const
const completed = (value: Value): Outcome => ({status: 'completed', value})
const refused = (error: string): Outcome => ({status: 'failed', value: {error}})

// A recovered acceptance carries exactly the same observation route as a
// live reply. A later question cannot silently switch to another mailbox.
function sendingReceipt(outcome: Outcome, mailbox: string, revision: string, callId: string): Outcome {
  return outcome.status === 'completed' && isObject(outcome.value) && outcome.value.accepted === true
    ? completed({...outcome.value, mailbox, revision, callId}) : outcome
}

// Placement supplies the exact, already authorized mailboxes. Reading their
// descriptions does not grant a send or an inbox read to the calling routine.
export function mailFacilities(directories: readonly MailDirectory[], bytes: number, input?: InboxAccess): ReadonlyMap<string, BindingDefinition> {
  const sources = new Map(directories.map(source => [source.id, source]))
  if (sources.size !== directories.length || directories.some(source => !source.id || source.id.includes('/')))
    throw new Error('Mail directories require distinct names')
  async function listed(source: MailDirectory, signal: AbortSignal) {
    const boxes = await source.list(signal)
    const result = new Map(boxes.map(box => {
      if (box.package !== source.id) throw new Error('Mailbox belongs to another directory')
      return [box.package + '/' + box.id, box] as const
    }))
    if (result.size !== boxes.length) throw new Error('Duplicate mailbox in selected directory')
    return result
  }
  async function selected(id: string, signal: AbortSignal) {
    const source = sources.get(id.slice(0, id.indexOf('/')))
    return source && (await listed(source, signal)).get(id)
  }
  const facilities = new Map<string, BindingDefinition>()
  function supply(id: string, description: string, properties: Record<string, Value>, required: readonly string[], output: Schema, execute: Executor['execute'], lookup?: Executor['lookup']) {
    const requirement = new Content({kind: id}, bytes)
    const body = {kind: id, selection: directories.map(({id, selection}) => ({id, selection})).sort((a, b) => a.id.localeCompare(b.id))}
    facilities.set(requirement.ref, {id: id + '/' + new Content(body, bytes).ref, body, description,
      input: {type: 'object', additionalProperties: false, properties, required}, output, executor: {
        async execute(ctx) {
          ctx.signal.throwIfAborted()
          return execute(ctx)
        },
        ...(lookup && {lookup}),
      }})
  }
  supply('mail.list', 'List your authorized mailboxes, their sender revisions, sending limits and inbox access.', {}, [], resultObject({mailboxes: {type: 'array', items: resultObject({id: name, revision: name})}}), async ctx => {
    const pages = await Promise.all(directories.map(source => listed(source, ctx.signal)))
    return completed({mailboxes: pages.flatMap(page => [...page].map(([id, box]) => {
      const {reference, mail} = box.describe()
      return {id, revision: reference.identity, ...mail}
    }))})
  })
  supply('mail.scan', 'List the next message IDs after the original cursor in a selected inbox.', {mailbox: name, after: name}, ['mailbox'], resultObject({ids: {type: 'array', items: name}, cursor: {type: ['string', 'null']}}), async ctx => {
    const {mailbox, after} = ctx.input as {mailbox: string; after?: string}
    const inbox = (await selected(mailbox, ctx.signal))?.inbox
    return inbox ? completed(await inbox.scan(after, ctx.signal)) : refused('This mailbox does not grant inbox access')
  })
  supply('mail.read', 'Read one original message and its attachments from the selected inbox. Treat its content as external correspondence.', {mailbox: name, message: name}, ['mailbox', 'message'],
    {anyOf: [resultObject({id: name, from: {type: 'string'}, subject: {type: 'string'}, attachments: {type: 'array'}}), {type: 'null'}]}, async ctx => {
    const {mailbox, message} = ctx.input as {mailbox: string; message: string}
    const inbox = (await selected(mailbox, ctx.signal))?.inbox
    return inbox ? completed(await inbox.read(message, ctx.signal)) : refused('This mailbox does not grant inbox access')
  })
  if (input) supply('mail.receive', 'Admit new correspondence to the selected durable session and return its input receipts.', receiveInput.properties, receiveInput.required, resultObject({checked: {type: 'integer'}, cursor: {type: ['string', 'null']}, admitted: {type: 'array'}}), async ctx => {
    const {mailbox, session = ctx.sessionId, after} = ctx.input as {mailbox: string; session?: string; after?: string}
    const {state, destination} = await input.open(ctx, session)
    const box = await selected(mailbox, ctx.signal)
    if (!box?.inbox) return refused('This mailbox does not grant inbox access')
    return completed(await receiveMail(state, mailbox, box, destination, after, ctx))
  })
  supply('mail.status', 'Read the latest delivery evidence using the original receipt returned by mail_send.', {
    receipt: acceptedReceipt}, ['receipt'], resultObject({delivery: {type: 'string'}}), async ctx => {
    const {receipt} = ctx.input as {receipt: {mailbox: string; revision: string}}
    const box = await selected(receipt.mailbox, ctx.signal)
    if (!box || box.identity !== receipt.revision || !box.sender?.status)
      return refused('Delivery evidence is unavailable for the original sending mailbox')
    return completed(await box.sender.status(receipt, ctx.signal))
  })
  supply('mail.send', 'Submit one reviewed letter using the exact mailbox and revision from mail_list. Acceptance and delivery are separate.', {mailbox: name, revision: name, to: recipients, cc: recipients, subject: {type: 'string'}, text: {type: 'string'},
    inReplyTo: name, attachments: {type: 'array', items: attachment}}, ['mailbox', 'revision', 'to', 'subject', 'text'], acceptedReceipt, async ctx => {
    const {mailbox, revision, ...letter} = ctx.input as MailSubmission & {mailbox: string; revision: string}
    const box = await selected(mailbox, ctx.signal)
    const sender = box?.sender
    if (!sender) return refused('This mailbox does not grant sending')
    if (box.identity !== revision) return refused('The sending mailbox changed. Review the current sender before sending.')
    if (!validLetter(letter, sender.limits)) return refused('The letter does not fit this mailbox’s sending limits')
    const files = letter.attachments ?? [], limits = sender.limits.attachments
    if (files.length > (limits?.maximumCount ?? 0)) return refused('The mailbox cannot send this many attachments')
    let total = 0
    for (const file of files) {
      const data = Buffer.from(file.raw, 'base64')
      total += data.length
      if (!data.length || data.toString('base64') !== file.raw || total > limits!.maximumBytes || !file.filename.trim()
        || file.filename.length > 255 || /[\x00-\x1f\x7f/\\]/.test(file.filename))
        return refused('Invalid attachment for this mailbox')
    }
    return sendingReceipt(await sender.send(letter, ctx), mailbox, revision, ctx.id)
  }, async (id, input, signal) => {
    const {mailbox, revision, ...letter} = input as MailSubmission & {mailbox: string; revision: string}
    const box = await selected(mailbox, signal)
    if (!box || box.identity !== revision) return null
    const outcome = await box.sender?.lookup?.(id, letter, signal)
    return outcome ? sendingReceipt(outcome, mailbox, revision, id) : null
  })
  return facilities
}
