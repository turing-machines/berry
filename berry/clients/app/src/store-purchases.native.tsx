import { useEffect, useMemo, useRef, useState } from "react"
import { AppState, Platform, Text, View } from "react-native"
import { deepLinkToSubscriptions, getAvailablePurchases, isUserCancelledError, restorePurchases, useIAP, type ProductSubscription, type Purchase } from "expo-iap"
import { productEvent } from "./customer-panel"
import { Action, Message, Note, Panel, accountStyles as styles } from "./account-ui.tsx"
import { AccountError, type AccountClient, type AccountPlan, type StoreProduct } from "./account-client.ts"
import { StorePurchaseFlow, storeResult } from "./store-purchase-flow.ts"

export const usesNativePurchases = true
type Props = Readonly<{ client: AccountClient; plan: AccountPlan; account: string; refresh: () => Promise<void> }>
const store = Platform.OS === "ios" ? "apple" : "google"
const label = store === "apple" ? "App Store" : "Google Play"
export function StorePurchases(props: Props) {
  const configuration = props.plan.stores?.available.find(value => value.store === store)
  if (!configuration) return <Panel><Text style={styles.subheading}>Subscriptions</Text><Note>Purchases through {label} are not available yet.</Note></Panel>
  return <ConnectedPurchases key={props.account + props.client.origin} {...props} products={configuration.products} sandbox={configuration.sandbox} />
}
function ConnectedPurchases({ client, plan, account, refresh, products, sandbox }: Props & { products: readonly StoreProduct[]; sandbox: boolean }) {
  const [message, setMessage] = useState("")
  const [busy, setBusy] = useState(false)
  const [awaitingPurchase, setAwaitingPurchase] = useState(false)
  const [settling, setSettling] = useState(0)
  const alive = useRef(true), locked = useRef(false)
  const updates = useRef(refresh); updates.current = refresh
  const accept = useRef<(purchase: Purchase) => Promise<void>>(async () => {})
  const iap = useIAP({
    onPurchaseSuccess: purchase => { void accept.current(purchase).catch(showError) },
    onPurchaseError: error => { if (alive.current) { setAwaitingPurchase(!isUserCancelledError(error)); setMessage(isUserCancelledError(error) ? "Purchase cancelled. You can choose a plan whenever you’re ready." : "The store could not complete your purchase. Restore purchases before trying to buy again.") } },
    onError: () => showError(new Error("The store could not be reached. Check your connection and reconnect to the store.")),
  })
  function showError(error: unknown) { if (alive.current) setMessage(error instanceof Error && (error instanceof AccountError || !("code" in error)) ? error.message : "Your purchase could not be confirmed. Please restore purchases and try again.") }
  const finish = useRef(iap.finishTransaction); finish.current = iap.finishTransaction
  const flow = useMemo(() => new StorePurchaseFlow<Purchase>(async reference => {
    const signedIn = await client.session()
    if (signedIn?.user.id !== account) throw new Error("Sign in to the Berry account you used for this purchase.")
    await client.request(`/api/store/${store}/verify`, { reference })
  // Cloud already acknowledges Google purchases before returning success.
  }, store === "apple" ? purchase => finish.current({ purchase, isConsumable: false }) : undefined, () => alive.current), [client, account])
  accept.current = async purchase => {
    if (purchase.purchaseState !== "purchased") { if (alive.current) { setAwaitingPurchase(true); setMessage("Your payment is pending. Access will update after the store confirms it.") }; return }
    if (!products.some(value => value.product === purchase.productId)) throw new Error("This purchase is not a supported Berry subscription.")
    const reference = store === "apple" ? purchase.id : purchase.purchaseToken
    if (!reference) throw new Error("The store did not provide a purchase reference. Try Restore purchases.")
    if (alive.current) setSettling(value => value + 1)
    try {
      await flow.accept(reference, purchase)
      if (alive.current) { await updates.current(); setAwaitingPurchase(false); setMessage("Purchase checked. Your current plan is shown above.") }
    } finally { if (alive.current) setSettling(value => value - 1) }
  }
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])
  useEffect(() => {
    if (iap.connected) void storeResult(iap.fetchProducts({ skus: products.map(value => value.product), type: "subs" })).catch(() => showError(new Error("Store prices could not be loaded. Reconnect to the store and try again.")))
  }, [iap.connected, products.map(value => value.product).join(",")])
  const run = async (action: () => Promise<void>) => {
    if (locked.current) return
    locked.current = true; setBusy(true); setMessage("")
    try { await action() } catch (error) { showError(error) }
    finally { locked.current = false; if (alive.current) setBusy(false) }
  }
  const restore = async () => {
    const purchases = (await storeResult(getAvailablePurchases())).filter(purchase => products.some(value => value.product === purchase.productId))
    if (purchases.length > 20) throw new Error("There are too many purchases to restore at once. Billing support needs to review this account.")
    for (const purchase of purchases) await accept.current(purchase)
    await client.request("/api/store/sync", {}); await updates.current()
    const pending = purchases.some(purchase => purchase.purchaseState !== "purchased")
    if (alive.current) { setAwaitingPurchase(pending); setMessage(pending ? "Your payment is pending. Access will update after the store confirms it." : purchases.length ? "Your purchases have been checked." : "No purchases were found for this store account.") }
  }
  useEffect(() => {
    const subscription = AppState.addEventListener("change", state => { if (state === "active" && iap.connected) void run(restore) })
    return () => subscription.remove()
  }, [iap.connected, client])
  const offer = (product: ProductSubscription, configured: StoreProduct) => product.platform === "android"
    ? product.subscriptionOffers.find(value => value.basePlanIdAndroid === configured.basePlan && !value.id && value.offerTokenAndroid && !value.installmentPlanDetailsAndroid
      && value.pricingPhasesAndroid?.pricingPhaseList.length === 1 && value.pricingPhasesAndroid.pricingPhaseList[0]?.billingPeriod === "P1M"
      && value.pricingPhasesAndroid.pricingPhaseList[0]?.recurrenceMode === 1 && Number(value.pricingPhasesAndroid.pricingPhaseList[0]?.priceAmountMicros) > 0) : undefined
  const monthlyApple = (product: ProductSubscription) => product.platform === "ios" && product.subscriptionPeriodUnitIOS === "month"
    && product.subscriptionPeriodNumberIOS === "1" && product.introductoryPricePaymentModeIOS === "empty" && !product.isFamilyShareableIOS
  const buy = async (configured: StoreProduct, product: ProductSubscription) => {
    const selected = offer(product, configured)
    if (store === "google" ? !selected : !monthlyApple(product)) throw new Error("This monthly plan is not available for purchase right now.")
    const value = await client.request<{ accountToken: string }>(`/api/store/${store}/prepare`, {})
    productEvent(client, "checkout_started")
    setAwaitingPurchase(true)
    setMessage("Complete the purchase in the store. If it is interrupted, use Restore purchases.")
    await storeResult(iap.requestPurchase({ type: "subs", request: store === "apple"
      ? { apple: { sku: configured.product, appAccountToken: value.accountToken, andDangerouslyFinishTransactionAutomatically: false } }
      : { google: { skus: [configured.product], obfuscatedAccountId: value.accountToken, subscriptionOffers: [{ sku: configured.product, offerToken: selected!.offerTokenAndroid! }] } } }))
  }
  const managed = plan.stores?.managedBy
  const otherSubscription = (!!managed && managed !== store) || (!managed && ["active", "past_due", "unpaid", "paused", "incomplete"].includes(plan.subscriptionStatus ?? ""))
  return <>
    <Panel><Text style={styles.subheading}>{label} subscriptions</Text>
      {sandbox && <Note>Test purchases only. This build does not accept real store payments.</Note>}
      <Message text={message} />
      {otherSubscription && <Note>You already have a subscription. Manage it where you bought it before starting another.</Note>}
      {plan.stores?.conflict && <Note>More than one subscription needs billing review. Please do not buy another plan.</Note>}
      <View style={styles.row}>
        <Action label="Restore purchases" disabled={busy || settling > 0 || !iap.connected} onPress={() => void run(async () => {
          // StoreKit sync may ask for authentication, so reserve it for this explicit action.
          if (store === "apple") await storeResult(restorePurchases())
          await restore()
          productEvent(client, "purchase_restored")
        })} />
        <Action label="Manage store subscription" disabled={busy || settling > 0 || !iap.connected} onPress={() => void run(async () => { await storeResult(deepLinkToSubscriptions()) })} />
        {!iap.connected && <Action label="Reconnect to store" disabled={busy || settling > 0} onPress={() => void run(async () => { await storeResult(iap.reconnect()) })} />}
      </View>
    </Panel>
    {!managed && !otherSubscription && !plan.stores?.conflict && products.map(configured => {
      const product = iap.subscriptions.find(item => item.id === configured.product), selected = plan.plans.find(item => item.id === configured.plan)
      const price = product && (product.platform === "android" ? offer(product, configured)?.displayPrice : monthlyApple(product) ? product.displayPrice : undefined)
      return <Panel key={configured.product}><Text style={styles.subheading}>{selected?.name}</Text>
        <Note>{price ? `${price} / month` : "Price unavailable. Reconnect to the store and try again."}</Note>
        <Note>{selected ? `$${Number(selected.allowance) / 1e9} monthly AI usage credit` : ""}</Note>
        <Action label="Subscribe" primary disabled={busy || settling > 0 || awaitingPurchase || !iap.connected || !product || !price} onPress={() => void run(() => buy(configured, product!))} />
      </Panel>
    })}
    <Note>Payment is handled by {label}. Subscriptions renew automatically until cancelled in your store account. Deleting Berry or your Berry account does not cancel a store subscription.</Note>
  </>
}
