import type {Value} from '../../runtime/memory/value.ts'
import {isObject} from '../../utils/object.ts'
import {readableHTML} from '../http/html.ts'

// Preserve both original bodies. A text-only client can display HTML-only
// correspondence without importing an HTML parser or rendering active content.
export function mailContent(mail: Value): Value {
  if (!isObject(mail) || typeof mail.text === 'string' || typeof mail.html !== 'string') return mail
  return {...mail, readableText: readableHTML(mail.html)}
}
