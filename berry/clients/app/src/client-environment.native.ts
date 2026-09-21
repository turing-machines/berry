import Constants from "expo-constants"
import * as SecureStore from "expo-secure-store"
import { createAuthClient } from "better-auth/react"
import { expoClient } from "@better-auth/expo/client"
import { reloadAppAsync } from "expo"
import { fetch as nativeFetch } from "expo/fetch"
import { parseJson } from "../../../utils/parse-json.cjs"
import { randomUUID } from "expo-crypto"
import { File } from "expo-file-system"
import { saveResponse } from "./save-download.native.ts"
import type { TransferResult } from "./transfer-result.ts"
import { sessionBearer } from "./session-bearer.ts"
import { Platform, Share } from "react-native"

const configuration = Constants.expoConfig?.extra
export const appScheme = String(configuration?.appScheme ?? "berry-stage")

/** An account server this build may sign in to: HTTPS anywhere, plain HTTP only for a developer's Cloud on the
 * phone's own loopback, where `adb reverse` lands it. */
const accountOrigin = (value: unknown, loopback: boolean): string => {
  const url = new URL(String(value))
  if (url.origin !== value || !(url.protocol === "https:" || (loopback && url.protocol === "http:" && ["127.0.0.1", "localhost"].includes(url.hostname)))) throw new Error("The mobile build requires an HTTPS cloud origin")
  return url.origin
}
const distribution = accountOrigin(configuration?.cloudOrigin ?? "https://app.stage.strawberry.ai", false)
const devCloud = configuration?.devCloudOrigin === undefined ? undefined : accountOrigin(configuration.devCloudOrigin, true)

export type CloudChoice = Readonly<{ label: string; origin: string }>
/** The Clouds this build signs in to: the distribution's, and in a preview a developer's own. A store build holds one,
 * so it shows no choice. */
export const clouds: readonly CloudChoice[] = [{ label: "Berry Cloud", origin: distribution }, ...(devCloud ? [{ label: "Dev Cloud", origin: devCloud }] : [])]
const cloudKey = `${appScheme}.cloud`
const chosen = (): string | null => { try { return SecureStore.getItem(cloudKey) } catch { return null } }
/** One Cloud for the life of the process: every module reads the same origin, so another choice restarts the app. */
export const cloudOrigin = devCloud !== undefined && chosen() === devCloud ? devCloud : distribution
export async function chooseCloud(origin: string): Promise<void> {
  if (!clouds.some(cloud => cloud.origin === origin)) throw new Error("This build does not connect to that Cloud")
  if (origin === cloudOrigin) return
  await SecureStore.setItemAsync(cloudKey, origin)
  await reloadAppAsync("The person chose another Cloud")
}

/** How this phone names itself where a sign-in is made, so the account's list of sign-ins says "Pixel 9; Android 15"
 * instead of the networking library's name. */
const device = Platform.OS === "android"
  ? `${(Platform.constants as { Model?: string }).Model ?? "Phone"}; Android ${(Platform.constants as { Release?: string }).Release ?? ""}`.trim()
  : `iOS ${Platform.Version}`
const clientName = `Berry/${Constants.expoConfig?.version ?? "0"} (${device.replace(/[^\x20-\x7e]|[()]/g, "")})`

/** Better Auth owns session persistence; credentials only travel to the chosen cloud origin, each Cloud keeping its own sign-in. */
class NativeClientEnvironment {
  readonly auth = createAuthClient({ baseURL: cloudOrigin, fetchOptions: { headers: { "user-agent": clientName } }, plugins: [expoClient({ scheme: appScheme, storagePrefix: cloudOrigin === distribution ? appScheme : `${appScheme}.dev`, storage: SecureStore })] })
  identity = randomUUID
  readFile = async (uri: string, maximum: number): Promise<ArrayBuffer> => {
    const file = new File(uri)
    if (!file.exists || file.size > maximum) throw new Error("This file could not be opened. Choose a file under 8 MB.")
    const bytes = await file.arrayBuffer()
    if (bytes.byteLength > maximum) throw new Error("This file is too large. Choose a file under 8 MB.")
    return bytes
  }
  releaseFile = (_uri: string): void => {} // The system picker owns native cache lifetime.

  download = (uri: string): Promise<TransferResult> => this.#attachment(uri, false)
  share = (uri: string): Promise<TransferResult> => this.#attachment(uri, true)
  shareLink = async (url: string): Promise<TransferResult> => (await Share.share({ message: url })).action === Share.dismissedAction ? "cancelled" : "opened"

  async #attachment(uri: string, share: boolean): Promise<TransferResult> {
    const url = new URL(uri)
    if (url.origin !== cloudOrigin) throw new Error("The attachment must belong to this cloud workspace")
    const name = (url.searchParams.get("filename") ?? "attachment").replace(/[\x00-\x1f\x7f/\\]/g, "_").slice(0, 200)
    const response = await this.request(uri, { signal: AbortSignal.timeout(60_000) })
    return saveResponse(name, response, response.headers.get("content-type") ?? "application/octet-stream", 64 * 1024 * 1024, share)
  }

  /** The sign-in as this app shows it on every road of its own: a signed Bearer, never a cookie. React Native puts the
   * platform's cookie jar on a WebSocket before any header of ours, and the jar is shared with the web views: a
   * sign-in ended and made again left the ended session's cookie there, the first of two, and the edge read that
   * one. Every socket was refused 401 while every fetch worked, and the app said "reconnecting…" for good (Pixel 9,
   * 2026-09-21; the edge's log counted the two). A Bearer is read alone: the edge never falls back from it. */
  async headers(url: string): Promise<Record<string, string>> {
    const target = new URL(url.replace(/^ws/, "http"))
    if (target.origin !== cloudOrigin) return {}
    const bearer = sessionBearer(await this.auth.getCookie())
    return { Origin: cloudOrigin, ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) }
  }

  request: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url)
    if (url.origin === cloudOrigin && url.pathname.startsWith("/api/auth/")) {
      const result = await this.auth.$fetch(url.pathname.slice("/api/auth".length) + url.search, {
        method: (init?.method ?? "GET") as "GET" | "POST",
        ...(typeof init?.body === "string" ? { body: parseJson(init.body) } : {}),
        ...(init?.signal ? { signal: init.signal } : {}),
      })
      return new Response(JSON.stringify(result.error ?? result.data), { status: result.error?.status ?? 200, headers: { "content-type": "application/json" } })
    }
    const headers = new Headers(init?.headers)
    for (const [name, value] of Object.entries(await this.headers(url.href))) headers.set(name, value)
    return nativeFetch(url.href, { ...init, headers, credentials: "omit", redirect: "error" })
  }

  async socket(url: string): Promise<WebSocket> {
    const Socket = WebSocket as unknown as new (url: string, protocols: string[] | null, options: { headers: Record<string, string> }) => WebSocket
    return new Socket(url, null, { headers: await this.headers(url) })
  }

  async socialSignIn(provider: string): Promise<void> {
    const result = await this.auth.signIn.social({ provider, callbackURL: `${appScheme}://account` })
    if (result.error) throw new Error(result.error.message || "Sign-in could not be completed.")
    const session = await this.auth.getSession({ query: { disableCookieCache: true } })
    if (!session.data) throw new Error("Sign-in was cancelled or did not complete. Please try again.")
  }
}

export const clientEnvironment = new NativeClientEnvironment()
