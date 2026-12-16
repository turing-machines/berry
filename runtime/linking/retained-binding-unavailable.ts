// Only the selected identity and the kind of refusal can cross the wire.
// The body, credentials and host acquisition diagnostics stay private.
export class RetainedBindingUnavailable extends Error {
  override readonly name = 'RetainedBindingUnavailable'
  readonly reason = 'BINDING_UNAVAILABLE'
  constructor(id: string, failure: 'changed' | 'missing' | 'model' | 'package', options?: ErrorOptions) {
    const target = /^[a-z0-9_.:/-]{1,160}$/i.test(id) ? '"' + id + '"' : 'a required operation'
    const detail = failure === 'model' ? 'Could not open model ' + target + '. Check the provider connection and selected model.'
      : failure === 'package' ? 'Could not load package operation ' + target + '. Check the saved package and its runner.'
      : target + (failure === 'missing' ? ' is missing.' : ' has changed.') + ' Reopen the session on a runtime with the original operation or start a new session.'
    super('Cannot resume this session. ' + detail, options)
  }
}
