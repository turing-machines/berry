import type {Json} from '../../../machine/memory/value.ts'
import {readContent, type Part} from '../../../machine/ports/content.ts'
import {readPresentation, readSurface, type Presentation} from '../../../machine/ui/content.ts'
import type {InputAnswer} from '../../../machine/ui/input.ts'
import {hasKeys, isObject} from '../../../utils/object.ts'
import {fencedCode} from '../../../utils/markdown.ts'

export function inputAnswerText(answer: InputAnswer, labels: readonly string[]): string {
  return answer.status === 'declined' ? 'Declined' : [...labels, answer.text].filter(Boolean).join(' · ')
}

// A presentation of retained data, never permission admission. Keep unknown or
// malformed objects visible; ordinary authored JSON is still message content.
function responseText(value: Json): string | undefined {
  if (!isObject(value)) return
  if (hasKeys(value, ['inputResponse']) && isObject(value.inputResponse)) {
    const answer = value.inputResponse
    if (!hasKeys(answer, ['source', 'question', 'status', 'selected', 'text', 'labels'])
      || typeof answer.question !== 'string' || typeof answer.text !== 'string'
      || !Array.isArray(answer.selected) || !answer.selected.every(id => typeof id === 'string')
      || !Array.isArray(answer.labels) || !answer.labels.every(label => typeof label === 'string')
      || answer.labels.length !== answer.selected.length
      || !['answered', 'declined'].includes(String(answer.status))) return
    readSurface(answer.source)
    return inputAnswerText(answer as InputAnswer, answer.labels as string[])
  }
  if (hasKeys(value, ['interactionResponse']) && isObject(value.interactionResponse)) {
    const answer = value.interactionResponse
    if (!hasKeys(answer, ['source', 'action'], ['values'])) return
    readSurface(answer.source)
    if (answer.action === 'accept') {
      if (answer.values === undefined) return 'Continued'
      if (isObject(answer.values)) return 'Form submitted'
    } else if (answer.values === undefined) {
      if (answer.action === 'decline') return 'Request declined'
      if (answer.action === 'cancel') return 'Request cancelled'
    }
  }
}

// The bubble and its clipboard action share one projection, including restored
// answers and surface-only messages. A surface reference is not copyable prose.
export function messageContent(value: Json, mine: boolean): Readonly<{
  text: string; parts: readonly Part[]; presentation?: Presentation
}> {
  if(!mine && typeof value==='string'){
    const block=fencedCode(value,'attachments')
    if(block){
      const text=[block.before,block.after].filter(Boolean).join('\n')
      if(!block.closed)return {text,parts:[]}
      try{
        if(block.body.length>262144 || fencedCode(block.after,'attachments'))throw Error('Invalid attachment response')
        const content=readContent(JSON.parse(block.body))
        if(!content || content.parts.length>32 || content.parts.some(part=>'text' in part))throw Error('Invalid attachments')
        return {text,parts:content.parts}
      }catch{return {text:[text,'Attachment metadata is invalid.'].filter(Boolean).join('\n'),parts:[]}}
    }
  }
  try {
    if (mine) {
      const text = responseText(value)
      if (text !== undefined) return {text, parts: []}
    } else {
      if(isObject(value) && hasKeys(value,['type','callId','publication']) && value.type==='ui.presentation' && typeof value.callId==='string')return {text:'',parts:[]}
      const presentation = readPresentation(value)
      if (presentation) return {text: presentation.presentation.flatMap(item => 'text' in item ? [item.text] : []).join('\n'), parts: [], presentation}
    }
    const content = readContent(value)
    if (content) return {text: content.parts.flatMap(part => 'text' in part ? [part.text] : []).join('\n'), parts: content.parts}
  } catch { /* Invalid structured output remains readable as original data. */ }
  return {text: typeof value === 'string' ? value : JSON.stringify(value, null, 2), parts: []}
}

// Older questions can contain an entire structured operation after their prose.
// Disclose that complete payload separately, without rewriting the saved request
// or interpreting its contents as executable authority. This is protocol agnostic.
export function questionContent(question: string): Readonly<{text: string; title?: string; details?: string}> {
  const start = /\n(?=[{[])/u.exec(question)?.index
  if (start === undefined || !question.slice(0, start).trim()) return {text: question}
  try {
    const details = question.slice(start + 1), value: unknown = JSON.parse(details)
    if (!isObject(value) && !Array.isArray(value)) return {text: question}
    const title = isObject(value) && typeof value.title === 'string' && value.title.length <= 256 ? value.title : undefined
    return {text: question.slice(0, start), details, ...(title ? {title} : {})}
  } catch {return {text: question}}
}
