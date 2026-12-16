// Draft controls belong to the trusted client. The document only displays
// the addresses and attachments actually offered for this letter.
export function emailCard({senders, attachments}) {
  const escape = value => value.replace(/[&<>"']/g, ch => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'})[ch])
  const items = values => '<ul>' + values.map(value => '<li>' + escape(value) + '</li>').join('') + '</ul>'
  return '<!doctype html><html lang="en"><meta charset="utf-8"><body>' +
    (senders.length ? '<p>Available senders</p>' + items(senders.map(sender => sender.label))
      : '<p>Connect a sending mailbox to send this draft.</p>') +
    (attachments.length ? '<p>Attachments</p>' + items(attachments.map(file => file.filename)) : '') + '</body></html>'
}
