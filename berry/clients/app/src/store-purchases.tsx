import type { AccountClient, AccountPlan } from "./account-client.ts"
export const usesNativePurchases = false
export type StorePurchaseProps = Readonly<{ client: AccountClient; plan: AccountPlan; account: string; refresh: () => Promise<void> }>
export function StorePurchases(_props: StorePurchaseProps) { return null }
