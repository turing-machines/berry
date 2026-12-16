// Only these public, source-specific failures cross the read boundary.
// Storage driver diagnostics and the protected values stay with their owner.
export class ObservationRefused extends Error {
  readonly reason: 'INVALID_POSITION' | 'OUTPUT_EXPIRED' | 'HISTORY_UNAVAILABLE' | 'CONTENT_UNAVAILABLE' | 'SESSION_INACTIVE' | 'SESSION_NOT_FOUND' | 'AUTHORITY'

  static restore(message: string, reason: ObservationRefused['reason']) {
    const refusal = new ObservationRefused(message, reason)
    refusal.message = message
    return refusal
  }

  constructor(message: string, reason: ObservationRefused['reason'] = 'HISTORY_UNAVAILABLE', options?: ErrorOptions) {
    super(reason === 'INVALID_POSITION' ? message + '. Start a new read and use the position returned for the same query and session.'
      : reason === 'CONTENT_UNAVAILABLE' ? message + '. Read the history entry and use the file or content reference recorded there.'
      : message, options)
    this.reason = reason
  }
}
