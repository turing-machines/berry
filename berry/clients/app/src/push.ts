/** Where this device's push token comes from. A browser, the desktop shell and a build without the push service have
 * none, and then nothing here ever reaches the Cloud. */
export type PushSource = Readonly<{
  platform: string
  /** Asks the system's leave where it was not given yet, and answers the token; nothing where the device has none:
   * leave refused, a build without the push service, a simulator. */
  token(): Promise<string | undefined>
  /** The system replaced the device's token: the listener asks for it again. */
  onRotate(listener: () => void): () => void
}>
/** The Cloud's door for this sign-in's device. The device is bound there to the sign-in that named it, so forgetting
 * needs no token, and a sign-out retires it without a word from here. */
export type PushDoor = Readonly<{
  /** False: this Cloud offers no push, and asking again would change nothing. */
  register(token: string, platform: string): Promise<boolean>
  unregister(): Promise<void>
}>
export type PushStanding = Readonly<{ signedIn: boolean; enabled: boolean }>

/** A token in a log: enough to tell two apart, never enough to send to. */
export const tokenTag = (token: string): string => `…${token.replace(/\]$/, "").slice(-4)}`

/** One law: the Cloud holds this device's token exactly while the person is signed in with notices on. Every change
 * of standing, every return to the app and every rotation asks for the same thing again; what already holds costs
 * nothing, and what failed (no network at sign-in) is simply asked again the next time. */
export class PushRegistration {
  readonly #source: PushSource
  readonly #door: PushDoor
  readonly #log: (line: string) => void
  #standing: PushStanding = { signedIn: false, enabled: false }
  #registered: string | undefined
  /** Whether the Cloud was told to forget, so switching off is said once and not at every return to the app. */
  #forgotten = false
  /** This Cloud offers no push: said once, and the device's token is never asked for again in this process. */
  #unoffered = false
  #settled: Promise<void> = Promise.resolve()
  #stopRotation: (() => void) | undefined

  constructor(source: PushSource, door: PushDoor, log: (line: string) => void = () => undefined) {
    this.#source = source
    this.#door = door
    this.#log = log
  }

  /** Whether the Cloud reaches this device now: the app's own notifier stays the one road until it does. */
  get registered(): boolean { return this.#registered !== undefined }

  /** Serial, so a switch flipped twice settles at the last word. Never throws: a notice road that fails costs the app nothing. */
  sync(standing: PushStanding = this.#standing): Promise<void> {
    this.#standing = standing
    this.#settled = this.#settled.then(() => this.#settle()).catch(error => this.#log(`push: ${error instanceof Error ? error.message : String(error)}`))
    return this.#settled
  }

  close(): void { this.#stopRotation?.(); this.#stopRotation = undefined }

  async #settle(): Promise<void> {
    const { signedIn, enabled } = this.#standing
    // Signed out, the sign-in that held the device is gone and the Cloud dropped the device with it.
    if (!signedIn) { this.#registered = undefined; this.#forgotten = false; return }
    if (!enabled) {
      if (this.#forgotten) return
      await this.#door.unregister()
      this.#registered = undefined
      this.#forgotten = true
      this.#log("push: this device is forgotten, notices are off")
      return
    }
    if (this.#registered !== undefined || this.#unoffered) return
    const token = await this.#source.token()
    if (token === undefined) { this.#log("push: this device has no push token (leave refused, or a build without the push service)"); return }
    if (!await this.#door.register(token, this.#source.platform)) { this.#unoffered = true; this.#log("push: this Cloud offers no push"); return }
    this.#registered = token
    this.#forgotten = false
    this.#log(`push: registered ${tokenTag(token)}`)
    this.#stopRotation ??= this.#source.onRotate(() => { this.#registered = undefined; void this.sync() })
  }
}
