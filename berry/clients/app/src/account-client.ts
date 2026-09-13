import { parseJson } from "../../../utils/parse-json.cjs"

export type AccountUser = Readonly<{ id: string; name: string; email: string; emailVerified: boolean }>
export type AccountMethods = Readonly<{ providers: readonly string[]; emailDelivery: boolean; workspace?: string }>
export type Installation = Readonly<{ id: string; label: string; expiresAt: string; revokedAt: string | null }>
export type Balance = Readonly<{ available: string; charged: string; held: string; deficit: string }>
export type Plan = Readonly<{ id: string; name: string; price: number; allowance: string; hosting: { memoryMiBSeconds: string; memoryMiB: number; diskMiB: number } }>
export type AccountPlan = Readonly<{
  plans: readonly Plan[]; current: string | null; nextPlan?: string; expires?: string; renewsAt?: string; cancelsAt?: string
  checkout: boolean; portal?: boolean; sandbox?: boolean; development?: boolean; canChange?: boolean
  subscriptionStatus?: string; changePending?: boolean; limits: { concurrentInference: number } | null
  hosting: { usedMemoryMiBSeconds: string; allowanceMemoryMiBSeconds: string; disk: { enforced: boolean; usedBytes: string | null; capacityBytes: string | null; limitBytes: string } }
}>

type Fault = { code?: string; error?: { code?: string }; fault?: { code?: string } }
export const planNotice = (code: string | null | undefined): string | undefined => ({
  plan_required: "Your trial or subscription has ended. Choose a plan to continue.",
  hosting_allowance_exhausted: "Your cloud compute allowance is used up for this period. Choose a plan to reopen your workspace. Your files are safe; Desktop runs locally without using cloud compute.",
  hosting_period_ending: "Your cloud compute period is ending. Refresh billing or choose a plan to reopen your workspace.",
  hosting_resource_limit: "Your cloud machine exceeds your current plan’s resource limits. Choose a suitable plan to reopen it.",
  hosting_storage_limit: "Your cloud disk exceeds your current plan’s storage limit. Your files are safe; restore a suitable plan or contact support to migrate them.",
} as Readonly<Record<string, string>>)[code ?? ""]
export function authError(status: number, value?: unknown): string {
  const fault = value as Fault | null
  const messages: Record<string, string> = {
    INVALID_EMAIL_OR_PASSWORD: "The email or password is incorrect. Check them and try again.",
    USER_ALREADY_EXISTS: "An account already exists for this email. Sign in instead.",
    USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL: "An account already exists for this email. Sign in instead.",
    EMAIL_NOT_VERIFIED: "Verify your email before signing in. You can request another verification link.",
    INVALID_EMAIL: "Enter a valid email address.",
    PASSWORD_TOO_SHORT: "Use a password with at least 12 characters.",
    PASSWORD_TOO_LONG: "Use a password with no more than 128 characters.",
    INVALID_PASSWORD: "The current password is incorrect.",
    INVALID_TOKEN: "This link is invalid or has expired. Request a new link.",
    TOKEN_EXPIRED: "This link has expired. Request a new link.",
    SESSION_EXPIRED: "Your session has expired. Sign in again.",
    email_unavailable: "Email delivery is unavailable in this environment.",
    SOCIAL_ACCOUNT_NOT_LINKED: "Sign in using your existing method, then link this provider in your account.",
  }
  return messages[fault?.code || fault?.error?.code || ""] || (status === 429 ? "Too many attempts. Please wait a minute and try again."
    : status >= 500 ? "The account service is temporarily unavailable. Please try again shortly."
    : status === 401 ? "Your session has expired. Sign in again."
    : status === 403 ? "This sign-in request was rejected. Open sign-in again and retry."
    : "Check the entered information and try again.")
}

export class AccountError extends Error {
  readonly status: number
  readonly code: string | undefined
  constructor(message: string, status: number, code?: string) { super(message); this.status = status; this.code = code }
}

/** Human account HTTP boundary. It owns no session token, commercial policy or machine state. */
export class AccountClient {
  readonly origin: string
  readonly #fetch: typeof fetch
  constructor(origin: string, transport: typeof fetch = (...args) => fetch(...args)) {
    const url = new URL(origin)
    if (!["https:", "http:"].includes(url.protocol) || url.origin !== origin || url.username || url.password) throw new Error("Invalid account origin")
    this.origin = origin; this.#fetch = transport
  }
  async request<T = unknown>(path: string, body?: unknown, method = body === undefined ? "GET" : "POST"): Promise<T> {
    if (!path.startsWith("/api/") || path.includes("\\")) throw new Error("Invalid account route")
    let response: Response
    try {
      response = await this.#fetch(this.origin + path, { method, credentials: "same-origin", signal: AbortSignal.timeout(60_000),
        ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) })
    } catch (cause) {
      throw new AccountError(cause instanceof Error && ["TimeoutError", "AbortError"].includes(cause.name)
        ? "The request timed out. Please try again." : "Could not reach Berry. Check your connection and try again.", 0)
    }
    const value = response.status === 204 ? null : await response.text().then(text => parseJson(text)).catch(() => null)
    if (!response.ok) {
      const code = (value as Fault | null)?.code || (value as Fault | null)?.error?.code || (value as Fault | null)?.fault?.code
      const messages: Record<string, string> = {
        machine_unavailable: "Your cloud workspace could not start. Please try again shortly. You are still signed in.",
        subscription_change_unavailable: "This subscription cannot change right now. Check its payment and cancellation status in Manage subscription.",
        subscription_change_requires_review: "A previous plan change needs billing review. Your paid allowance has not been reset.",
        billing_busy_try_again: "Billing is updating. Please try again shortly.",
      }
      throw new AccountError(path.startsWith("/api/auth/") ? authError(response.status, value)
        : planNotice(code) || messages[code || ""] || authError(response.status), response.status, code)
    }
    return value as T
  }
  session(): Promise<{ user: AccountUser } | null> { return this.request("/api/auth/get-session") }
  methods(): Promise<AccountMethods> { return this.request("/api/account/providers") }
  async activate(): Promise<void> {
    try { await this.request("/api/account/trial", {}) }
    catch (error) { if (!(error instanceof AccountError) || error.code !== "trial_unavailable") throw error }
  }
}

/** An account credential may return only to the shell's exact one-use loopback door. */
export function desktopCallback(value: string | null): URL | undefined {
  if (!value) return undefined
  const url = new URL(value)
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || url.username || url.password ||
    !url.port || Number(url.port) < 1024 || !/^\/complete\/[A-Za-z0-9_-]{43}$/.test(url.pathname) || url.search || url.hash || url.href !== value) {
    throw new Error("Invalid Desktop sign-in callback. Start again from Berry.")
  }
  return url
}

export function billingDestination(value: string): string {
  const url = new URL(value)
  if (url.protocol !== "https:" || url.username || url.password || !["checkout.stripe.com", "billing.stripe.com"].includes(url.hostname)) throw new Error("Invalid billing destination")
  return url.href
}
