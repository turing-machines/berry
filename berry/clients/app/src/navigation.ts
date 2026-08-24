import { useCallback, useEffect, useState } from "react"
import { BackHandler, Platform } from "react-native"
import { GlassRoute } from "./route.ts"

type Browser = Readonly<{
  location: Location
  history: History
  addEventListener: Window["addEventListener"]
  removeEventListener: Window["removeEventListener"]
}>

const browserOf = (): Browser | undefined => {
  const held = globalThis as typeof globalThis & Partial<Browser>
  return held.location === undefined || held.history === undefined || held.addEventListener === undefined || held.removeEventListener === undefined
    ? undefined
    : held as Browser
}

const currentRoute = (): GlassRoute => {
  const browser = browserOf()
  return browser === undefined ? GlassRoute.chat() : GlassRoute.parse(browser.location.pathname, browser.location.search)
}

type NavigationState = Readonly<{ berryDepth?: number }>

/** The one owner of route transitions. Browser history is used where it
 * exists; native Glass keeps the same route value locally. */
export const useGlassNavigation = (): Readonly<{
  route: GlassRoute
  openChat: () => void
  openMemory: (address?: string) => void
  back: () => void
}> => {
  const [route, setRoute] = useState(currentRoute)

  useEffect(() => {
    const browser = browserOf()
    if (browser === undefined) return
    const state = browser.history.state as NavigationState | null
    if (state?.berryDepth === undefined) browser.history.replaceState({ berryDepth: 0 }, "", route.href)
    const changed = (): void => setRoute(currentRoute())
    browser.addEventListener("popstate", changed)
    return () => browser.removeEventListener("popstate", changed)
  }, [])

  const visit = useCallback((next: GlassRoute): void => {
    const browser = browserOf()
    if (currentRoute().href === next.href) {
      setRoute(next)
      return
    }
    if (browser !== undefined) {
      const state = browser.history.state as NavigationState | null
      browser.history.pushState({ berryDepth: (state?.berryDepth ?? 0) + 1 }, "", next.href)
    }
    setRoute(next)
  }, [])

  const back = useCallback((): void => {
    const browser = browserOf()
    const state = browser?.history.state as NavigationState | null | undefined
    if (browser !== undefined && (state?.berryDepth ?? 0) > 0) {
      browser.history.back()
      return
    }
    const chat = GlassRoute.chat()
    if (browser !== undefined) browser.history.replaceState({ berryDepth: 0 }, "", chat.href)
    setRoute(chat)
  }, [])

  useEffect(() => {
    if (Platform.OS === "web" || route.kind !== "memory") return
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      back()
      return true
    })
    return () => subscription.remove()
  }, [back, route.kind])

  return {
    route,
    openChat: () => visit(GlassRoute.chat()),
    openMemory: (address?: string) => visit(GlassRoute.memory(address)),
    back,
  }
}
