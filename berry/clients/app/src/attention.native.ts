import { AppState } from "react-native"

/** On a phone the person is looking while the app is in the foreground. */
export const attentive = (): boolean => AppState.currentState === "active"

export const subscribeAttention = (listener: (attentive: boolean) => void): (() => void) => {
  let held = attentive()
  const subscription = AppState.addEventListener("change", () => { const now = attentive(); if (now !== held) { held = now; listener(now) } })
  listener(held)
  return () => subscription.remove()
}
