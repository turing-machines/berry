export const mimeText = 'Original message body\n' + 'A later paragraph remains readable.\n'.repeat(2100)
export const mimeAttachment = Buffer.from([0, 255, 1, 2, 3, 13, 10, 0])

// Literal RFC message framing is independent of the writer under test. It
// includes nested alternatives, repeated extensions, binary and embedded mail.
export function mimePreview(): Buffer {
  return Buffer.from([
    'From: Author <author@example.test>', 'To: Reader <reader@example.test>',
    'Subject: =?UTF-8?Q?Native_mail_=E2=9C=93?=', 'Message-ID: <native@example.test>',
    'X-Vendor: first', 'X-Vendor: second', 'MIME-Version: 1.0', 'Content-Type: multipart/mixed; boundary="outer"', '',
    'Preserve this preamble.', '--outer', 'Content-Type: multipart/alternative; boundary="inner"', '',
    '--inner', 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '', Buffer.from(mimeText).toString('base64'),
    '--inner', 'Content-Type: text/html; charset=utf-8', '', '<p>HTML alternative</p><img src="https://mail.invalid/pixel"><script>throw Error("must stay inert")</script>',
    '--inner--', '--outer', 'Content-Type: application/octet-stream', 'Content-Disposition: attachment; filename="KEEP.BIN"',
    'Content-Transfer-Encoding: base64', 'X-Attachment-Note: preserve', '', mimeAttachment.toString('base64'),
    '--outer', 'Content-Type: message/rfc822', 'Content-Disposition: attachment; filename="forward.eml"', '',
    'Subject: Embedded original', 'Content-Type: text/plain', '', 'Do not flatten this message.', '--outer--', 'Preserve this epilogue.', '',
  ].join('\r\n'))
}
