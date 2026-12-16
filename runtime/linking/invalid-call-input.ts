// Only a refusal of the caller's arguments is safe to return at admission.
export class InvalidCallInput extends Error {
  static readonly reason = 'INVALID_CALL_INPUT'
  override readonly name = 'InvalidCallInput'
  readonly reason = InvalidCallInput.reason
}
