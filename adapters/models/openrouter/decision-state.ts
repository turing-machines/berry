import type {Value} from '../../../runtime/memory/value.ts'
import {hasKeys, isObject} from '../../../utils/object.ts'
import {PartContext} from '../../content/part-context.ts'
import {readPart} from '../../content/parts.ts'
import {modelFiles, modelPart, type ModelInputAccess} from '../content.ts'
import {fitObservation} from '../image-content.ts'
import {fileText, refuseEncodedText, textLeaves} from '../text-input.ts'
import {readClassificationInput, type ClassificationInput} from '../../../runtime/models/classification.ts'

// System One accepts inline PNG/JPEG images, with a minimum edge of 280px.
// Only the evidence is fitted. Question labels and the retained input stay exact.
export async function admitDecisionImages(input: ClassificationInput): Promise<ClassificationInput> {
  const state = await fitObservation(input.state, {bytes: 1_048_576, edge: 1568, minimumEdge: 280})
  return state === input.state ? input : {...input, state}
}

type Image = Readonly<{mediaType: string; raw: string; filename?: string}>
type Part = Image | Readonly<{text: string}>

// A structured decision may include named observations. Keep the structure,
// expose provenance as data and send actual images as native media.
export function presentObservationInput(input: Value): Value {
  const images: Image[] = []
  const project = (value: Value, path: string): Value => {
    if (isObject(value) && hasKeys(value, ['parts'])) {
      if (!Array.isArray(value.parts) || !value.parts.length) throw new Error('Invalid observation parts')
      const parts: Part[] = []
      for (const item of value.parts.flatMap(value => PartContext.present(readPart(value)))) {
        const part = modelPart(item)
        if ('text' in part) {parts.push(part); continue}
        if (!('raw' in part.source)) throw new Error('Classification requires inline media')
        const image = {mediaType: part.mime.essence, raw: part.source.raw, ...(part.filename && {filename: part.filename})}
        const text = fileText({...image, mediaType: (item as {mediaType: string}).mediaType})
        if (text !== undefined) {parts.push({text}); continue}
        if (!['image/png', 'image/jpeg'].includes(part.mime.essence) || Object.keys(part.mime.parameters).length)
          throw new Error('Classification requires inline PNG or JPEG images')
        parts.push(image)
      }
      refuseEncodedText(parts.flatMap(part => 'text' in part ? [[path, part.text] as const] : []))
      if (parts.every(part => 'text' in part)) return parts.map(part => part.text).join('\n\n')
      if (path === '$') return {parts}
      return {parts: parts.map(part => {
        if ('text' in part) return part
        let index = images.findIndex(image => image.mediaType === part.mediaType && image.raw === part.raw)
        if (index === -1) index = images.push(part) - 1
        return {attached: index + 1, mediaType: part.mediaType, ...(part.filename && {filename: part.filename})}
      })}
    }
    if (Array.isArray(value)) return value.map((child, index) => project(child, path + '[' + index + ']'))
    if (isObject(value)) {
      if (typeof value.mediaType === 'string' && ('raw' in value || 'url' in value)) throw new Error('Native media outside the model content envelope')
      return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, project(child, path + '[' + JSON.stringify(key) + ']')]))
    }
    if (typeof value === 'string') refuseEncodedText([[path, value]])
    return value
  }
  const projected = project(input, '$')
  return images.length ? {parts: [{text: JSON.stringify(projected) + '\n\nEach {"attached": n} names the media part n that follows.'}, ...images]} : projected
}

export async function decisionInput(value: Value, modalities: readonly string[], bytes: number, access: ModelInputAccess): Promise<ClassificationInput> {
  const original = readClassificationInput(value)
  const state = await modelFiles(original.state, modalities, bytes, access)
  const evidence = await admitDecisionImages({...original, state})
  const questions = evidence.questions
  refuseEncodedText(textLeaves(questions, '$'))
  const presented = presentObservationInput(evidence.state)
  if (!isObject(presented) || !hasKeys(presented, ['parts'])) return {state: presented, questions}
  const parts = presented.parts as readonly Part[]
  return {state: parts.map(part => {
    if ('text' in part) return part.text
    if (!modalities.includes('image')) throw new Error('The selected classifier does not accept image input')
    return {type: 'image_url', image_url: {url: 'data:' + part.mediaType + ';base64,' + part.raw}}
  }), questions}
}
