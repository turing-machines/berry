import type {Storage} from '../../shared/storage.ts'
import {ObservableState} from '../../shared/state.ts'
import {accountAuthorization, accountAuthorizationReturn} from '../../shared/account-authorization.ts'
import type {Json} from '../../../machine/memory/value.ts'
import {readAccount, type Account} from '../../../server/account.ts'
import {immutable, record} from '../../../server/protocol.ts'
import {readHostedConnection, readHostedMachine, readHosting, readMachine, readMachinePage} from '@berry/cloud-client/machines'
import {path} from '@berry/cloud-client/api'


function origin(value: unknown): string {
  if (typeof value !== 'string' || value.length > 256) throw new Error('Enter a Cloud server origin')
  const url = new URL(value)
  if (url.origin !== value || url.username || url.password || url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)))
    throw new Error('Use an HTTPS origin or a loopback development origin, without a path or credentials')
  return value
}
const uuid = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value)
class Failure extends Error {
  readonly status: number
  constructor(status: number) {super(status === 401 || status === 403 ? 'Sign-in was refused or the session changed. Check your account and try again.'
    : status === 429 ? 'Too many requests. Wait before trying again.' : 'The action was not confirmed. Refresh before resuming a saved request.'); this.status = status}
}
export type BrowserAccountSnapshot = Readonly<{value: Account; connected: boolean; working: boolean; authenticated: boolean; signingOut: boolean; error: string;
  loadingDetails: boolean; detailsError: string}>

function emptyAccount(current: string, initial: string, version: number, phase: string): Account {
  return {contract: 'berry-cloud-account-v1', origin: current, phase, message: phase === 'signed-out' ? 'Sign in to Berry.' : 'Checking your account…', busy: false, access: null,
    server: {version, origin: current, reopenRequired: false, choices: [{label: 'Berry Cloud', origin: initial}]}}
}

/** One browser's account observation and pending UI intents. Better Auth owns
 * the host-only HttpOnly cookie; no human credential enters client storage.
 * This projection grants no machine access and never creates a local machine. */
export class BrowserAccount extends ObservableState<BrowserAccountSnapshot> {
  readonly #request: typeof fetch
  readonly #storage: Storage
  readonly #initial: string
  readonly #returnOrigin: string
  readonly #returnURL: string
  readonly #social: ((origin: string, provider: 'google' | 'apple', signal: AbortSignal) => Promise<void>) | undefined
  readonly #stop = new AbortController()
  #origin: string
  #session: {id: string; subject: string; until: number} | undefined
  #version = 0
  #initialized = false
  #details: AbortController | undefined
  #opening: AbortController | undefined
  #expiry: ReturnType<typeof setTimeout> | undefined
  constructor(defaultOrigin: string, returnOrigin: string, storage: Storage, request: typeof fetch = fetch,
    authorization: {url?: string | undefined; social?: (origin: string, provider: 'google' | 'apple', signal: AbortSignal) => Promise<void>} = {}) {
    const initial = origin(defaultOrigin)
    super({value: emptyAccount(initial, initial, 0, 'saved'), connected: false, authenticated: false, working: false, signingOut: false, error: '', loadingDetails: false, detailsError: ''})
    this.#origin = this.#initial = initial; this.#returnOrigin = origin(returnOrigin)
    this.#returnURL = authorization.url ? accountAuthorization(authorization.url, this.#returnOrigin).url : this.#returnOrigin + '/'
    this.#social = authorization.social
    this.#storage = storage; this.#request = request
  }
  canSelectServer = (): boolean => !this.#session && !this.state.authenticated && !this.state.signingOut
  close(): void {this.#stop.abort(); this.#retireReads(); clearTimeout(this.#expiry); this.clearSubscribers(); this.#session = undefined}
  #retireReads(): void {this.#details?.abort(); this.#opening?.abort()}
  #expire(): void {
    this.#retireReads(); clearTimeout(this.#expiry); this.#session = undefined
    this.#publish({authenticated: false, signingOut: false, loadingDetails: false, detailsError: '', value: this.#empty('expired')})
  }
  #observeExpiry(): void {
    clearTimeout(this.#expiry)
    if (!this.#session) return
    this.#expiry = setTimeout(() => {
      if (this.#session && this.#session.until <= Date.now()) this.#expire()
      else this.#observeExpiry()
    }, Math.min(2147483647, Math.max(1, this.#session.until - Date.now())))
  }
  #empty(phase: string): Account {return emptyAccount(this.#origin, this.#initial, this.#version, phase)}
  #publish(update: Partial<BrowserAccountSnapshot>): void {
    this.#stop.signal.throwIfAborted()
    this.publish(update)
  }
  async #http(path: string, method = 'GET', input?: Json, session: {id: string} | null | undefined = this.#session, target = this.#origin, lifetime?: AbortSignal): Promise<unknown> {
    const signal = AbortSignal.any([this.#stop.signal, AbortSignal.timeout(15000), ...(lifetime ? [lifetime] : [])])
    signal.throwIfAborted()
    const response = await this.#request(target + path, {method, credentials: 'include', cache: 'no-store', redirect: 'error', signal,
      headers: {...(session ? {'x-berry-session-id': session.id} : {}), ...(input === undefined ? {} : {'content-type': 'application/json'})},
      ...(input === undefined ? {} : {body: JSON.stringify(input)})})
    if (!response.ok || signal.aborted) {await response.body?.cancel(); signal.throwIfAborted(); throw new Failure(response.status)}
    if (!response.body) throw new Error('Account response is missing')
    const reader = response.body.getReader(), decoder = new TextDecoder('utf-8', {fatal: true})
    let size = 0, text = ''
    try {
      while (true) {
        signal.throwIfAborted()
        const next = await reader.read(); if (next.done) break
        size += next.value.byteLength
        if (size > 524288) throw new Error('Account response exceeds its allowance')
        text += decoder.decode(next.value, {stream: true})
      }
      text += decoder.decode(); signal.throwIfAborted(); return JSON.parse(text) as unknown
    } finally {await reader.cancel().catch(() => {}); reader.releaseLock()}
  }
  #readSession(value: unknown) {
    if (value === null) return undefined
    const data = record(value, 'browser session'), user = record(data.user, 'browser user'), session = record(data.session, 'browser session')
    const until = typeof session.expiresAt === 'string' ? Date.parse(session.expiresAt) : NaN
    if (typeof session.id !== 'string' || !session.id || typeof user.id !== 'string' || !user.id || user.emailVerified !== true || !Number.isFinite(until) || until <= Date.now()
      || typeof user.email !== 'string' || typeof user.name !== 'string') throw new Failure(401)
    return {id: session.id, subject: user.id, until, profile: {email: user.email, name: user.name}}
  }
  #logoutKey(): string {return `cloud-browser/${this.#origin}/signout`}
  #key(kind: string, accountId = this.state.value.accountId): string {
    if (!uuid(accountId)) throw new Error('Refresh the original account first')
    return `cloud-browser/${this.#origin}/${accountId}/${kind}`
  }
  async #refresh(details = true): Promise<void> {
    const session = this.#readSession(await this.#http(path('auth.session') + '?disableRefresh=true&disableCookieCache=true', 'GET', undefined, undefined))
    if (!session) {this.#retireReads(); clearTimeout(this.#expiry); this.#session = undefined; await this.#storage.write(this.#logoutKey(), 'null'); this.#publish({value: this.#empty('signed-out'), authenticated: false, connected: true, signingOut: false, loadingDetails: false, detailsError: ''}); return}
    const signout = await this.#storage.read(this.#logoutKey())
    this.#stop.signal.throwIfAborted()
    if (signout && signout !== 'null') {
      this.#retireReads()
      this.#session = signout === session.id ? session : undefined
      this.#publish({value: {...this.#empty(this.#session ? 'disconnecting' : 'expired'), message: 'The earlier sign-out was not confirmed. Finish it before continuing.'}, connected: true, authenticated: false, signingOut: !!this.#session})
      return
    }
    if (this.#session?.id !== session.id || this.#session.subject !== session.subject) {
      this.#retireReads()
      this.#publish({authenticated: false, loadingDetails: false, detailsError: '', value: this.#empty('saved')})
    }
    this.#session = session
    this.#observeExpiry()
    let raw: unknown
    try {raw = await this.#http(path('account.get'))}
    catch (error) {if (!(error instanceof Failure) || error.status !== 404) throw error; await this.#http(path('account.create'), 'POST', {}); raw = await this.#http(path('account.get'))}
    const data = record(raw, 'account'), account = record(data.account, 'account identity')
    if (!uuid(account.id)) throw new Error('Invalid account identity')
    const current = this.#readSession(await this.#http(path('auth.session') + '?disableRefresh=true&disableCookieCache=true'))
    if (!current || current.id !== session.id || current.subject !== session.subject) throw new Failure(401)
    const pending = JSON.parse(await this.#storage.read(this.#key('purchase', account.id)) ?? 'null') as unknown
    const pendingSubscription = JSON.parse(await this.#storage.read(this.#key('subscription', account.id)) ?? 'null') as unknown
    const hosting = JSON.parse(await this.#storage.read(this.#key('hosting', account.id)) ?? 'null') as unknown
    const previous = this.state.value
    const sameAccount = previous.origin === this.#origin && previous.accountId === account.id
    const observedMachines = sameAccount ? previous.hosting?.data ?? null : null
    const value = readAccount({...this.#empty('connected'), message: 'Your account is connected.', accountId: account.id, email: current.profile.email,
      profile: current.profile, verifiedAt: new Date().toISOString(), credits: data.credits, periods: data.periods,
      catalog: sameAccount ? previous.catalog : null, billing: sameAccount ? previous.billing : null,
      pendingPurchase: pending, pendingSubscription, hosting: {data: observedMachines, fresh: false, message: '', pending: hosting}})
    this.#publish({value, connected: true, authenticated: true, signingOut: false})
    // Commercial projections do not authorize the human session or a machine.
    // Initial entry publishes identity first; explicit refresh may await details.
    const loading = this.#loadDetails()
    if (details) await loading
  }
  async #loadDetails(): Promise<void> {
    this.#details?.abort()
    const controller = this.#details = new AbortController(), session = this.#session!, selected = this.#origin, accountId = this.state.value.accountId
    const current = () => !this.#stop.signal.aborted && !controller.signal.aborted && this.#details === controller
      && this.#session?.id === session.id && this.#session.subject === session.subject && this.state.authenticated
      && this.#origin === selected && this.state.value.accountId === accountId
    this.#publish({loadingDetails: true, detailsError: ''})
    await Promise.all(([['catalog', 'account.offers'], ['billing', 'account.billing']] as const).map(async ([field, method]) => {
      try {
        const result = await this.#http(path(method), 'GET', undefined, session, selected, controller.signal)
        if (current()) this.#publish({value: readAccount({...this.state.value, [field]: result})})
      } catch (error) {
        if (!current()) return
        if (error instanceof Failure && [401, 403].includes(error.status)) this.#expire()
        else this.#publish({detailsError: 'Some plan or billing details could not be refreshed. Your account is still open.'})
      }
    }))
    if (current()) this.#publish({loadingDetails: false})
  }
  async #machines(input: Record<string, Json>): Promise<void> {
    const accountId = this.state.value.accountId
    if (!uuid(accountId) || input.after !== undefined && !uuid(input.after) || input.id !== undefined && !uuid(input.id)) throw new Error('Select an owned machine')
    const after = typeof input.after === 'string' ? input.after : null
    const profile = readHosting(await this.#http(path('account.hosting')))
    const machines = readMachinePage(await this.#http(path('account.machines') + (after ? '?after=' + after : '')), accountId, after)
    const selected = typeof input.id === 'string' ? readHostedMachine(await this.#http(path('account.machineHosting', {machine: input.id})), accountId, input.id) : null
    this.#publish({value: readAccount({...this.state.value, hosting: {...this.state.value.hosting, data: {profile, machines, next: machines.length === 50 ? machines.at(-1)!.id : null, selected}, fresh: true, message: ''}})})
  }
  async #action(input: Record<string, Json>): Promise<unknown> {
    const action = input.action
    if (action === 'social') {
      if (this.#session || !['google', 'apple'].includes(String(input.provider))) throw new Error('Select an available sign-in provider')
      if (this.#social) {await this.#social(this.#origin, input.provider as 'google' | 'apple', this.#stop.signal); await this.#storage.write(this.#logoutKey(), 'null'); await this.#refresh(false); return}
      const result = record(await this.#http(path('auth.signInSocial'), 'POST', {provider: input.provider!,
        callbackURL: this.#returnURL, errorCallbackURL: this.#returnURL, disableRedirect: true}, null), 'social sign-in')
      if (typeof result.url !== 'string' || new URL(result.url).origin !== (input.provider === 'google' ? 'https://accounts.google.com' : 'https://appleid.apple.com'))
        throw new Error('The provider sign-in address is invalid')
      return {url: result.url}
    }
    if (action === 'authorize-native') {
      if (!this.#session) throw new Error('Sign in before connecting Berry')
      const opening = accountAuthorization(this.#returnURL, this.#returnOrigin)
      const query = new URLSearchParams({client_id: 'berry-desktop', state: opening.state, code_challenge: opening.challenge})
      const result = record(await this.#http(path('auth.transferUser') + '?' + query, 'POST', {}), 'native sign-in')
      if (typeof result.electron_authorization_code !== 'string') throw new Error('Sign-in could not be confirmed')
      return {url: accountAuthorizationReturn(opening, result.electron_authorization_code)}
    }
    if (['session', 'refresh', 'resume'].includes(String(action))) {await this.#refresh(action === 'refresh'); return}
    if (action === 'select-server') {
      if (!this.canSelectServer() || input.version !== this.#version) throw new Error('Sign out before changing servers')
      const selected = origin(input.origin)
      await this.#storage.write('cloud-browser/server', selected)
      this.#origin = selected; this.#version++; this.#session = undefined
      this.#publish({value: this.#empty('saved'), authenticated: false, connected: false})
      await this.#refresh(false); return
    }
    if (['signin', 'signup', 'verify', 'reset'].includes(String(action))) {
      if (this.#session) throw new Error('Sign out before signing in to another account')
      if (typeof input.email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email)) throw new Error('Enter a valid email address')
      const methods = {signin: 'auth.signIn', signup: 'auth.signUp', verify: 'auth.sendVerification', reset: 'auth.requestPasswordReset'} as const
      const fields: Record<string, Json> = {email: input.email}
      if (action === 'signin' || action === 'signup') {
        if (typeof input.password !== 'string' || input.password.length < 12 || input.password.length > 128) throw new Error('Use a password with 12–128 characters')
        fields.password = input.password
      }
      if (action === 'signup') {if (typeof input.name !== 'string' || !input.name.trim()) throw new Error('Enter your name'); fields.name = input.name.trim()}
      if (action === 'signup' || action === 'verify') fields.callbackURL = this.#returnOrigin
      if (action === 'reset') fields.redirectTo = this.#origin + '/reset-password'
      await this.#http(path(methods[action as keyof typeof methods]), 'POST', fields, undefined)
      if (action === 'signin') {await this.#storage.write(this.#logoutKey(), 'null'); await this.#refresh(false)}
      else this.#publish({value: {...this.#empty('signed-out'), feedback: 'success', message: 'Check your email, then return here to sign in.'}})
      return
    }
    if (action === 'reset-password') {
      if (typeof input.token !== 'string' || !/^[A-Za-z0-9_-]{1,512}$/.test(input.token) || typeof input.password !== 'string' || input.password.length < 12 || input.password.length > 128)
        throw new Error('Open a valid reset link and use a password with 12–128 characters')
      // Emailed links belong to this application's configured Cloud, regardless
      // of a developer's saved alternate server. Never forward reset authority.
      await this.#http(path('auth.resetPassword'), 'POST', {token: input.token, newPassword: input.password}, null, this.#initial)
      if (this.#origin === this.#initial) {this.#session = undefined; this.#publish({authenticated: false, signingOut: false, connected: true, value: this.#empty('signed-out')})}
      this.#publish({value: {...this.state.value, feedback: 'success', message: 'Your password was changed. Sign in with your new password.'}})
      return
    }
    if (!this.#session || this.#session.until <= Date.now()) throw new Failure(401)
    if (action === 'disconnect') {
      await this.#storage.write(this.#logoutKey(), this.#session.id)
      clearTimeout(this.#expiry)
      this.#publish({authenticated: false, signingOut: true, loadingDetails: false, detailsError: '', value: {...this.#empty('disconnecting'), message: 'Signing out…'}})
      await this.#http(path('auth.signOut'), 'POST', {})
      this.#session = undefined
      await this.#refresh(); return
    }
    if (!this.state.value.accountId) throw new Failure(401)
    if (action === 'account-export') {
      if (typeof input.section !== 'string' || typeof input.after !== 'string') throw new Error('Select an account export page')
      return this.#http(path('account.export') + '?section=' + encodeURIComponent(input.section) + '&after=' + encodeURIComponent(input.after))
    }
    if (action === 'close-account') {
      if (!uuid(input.id) || typeof input.password !== 'string') throw new Error('Confirm account closure with your password')
      return this.#http(path('account.close'), 'POST', {id: input.id, password: input.password})
    }
    if (action === 'withdraw-closure') {
      if (!uuid(input.id)) throw new Error('Select the original account closure')
      return this.#http(path('account.withdrawClosure'), 'DELETE', {id: input.id})
    }
    if (action === 'profile') {
      if (typeof input.name !== 'string' || !input.name.trim() || input.name.length > 128) throw new Error('Enter a name of at most 128 characters')
      await this.#http(path('auth.updateUser'), 'POST', {name: input.name.trim()}); await this.#refresh(); return
    }
    if (action === 'catalog') {
      if (typeof input.after !== 'string' || !input.after || input.after.length > 256) throw new Error('Select the current catalog page')
      const catalog = await this.#http(path('account.offers') + '?after=' + encodeURIComponent(input.after))
      this.#publish({value: readAccount({...this.state.value, catalog})}); return
    }
    if (action === 'billing-refresh') {
      await this.#http(path('account.refreshBilling'), 'POST', {}); await this.#refresh(); return
    }
    if (action === 'billing-portal') {
      if (!uuid(input.id)) throw new Error('Select a billing management request')
      const result = record(await this.#http(path('account.portal'), 'POST', {id: input.id}), 'billing management')
      if (typeof result.url !== 'string' || new URL(result.url).origin !== 'https://billing.stripe.com') throw new Error('Invalid payment management destination')
      return {url: result.url}
    }
    if (action === 'subscription') {
      if (!uuid(input.id) || typeof input.subscriptionId !== 'string' || typeof input.expected !== 'string' ||
        !['plan', 'cancel', 'keep'].includes(String(input.change)) || (input.change === 'plan' ? typeof input.priceId !== 'string' : input.priceId !== undefined)) throw new Error('Select an observed subscription action')
      const proposal = {id: input.id, subscriptionId: input.subscriptionId, expected: input.expected, change: input.change,
        ...(input.priceId ? {priceId: input.priceId} : {})}, key = this.#key('subscription'), saved = await this.#storage.read(key)
      if (saved && saved !== 'null' && saved !== JSON.stringify(proposal)) throw new Error('Resume the original saved subscription request first')
      if (!saved || saved === 'null') await this.#storage.write(key, JSON.stringify(proposal))
      this.#publish({value: readAccount({...this.state.value, pendingSubscription: proposal})})
      const {change, ...terms} = proposal
      try {await this.#http(path('account.changeSubscription'), 'POST', {...terms, action: change!})}
      catch (error) {
        if (error instanceof Failure && error.status === 409) {
          await this.#storage.write(key, 'null'); this.#publish({value: {...this.state.value, pendingSubscription: null}})
        }
        throw error
      }
      await this.#storage.write(key, 'null'); await this.#refresh(); return
    }
    if (action === 'checkout') {
      if (!uuid(input.id) || typeof input.priceId !== 'string' || !/^price_[A-Za-z0-9_]+$/.test(input.priceId)) throw new Error('Select an offered price')
      const proposal = {id: input.id, priceId: input.priceId}, key = this.#key('purchase'), saved = await this.#storage.read(key)
      if (saved && saved !== 'null' && saved !== JSON.stringify(proposal)) throw new Error('Resume the original saved purchase first')
      if (!saved || saved === 'null') await this.#storage.write(key, JSON.stringify(proposal))
      this.#publish({value: {...this.state.value, pendingPurchase: proposal}})
      await this.#http(path('account.createCheckout'), 'POST', {...proposal, presentation: 'embedded_page'})
      await this.#storage.write(key, 'null'); await this.#refresh(); return
    }
    if (action === 'payment' || action === 'cancel-checkout') {
      if (!uuid(input.id)) throw new Error('Select your purchase')
      if (action === 'payment') {
        const value = record(await this.#http(path('account.checkoutPayment', {checkout: input.id})), 'payment')
        if (typeof value.clientSecret !== 'string' || typeof value.publishableKey !== 'string') throw new Error('Invalid payment presentation')
        return {origin: this.#origin, publishableKey: value.publishableKey, clientSecret: value.clientSecret}
      }
      await this.#http(path('account.cancelCheckout', {checkout: input.id}), 'POST', {}); await this.#refresh(); return
    }
    if (action === 'machines-refresh') {await this.#machines(input); return}
    if (['machines-create', 'machines-desire', 'machines-resume', 'machines-dismiss'].includes(String(action))) {
      const key = this.#key('hosting'), raw = await this.#storage.read(key)
      let saved = raw && raw !== 'null' ? record(JSON.parse(raw), 'saved hosting request') : undefined
      if (action === 'machines-dismiss') {
        if (!saved || saved.requestId !== input.requestId) throw new Error('Inspect the original request first')
        await this.#storage.write(key, 'null'); await this.#refresh(); return
      }
      if (action !== 'machines-resume') {
        if (saved) throw new Error('Resume or inspect the original request first')
        saved = {accountId: this.state.value.accountId, requestId: crypto.randomUUID(), input}
        await this.#storage.write(key, JSON.stringify(saved))
      }
      if (!saved || saved.accountId !== this.state.value.accountId) throw new Error('No request for this account')
      const request = record(saved.input, 'hosting request'), create = request.action === 'machines-create'
      if (!uuid(request.id) || (create ? typeof request.profileRevision !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(request.profileRevision)
        : request.action !== 'machines-desire' || !['running', 'stopped'].includes(String(request.desired)) || typeof request.expectedRevision !== 'string' || !/^[1-9][0-9]{0,18}$/.test(request.expectedRevision))) throw new Error('Invalid saved machine request')
      this.#publish({value: readAccount({...this.state.value, hosting: {...this.state.value.hosting, pending: saved, fresh: false}})})
      const result = readMachine(await this.#http(create ? path('account.createMachine') : path('account.desireMachine', {machine: request.id}), create ? 'POST' : 'PUT',
        create ? {id: request.id, kind: 'hosted', profileRevision: String(request.profileRevision)} : {expectedRevision: String(request.expectedRevision), desired: String(request.desired)}), this.state.value.accountId!, request.id)
      if (result.kind !== 'hosted' || !create && (result.desired !== request.desired || BigInt(result.revision) !== BigInt(String(request.expectedRevision)) + 1n)) throw new Error('Machine acknowledgement did not match the retained request')
      await this.#storage.write(key, 'null'); await this.#refresh(); await this.#machines({id: request.id}); return
    }
    throw new Error('This action requires a connected machine')
  }
  /** Machine opening is independent of account actions. One bounded request
   * observes the original destination; logout retires it before another account
   * can start. The server remains the provisioning and access authority. */
  async #open(input: Record<string, Json>): Promise<Json | undefined> {
    if (!this.state.authenticated || !this.#session || this.#opening && !this.#opening.signal.aborted) return
    const controller = this.#opening = new AbortController(), session = this.#session, selected = this.#origin, accountId = this.state.value.accountId
    const http = (path: string, method = 'GET', body?: Json) => this.#http(path, method, body, session, selected, controller.signal)
    const action = input.action
    try {
      if (!uuid(accountId)) throw new Error('Refresh the original account first')
      if (action === 'application-select') {
        if (!uuid(input.id)) throw new Error('Select an owned hosted machine')
        const selected = readMachine(await http(path('account.application'), 'POST', {machineId: input.id}), accountId)
        if (selected.id !== input.id) throw new Error('Application destination changed')
        return selected
      }
      if (action === 'open' || action === 'open-status') {
        const id = action === 'open'
          ? readMachine(await http(path('account.application'), 'POST', {}), accountId).id : input.id
        if (!uuid(id)) throw new Error('Observe the original application destination')
        const detail = readHostedMachine(await http(path('account.machineHosting', {machine: id})), accountId, id)
        if (detail.desired !== 'running' || detail.refusal === 'restart_exhausted') return {status: 'unavailable'}
        if (detail.hosting.observed?.phase !== 'running') return {status: 'starting', machineId: id}
        return {status: 'ready', connection: readHostedConnection(await http(path('account.machineAccess', {machine: id}), 'POST', {}),
          {origin: selected, accountId, machineId: id})}
      }
      if (action === 'machine-access') {
        if (!uuid(input.id)) throw new Error('Select an owned hosted machine')
        return readHostedConnection(await http(path('account.machineAccess', {machine: input.id}), 'POST', {}),
          {origin: selected, accountId, machineId: input.id})
      }
    } catch (error) {
      if (!controller.signal.aborted && !this.#stop.signal.aborted && this.#session?.id === session.id
        && error instanceof Failure && [401, 403].includes(error.status)) this.#expire()
    } finally {if (this.#opening === controller) this.#opening = undefined}
    return undefined
  }
  act = async (input: Json): Promise<Json | undefined> => {
    if (this.#stop.signal.aborted) return
    input = immutable(input)
    const action = input && typeof input === 'object' && 'action' in input ? input.action : undefined
    // Public sign-in choices are an optional observation. Their delay or
    // failure cannot occupy account mutation, hide email entry or expire a
    // separately verified session. Never publish a result for another server.
    if (action === 'providers') {
      const selected = this.#origin
      try {
        const result = await this.#http(path('auth.providers'), 'GET', undefined, null, selected)
        return !this.#stop.signal.aborted && this.#origin === selected ? result as Json : undefined
      } catch {return undefined}
    }
    if (['application-select', 'open', 'open-status', 'machine-access'].includes(String(action))) return this.#open(record(input, 'machine opening') as Record<string, Json>)
    if (this.state.working) return
    if (action === 'disconnect') this.#retireReads()
    try {
      this.#publish({working: true, error: ''})
      if (!this.#initialized) {
        const selected = await this.#storage.read('cloud-browser/server')
        this.#stop.signal.throwIfAborted()
        if (selected !== null) this.#origin = origin(selected)
        this.#initialized = true
      }
      const result = await this.#action(record(input, 'account action') as Record<string, Json>)
      return (result ?? this.state.value) as Json
    } catch (error) {
      if (this.#stop.signal.aborted) return
      const refused = error instanceof Failure && [401, 403].includes(error.status)
      const refreshing = ['refresh', 'session', 'resume'].includes(String(action))
      if (refused) this.#expire()
      // A failed observation is not a revocation. Keep the already verified
      // account until its real session expires; actions still authorize remotely.
      this.#publish({connected: !refreshing, error: error instanceof Failure ? error.message : 'The action was not confirmed. Refresh before resuming a saved request.',
        ...(!this.state.authenticated && !refused ? {value: {...this.#empty(this.state.signingOut ? 'disconnecting' : 'unavailable'), message: 'Cloud could not be reached. Check your connection and retry.'}} : {})})
      return undefined
    } finally {if (!this.#stop.signal.aborted) this.#publish({working: false})}
  }
}
