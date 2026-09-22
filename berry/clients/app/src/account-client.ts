import { parseJson } from "../../../utils/parse-json.cjs"
import { base64Of } from "./pcm.ts"

/** One paid operation's own key: a retry with the same key replays the receipt instead of paying twice. */
const operationKey = (): string => globalThis.crypto?.randomUUID?.() ?? Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join("")

export type AccountUser = Readonly<{ id: string; name: string; email: string; emailVerified: boolean }>
export type AccountMethods = Readonly<{ providers: readonly string[]; emailDelivery: boolean; workspace?: string; data?: boolean }>
/** One place the account is signed in: a browser, a phone or a Desktop, which also names the computer it paired. */
export type AccountSession = Readonly<{ id: string; client: string; installation: string | null; createdAt: string; activeAt: string; address: string | null; current: boolean }>
export type Balance = Readonly<{ available: string; charged: string; held: string; deficit: string; unlimited?: boolean }>
export type Plan = Readonly<{ id: string; name: string; price: number; allowance: string }>
export type StoreName = "apple" | "google"
export type StoreProduct = Readonly<{ plan: string; product: string; basePlan?: string }>
/** The account's voice profile as Cloud states it: a revision every change must name, never a vector. */
export type VoiceProfileStatus = Readonly<{ revision: string; enrolled: boolean; model: string | null }>
export type AccountPlan = Readonly<{
  plans: readonly Plan[]; current: string | null; nextPlan?: string; expires?: string; renewsAt?: string; cancelsAt?: string
  checkout: boolean; portal?: boolean; sandbox?: boolean; development?: boolean; canChange?: boolean
  subscriptionStatus?: string; changePending?: boolean; limits: { concurrentInference: number } | null
  stores?: Readonly<{ available: readonly Readonly<{ store: StoreName; sandbox: boolean; products: readonly StoreProduct[] }>[]; managedBy: StoreName | null; state: string | null; expires: string | null; renews: boolean; conflict: boolean }>
}>

type Fault = { code?: string; error?: { code?: string }; fault?: { code?: string } }
export const planNotice = (code: string | null | undefined): string | undefined => ({
  plan_required: "Your trial or subscription has ended. Choose a plan to continue.",
  plan_period_ending: "Your trial or subscription period is ending. Refresh billing or choose a plan to continue.",
  budget_exhausted: "There is not enough usage remaining for this request. Check your allowance or manage your plan.",
  budget_reconciliation_required: "Your usage needs a billing review. Contact support to get help.",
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
  readonly socialSignIn: ((provider: string) => Promise<void>) | undefined
  constructor(origin: string, transport: typeof fetch = (...args) => fetch(...args), socialSignIn?: (provider: string) => Promise<void>) {
    const url = new URL(origin)
    if (!["https:", "http:"].includes(url.protocol) || url.origin !== origin || url.username || url.password) throw new Error("Invalid account origin")
    this.origin = origin; this.#fetch = transport
    this.socialSignIn = socialSignIn
  }
  async request<T = unknown>(path: string, body?: unknown, method = body === undefined ? "GET" : "POST", headers: Readonly<Record<string, string>> = {}): Promise<T> {
    if (!path.startsWith("/api/") || path.includes("\\")) throw new Error("Invalid account route")
    let response: Response
    try {
      response = await this.#fetch(this.origin + path, { method, credentials: "same-origin", signal: AbortSignal.timeout(60_000),
        ...(body === undefined ? (Object.keys(headers).length ? { headers } : {}) : { headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }) })
    } catch (cause) {
      throw new AccountError(cause instanceof Error && ["TimeoutError", "AbortError"].includes(cause.name)
        ? "The request timed out. Please try again." : "Could not reach Berry. Check your connection and try again.", 0)
    }
    const value = response.status === 204 ? null : await response.text().then(text => parseJson(text)).catch(() => null)
    if (!response.ok) {
      const code = (value as Fault | null)?.code || (value as Fault | null)?.error?.code || (value as Fault | null)?.fault?.code
      const messages: Record<string, string> = {
        store_unavailable: "Purchases are not available right now. Please try again later.",
        store_provider_unavailable: "We could not confirm your purchase yet. Use Restore purchases to try again; do not buy it again.",
        store_receipt_unavailable: "We could not confirm this purchase. Check that you’re using the store account that bought it, then restore again.",
        purchase_owned_by_another_account: "This purchase belongs to another Berry account. Sign in to the Berry account you used to buy it.",
        subscription_exists_manage_billing: "You already have a subscription or a purchase in progress. Manage it where you bought it before starting another.",
        purchase_in_progress: "A purchase is already in progress on another device. Finish it there before trying again.",
        purchase_pending: "Your store payment is still pending. Access will update after the store confirms it.",
        overlapping_purchase_requires_review: "This purchase overlaps another paid period. Billing support needs to review it; please do not buy again.",
        store_replacement_requires_review: "This subscription change needs billing review. Please do not buy again.",
        store_refund_requires_review: "The store is updating a refund. Please try restoring again later.",
        machine_unavailable: "Your cloud workspace could not start. Please try again shortly. You are still signed in.",
        subscription_change_unavailable: "This subscription cannot change right now. Check its payment and cancellation status in Manage subscription.",
        subscription_change_requires_review: "A previous plan change needs billing review. Your paid allowance has not been reset.",
        billing_busy_try_again: "Billing is updating. Please try again shortly.",
        account_closed: "Account deletion has been requested. Access to this account is disabled.",
        confirm_account_email: "Enter your account email to confirm deletion.",
        fresh_sign_in_required: "Sign out and sign in again before deleting your account.",
        export_unavailable: "This download has expired or is not ready. Prepare another export.",
        account_data_unavailable: "Your data could not be prepared right now. Please try again shortly.",
        voice_route_absent: "Voice recognition is not available on this Berry yet.",
        service_not_offered: "Voice recognition is not available on this Berry yet.",
        voice_enrollment_needs_five_seconds: "Berry heard too little speech. Talk for about ten seconds and try again.",
        voice_enrollment_inconsistent_speakers: "Berry heard more than one voice. Record alone, in a quiet place, and try again.",
        voice_profile_changed: "Your voice profile changed elsewhere. Look again and try once more.",
        voice_model_changed: "Berry's voice recognition was updated. Record your voice again.",
        voice_enrollment_cancelled: "The recording was cancelled before it was saved.",
        invalid_voice_request: "The recording could not be used. Please record again.",
        budget_exhausted: "Your account has insufficient AI allowance. Check Plan & usage.",
        handle_taken: "That name is already taken. Choose another.",
        reserved_handle: "That name is reserved for Berry. Choose another.",
        invalid_handle: "Use 3 to 32 lowercase letters, digits and hyphens, starting and ending with a letter or digit.",
        mail_not_offered: "Email addresses are not available on this Berry yet.",
      }
      throw new AccountError(path.startsWith("/api/auth/") ? authError(response.status, value)
        : planNotice(code) || messages[code || ""] || authError(response.status), response.status, code)
    }
    return value as T
  }
  session(): Promise<{ user: AccountUser } | null> { return this.request("/api/auth/get-session") }
  /** A disconnected machine does not mean a disconnected account. Recover from the authority's refusal. */
  async recoveryRoute(code?: string): Promise<string | undefined> {
    if (!await this.session()) return "/account"
    if (planNotice(code)) return `/profile?notice=${encodeURIComponent(code!)}#plan`
    return undefined
  }
  downloadAddress(path: string): string {
    if (!/^\/api\/account\/data\/exports\/[a-f0-9-]{36}\/(archive|account)$/.test(path)) throw new Error("Invalid data download")
    return this.origin + path
  }
  async download(path: string): Promise<Response> {
    const response = await this.#fetch(this.downloadAddress(path), { credentials: "same-origin", signal: AbortSignal.timeout(300_000) })
    if (!response.ok) throw new AccountError("The download is not available. Refresh your exports and try again.", response.status)
    return response
  }
  methods(): Promise<AccountMethods> { return this.request("/api/account/providers") }
  /** The voice profile: read, replaced by a sample under the revision read, or removed under it. */
  voiceProfile(): Promise<VoiceProfileStatus> { return this.request("/api/account/voice") }
  enrollVoice(pcm16: Uint8Array, revision: string): Promise<VoiceProfileStatus> {
    return this.request("/api/account/voice/enroll", { pcm16: base64Of(pcm16), revision }, "POST", { "idempotency-key": operationKey() })
  }
  removeVoice(revision: string): Promise<VoiceProfileStatus> { return this.request("/api/account/voice", { revision }, "DELETE") }
  /** This sign-in's device at the Cloud's push door. The Cloud binds the device to the sign-in, so forgetting names no
   * token and signing out needs no call. False: this Cloud offers no push, and asking again would change nothing. */
  async registerPush(token: string, platform: string): Promise<boolean> {
    try { await this.request("/api/account/push", { token, platform }); return true }
    catch (error) { if (error instanceof AccountError && error.status === 404) return false; throw error }
  }
  async unregisterPush(): Promise<void> {
    try { await this.request("/api/account/push", undefined, "DELETE") }
    catch (error) { if (!(error instanceof AccountError) || error.status !== 404) throw error }
  }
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
