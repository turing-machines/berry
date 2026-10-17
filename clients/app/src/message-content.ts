import type {Json} from '../../../machine/memory/value.ts'
import {isMediaPart, readContent, type Part} from '../../../machine/ports/content.ts'
import {readPresentation, readSurface, type Presentation} from '../../../machine/ui/content.ts'
import type {InputAnswer} from '../../../machine/ui/input.ts'
import {hasKeys, isObject} from '../../../utils/object.ts'
import {fencedCode} from '../../../utils/markdown.ts'

export function inputAnswerText(answer: InputAnswer, labels: readonly string[]): string {
  return answer.status === 'declined' ? 'Declined' : [...labels, answer.text].filter(Boolean).join(' · ')
}

// An answer to a question is shown with its question, never as a chat message.
// A presentation of retained data, never permission admission: an unknown or
// malformed object is not an answer and stays visible as message content.
export function questionResponse(value: Json): boolean {
  if (!isObject(value)) return false
  try {
    if (hasKeys(value, ['inputResponse']) && isObject(value.inputResponse)) {
      const answer = value.inputResponse
      if (!hasKeys(answer, ['source', 'question', 'status', 'selected', 'text', 'labels'])
        || typeof answer.question !== 'string' || typeof answer.text !== 'string'
        || !Array.isArray(answer.selected) || !answer.selected.every(id => typeof id === 'string')
        || !Array.isArray(answer.labels) || !answer.labels.every(label => typeof label === 'string')
        || answer.labels.length !== answer.selected.length
        || !['answered', 'declined'].includes(String(answer.status))) return false
      readSurface(answer.source)
      return true
    }
    if (hasKeys(value, ['interactionResponse']) && isObject(value.interactionResponse)) {
      const answer = value.interactionResponse
      if (!hasKeys(answer, ['source', 'action'], ['values']) || !['accept', 'decline', 'cancel'].includes(String(answer.action))
        || answer.values !== undefined && (answer.action !== 'accept' || !isObject(answer.values))) return false
      readSurface(answer.source)
      return true
    }
  } catch { /* An invalid surface address is not an answer. */ }
  return false
}

// The bubble and its clipboard action share one projection, including
// surface-only messages. A surface reference is not copyable prose.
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
        if(!content || content.parts.length>32 || !content.parts.every(isMediaPart))throw Error('Invalid attachments')
        return {text,parts:content.parts}
      }catch{return {text:[text,'Attachment metadata is invalid.'].filter(Boolean).join('\n'),parts:[]}}
    }
  }
  try {
    if (!mine) {
      if(isObject(value) && hasKeys(value,['type','callId','publication']) && value.type==='ui.presentation' && typeof value.callId==='string')return {text:'',parts:[]}
      const presentation = readPresentation(value)
      if (presentation) return {text: presentation.presentation.flatMap(item => 'text' in item ? [item.text] : []).join('\n'), parts: [], presentation}
    }
    const content = readContent(value)
    if (content) return {text: content.parts.flatMap(part => 'text' in part ? [part.text] : []).join('\n'), parts: content.parts}
  } catch { /* Invalid structured output remains readable as original data. */ }
  return {text: typeof value === 'string' ? value : JSON.stringify(value, null, 2), parts: []}
}
