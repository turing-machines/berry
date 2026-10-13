import type {Json} from '../memory/value.ts'
import {isObject} from '../../utils/object.ts'
import type {Classification, ClassificationInput, Questions} from '../models/classification.ts'
import {ModelConstraintError} from '../models/constraints.ts'
import {shareText} from './shared-text.ts'

// Context may factor repeated text losslessly before admission. Named questions
// are independent: partition only their batch, never evidence or one question.
// Prepare every part before proposing any calls: no partially judged task when
// a later question cannot fit. This uses the connection's own admission rules.
export function classificationRequests(model: Classification, input: ClassificationInput,
  settings: Readonly<Record<string, Json>>): readonly Readonly<{questions: Questions; args: Json}>[] {
  let state = input.state
  const prepare = (questions: Questions) => ({questions, args: model.prepare({...input, state, questions}, settings)})
  try { return [prepare(input.questions)] }
  catch (error) { if (!capacityError(error)) throw error }
  state = shareText(state)
  if (state !== input.state) {
    try {return [prepare(input.questions)]}
    catch (error) {if (!capacityError(error)) throw error}
  }
  const requests: {questions: Questions; args: Json}[] = []
  let current: {questions: Questions; args: Json} | undefined
  for (const [name, question] of Object.entries(input.questions)) {
    const single = {[name]: question}
    if (!current) { current = prepare(single); continue }
    try { current = prepare({...current.questions, ...single}) }
    catch (error) {
      if (!capacityError(error)) throw error
      requests.push(current)
      current = prepare(single)
    }
  }
  if (current) requests.push(current)
  return requests
}

function capacityError(error: unknown): boolean {
  return error instanceof ModelConstraintError && isObject(error.content)
    && isObject(error.content.error) && error.content.error.type === 'context_length_exceeded'
}

