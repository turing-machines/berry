import {mailAddress} from '../../utils/email.ts'
import {utf8Length} from '../../utils/utf8.ts'

export type MailAttachmentLimits = Readonly<{maximumCount: number; maximumBytes: number}>
export type MailSendLimits = Readonly<{maximumRecipients: number; maximumRecipientsPerField: number;
  maximumSubjectCharacters: number; maximumTextBytes: number; attachments: MailAttachmentLimits | null}>
export type LetterText = Readonly<{to: readonly string[]; cc?: readonly string[]; subject: string; text: string; inReplyTo?: string}>

// Validate the admitted letter against the selected sender's actual limits.
// Provider integration and composition code must not maintain their own address rules.
export function validLetter(letter: LetterText, limits: MailSendLimits): boolean {
  const recipients = (values: unknown, required: boolean) => Array.isArray(values) && values.length >= (required ? 1 : 0)
    && values.length <= limits.maximumRecipientsPerField && values.every(mailAddress)
  return recipients(letter.to, true) && (letter.cc === undefined || recipients(letter.cc, false))
    && letter.to.length + (letter.cc?.length ?? 0) <= limits.maximumRecipients
    && typeof letter.subject === 'string' && letter.subject.length <= limits.maximumSubjectCharacters && !/[\r\n\0]/.test(letter.subject)
    && typeof letter.text === 'string' && utf8Length(letter.text) <= limits.maximumTextBytes
    && (letter.inReplyTo === undefined || /^<[^\s<>]{1,900}>$/.test(letter.inReplyTo))
}
