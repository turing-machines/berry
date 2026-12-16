/** Send the human-edited draft using the sender and attachments reviewed in its original publication. */
export function send_email(argument) {
  const {review, input} = argument
  if (!review || !input || !['from', 'to', 'cc', 'subject', 'text'].every(key => typeof input[key] === 'string'))
    throw new Error('Select the original email draft.')
  const matches = review.senders.filter(sender => sender.label === input.from.trim())
  if (matches.length !== 1) throw new Error('Select one of the reviewed sending addresses.')
  const recipients = text => text.split(',').map(address => address.trim()).filter(Boolean)
  const sender = matches[0]
  return {resume: sent, state: null, wait: {operation: 'call', binding: './deliver_email.mjs#deliver_email', input: {
    mailbox: sender.id, revision: sender.revision, to: recipients(input.to), cc: recipients(input.cc),
    subject: input.subject, text: input.text, attachments: review.attachments}}}
}

export function sent(step) {
  const {status, value} = step.outcome
  // An interrupted child may already have submitted the letter. Preserve its
  // outcome so the publication cannot mistake that uncertainty for a refusal.
  return status === 'completed' ? value : {status}
}
