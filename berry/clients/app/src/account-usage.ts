import type { AccountPlan, Balance } from "./account-client.ts"

/** Only the account ledger decides access. These words never estimate a number of tasks or a reset date. */
export function usageNotice(plan: AccountPlan, balance: Balance): string {
  if (balance.unlimited) return "Your access is funded by Berry."
  if (BigInt(balance.deficit) > 0n) return "Your usage needs a billing review. Contact support to get help."
  if (plan.stores?.conflict) return "More than one subscription needs review. Contact support before buying another plan."
  if (plan.stores?.state === "review") return "Your store purchase is being checked. Restore purchases or contact support if this continues."
  if (["past_due", "unpaid", "incomplete"].includes(plan.subscriptionStatus ?? "")) return "Your payment needs attention. Manage your subscription to update it."
  if (!plan.current) return "No active trial or subscription. Choose a plan to start new work. Your account and cloud exports remain available."
  if (BigInt(balance.available) === 0n && BigInt(balance.held) > 0n) return "Your remaining usage is reserved for work in progress. Wait for it to finish, then refresh usage."
  if (BigInt(balance.available) === 0n) return plan.current === "trial"
    ? "You have used your trial allowance. Choose a plan to keep using Berry."
    : "You have used your available allowance. Manage your plan or wait for the next paid renewal."
  return plan.current === "trial"
    ? "Try Berry on your own tasks. You will only be charged if you choose a paid plan."
    : "Your plan is ready to use. Longer tasks and larger files can use more of your allowance."
}

export const remainingUsage = (nano: string): string => BigInt(nano) > 0n && BigInt(nano) < 10_000_000n
  ? "Less than $0.01" : (Number(nano) / 1e9).toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 })
