import {Content} from '../memory/content.ts'
import {name, nameSchema} from './name.ts'

// Two JSON strings in an array add seven syntax bytes. An accepted UTF-8
// byte can expand to six bytes when JSON escapes a control character.
export function scopedName(scope: string, id: string): string {
  return new Content([name(scope), name(id)], 2 * 6 * nameSchema.maxLength + 7).ref
}
