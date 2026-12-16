import type {Value} from '../../runtime/memory/value.ts'
import type {Part} from './parts.ts'
import {readObservation, readAnnotation, readView, observationContext, annotationContext, viewContext, type Annotation, type Observation, type Selector} from './annotation.ts'

// Each optional statement has its own validity. A malformed source cannot
// erase the pixels or a valid renderer observation. Producers require valid
// statements; readers expose the errors without inventing missing context.
export class PartContext {
  readonly annotation: Annotation | undefined
  readonly view: Value | undefined
  readonly observation: Observation | undefined
  readonly errors: readonly Readonly<{field: string; message: string}>[]

  constructor(part: Readonly<{metadata?: Readonly<Record<string, Value>>}>) {
    const errors: {field: string; message: string}[] = []
    const read = <T>(field: string, decode: (value: unknown) => T): T | undefined => {
      const value = part.metadata?.[field]
      if (value === undefined) return undefined
      try {return decode(value)}
      catch (error) {errors.push({field, message: (error as Error).message}); return undefined}
    }
    this.annotation = read(annotationContext, readAnnotation)
    this.view = read(viewContext, readView)
    this.observation = read(observationContext, readObservation)
    this.errors = Object.freeze(errors.map(error => Object.freeze(error)))
    Object.freeze(this)
  }

  validate(): this {
    if (this.errors.length) throw new Error(this.errors[0]!.message)
    return this
  }

  get sources() {return this.annotation?.target}

  // The model can read the selected text at its W3C selector. Keeping exact
  // there preserves the selector even when it is nested under refinedBy.
  static present(part: Part): readonly Part[] {
    const {metadata, ...payload} = part
    if (!metadata) return [payload]
    if ('file' in payload) {
      // File operands may carry domain metadata such as units. Reserved
      // statements are validated and presented only by their own fields.
      const {[annotationContext]: _sources, [viewContext]: _view, [observationContext]: _observation, ...other} = metadata
      if (Object.keys(other).length) Object.assign(payload, {metadata: other})
    }
    const {annotation, view, observation, errors} = new PartContext(part)
    if (!annotation && view === undefined && !observation && !errors.length) return [payload]
    const fields = {...annotation, ...(view !== undefined && {[viewContext]: view}),
      ...(observation && {[observationContext]: observation}), ...(errors.length && {invalidMetadata: errors.map(error => error.field)})}
    if (annotation && 'text' in payload) {
      for (const [index, source] of annotation.target.entries()) {
        const selectors: readonly Selector[] = (Array.isArray(source.selector) ? source.selector : source.selector ? [source.selector] : [])
        for (const [offset, selector] of selectors.entries()) {
          let path = 'target[' + index + '].selector' + (Array.isArray(source.selector) ? '[' + offset + ']' : '')
          for (let node: Selector | undefined = selector; node; node = node.refinedBy) {
            if (node.type === 'TextQuoteSelector' && node.exact === payload.text)
              return [{text: JSON.stringify(fields)}, {text: 'Selected text is ' + path + '.exact'}]
            path += '.refinedBy'
          }
        }
      }
    }
    return [{text: JSON.stringify(fields)}, payload]
  }
}
