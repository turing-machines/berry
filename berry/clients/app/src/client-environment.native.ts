import Constants from "expo-constants"
import * as SecureStore from "expo-secure-store"
import { createAuthClient } from "better-auth/react"
import { expoClient } from "@better-auth/expo/client"
import { fetch as nativeFetch } from "expo/fetch"
import { parseJson } from "../../../utils/parse-json.cjs"
import { randomUUID } from "expo-crypto"
import { File, Paths } from "expo-file-system"
import { shareAsync } from "expo-sharing"

const configuration = Constants.expoConfig?.extra
export const cloudOrigin = String(configuration?.cloudOrigin ?? "https://app.stage.strawberry.ai")
export const appScheme = String(configuration?.appScheme ?? "berry-stage")
const origin = new URL(cloudOrigin)
if (origin.protocol !== "https:" || origin.origin !== cloudOrigin) throw new Error("The mobile build requires an HTTPS cloud origin")

/** Better Auth owns session persistence; credentials only travel to the build's cloud origin. */
class NativeClientEnvironment {
  readonly auth = createAuthClient({ baseURL: cloudOrigin, plugins: [expoClient({ scheme: appScheme, storagePrefix: appScheme, storage: SecureStore })] })
  identity = randomUUID
  readFile = (uri: string): Promise<ArrayBuffer> => new File(uri).arrayBuffer()
  releaseFile = (_uri: string): void => {} // The system picker owns native cache lifetime.

  async download(uri: string): Promise<void> {
    const url = new URL(uri)
    if (url.origin !== cloudOrigin) throw new Error("The attachment must belong to this cloud workspace")
    const name = (url.searchParams.get("filename") ?? "attachment").replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 150)
    const file = new File(Paths.cache, `${randomUUID()}-${name}`)
    try {
      const response = await this.request(uri, { signal: AbortSignal.timeout(60_000) })
      if (!response.ok || !response.body) throw new Error("Could not download this attachment")
      file.create()
      const writer = file.open(), reader = response.body.getReader()
      let bytes = 0
      try {
        for (;;) {
          const chunk = await reader.read()
          if (chunk.done) break
          bytes += chunk.value.length
          if (bytes > 64 * 1024 * 1024) throw new Error("This attachment exceeds the 64 MiB mobile download limit")
          writer.writeBytes(chunk.value)
        }
      } finally { writer.close(); await reader.cancel() }
      await shareAsync(file.uri)
    } finally { if (file.exists) file.delete() }
  }

  async headers(url: string): Promise<Record<string, string>> {
    const target = new URL(url.replace(/^ws/, "http"))
    if (target.origin !== cloudOrigin) return {}
    const cookie = await this.auth.getCookie()
    return { Origin: cloudOrigin, ...(cookie ? { Cookie: cookie } : {}) }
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
