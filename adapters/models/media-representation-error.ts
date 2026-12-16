import {mediaModality} from '../content/parts.ts'
import type {MediaType} from '../../utils/media-type.ts'

// An accepted part has no usable representation in the selected provider
// request. Authority, integrity and cancellation errors must still propagate.
export class MediaRepresentationError extends Error {
  describe(operand: object) {
    return {...operand, presented: false, reason: this.message}
  }

  static modality(mime: MediaType, modalities: readonly string[]) {
    if (!modalities.includes(mediaModality(mime))) {
      return new MediaRepresentationError(`The selected model accepts ${modalities.join(', ')} input and cannot present ${mime.essence}.`)
    }
  }
}
