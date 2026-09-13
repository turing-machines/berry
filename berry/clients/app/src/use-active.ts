import { useEffect, useState } from "react"
import { AppState, Platform } from "react-native"

/** Mobile backgrounding releases live viewers; the server keeps the machine running. */
export function useActive(): boolean {
  const [active, setActive] = useState(Platform.OS === "web" || AppState.currentState === "active")
  useEffect(() => {
    if (Platform.OS === "web") return
    const listener = AppState.addEventListener("change", state => setActive(state === "active"))
    return () => listener.remove()
  }, [])
  return active
}
