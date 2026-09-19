import { Platform } from "react-native"
import { setAudioModeAsync } from "expo-audio"
import { mediaSessions } from "./media-session-store.ts"
import type { AudioRoute } from "./audio-route.ts"

/** A phone's call comes out of the loudspeaker or the earpiece, the person's choice in the call's row and kept from
 * one call to the next. The route is the system's while a call lasts and is given back when it ends: a phone left in
 * its communication mode plays everything after the call through the earpiece. It follows the app's one media session
 * rather than a screen, since the row leaves with its screen and the call goes on. iOS keeps its own audio session
 * under native WebRTC, untried here, so the choice is Android's for now. */
class PhoneAudioRoute implements AudioRoute {
  #speaker = true
  #calling = false
  readonly #listeners = new Set<() => void>()

  constructor() {
    mediaSessions.subscribe(() => {
      const calling = mediaSessions.snapshot().session?.client.kind === "call"
      if (calling === this.#calling) return
      this.#calling = calling
      this.#apply(calling ? this.#speaker : true)
    })
  }
  subscribe = (listener: () => void): (() => void) => { this.#listeners.add(listener); return () => { this.#listeners.delete(listener) } }
  speaker = (): boolean => this.#speaker
  choose = (speaker: boolean): void => {
    if (speaker === this.#speaker) return
    this.#speaker = speaker
    for (const listener of this.#listeners) listener()
    if (this.#calling) this.#apply(speaker)
  }
  #apply(speaker: boolean): void {
    void setAudioModeAsync({ shouldRouteThroughEarpiece: !speaker, playsInSilentMode: true }).catch(error => console.warn(`audio route: ${error instanceof Error ? error.message : String(error)}`))
  }
}

export const audioRoute: AudioRoute | undefined = Platform.OS === "android" ? new PhoneAudioRoute() : undefined
