// A receipt proves acceptance at one journal revision, not execution of an
// external effect. Input identity permits safe replay after consumption.
export type Receipt = Readonly<{request: string; revision: number; input: string | null}>

export const receiptSchema = {type: 'object', additionalProperties: false, required: ['request', 'revision', 'input'], properties: {
  request: {type: 'string'}, revision: {type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER},
  input: {type: ['string', 'null']},
}} as const
