import { useEffect, useState } from "react"
import { Appearance } from "react-native"
import { tokensOf, type Scheme } from "./palette.ts"
import { color } from "./theme"

/** The scheme the app draws in now: the palette the theme projection holds, whatever chose it. */
export const schemeNow = (): Scheme => color.ink === tokensOf("dark").ink ? "dark" : "light"

/** The scheme as it changes: the system's change is heard, the app's own choice is read at every draw. */
export const useScheme = (): Scheme => {
  const [scheme, setScheme] = useState<Scheme>(schemeNow)
  useEffect(() => {
    const subscription = Appearance.addChangeListener(() => setScheme(schemeNow()))
    return () => subscription.remove()
  }, [])
  const now = schemeNow()
  return now === scheme ? scheme : now
}
