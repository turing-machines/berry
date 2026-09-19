/** The abort operations the phone's runtime lacks, in the one place the client may spell them. React Native's
 * AbortSignal is the `abort-controller` 3.0.0 polyfill (Libraries/Core/setUpXHR.js): it has `aborted` and the abort
 * event and nothing else, so `signal.throwIfAborted` is undefined and a signal carries no `reason`, `abort(reason)`
 * dropping its argument. Expo's runtime adds the statics `AbortSignal.timeout` and `AbortSignal.any`
 * (expo/src/winter/AbortSignal.ts) and leaves the prototype alone. A file opened in the viewer read its bytes to the
 * end and then showed "TypeError: undefined is not a function" as the document (2026-09-20, Pixel 9): the read's last
 * line called `signal.throwIfAborted()`. scripts/arch-check.ts refuses the raw call anywhere else under this tree. */
export function throwIfAborted(signal: AbortSignal): void {
  if (!signal.aborted) return
  throw (signal as { reason?: unknown }).reason ?? new DOMException("The operation was aborted.", "AbortError")
}
