import type { Json } from "../../machine/record/canonical.ts"
import { OpenRouterGenerator } from "./generator.ts"

const SETTINGS = new Set(["wire", "order", "fallbacks", "strict"])

/** The variable that holds the key. Its value reaches only this adapter, never the record or a context. */
export const KEY_VARIABLE = "OPENROUTER_API_KEY"

/** Builds a generator from an assembly's settings for it, checked as strictly as any declaration. */
export const openrouterEndpoint = (settings: { readonly [key: string]: Json }, env: { readonly [name: string]: string | undefined }, fetch?: typeof globalThis.fetch): OpenRouterGenerator => {
  const unknown = Object.keys(settings).find(key => !SETTINGS.has(key))
  if (unknown !== undefined) throw new Error(`openrouter has no setting ${unknown}`)
  const { wire, order, fallbacks, strict } = settings
  if (typeof wire !== "string" || wire.length === 0) throw new Error("openrouter needs a wire id")
  if (order !== undefined && (!Array.isArray(order) || order.some(host => typeof host !== "string"))) throw new Error("openrouter order is not a list of hosts")
  for (const [field, value] of [["fallbacks", fallbacks], ["strict", strict]] as const) if (value !== undefined && typeof value !== "boolean") throw new Error(`openrouter ${field} is not true or false`)
  const key = env[KEY_VARIABLE]
  if (key === undefined || key.length === 0) throw new Error(`openrouter needs its key in ${KEY_VARIABLE}`)
  return new OpenRouterGenerator({
    key,
    route: {
      wire,
      ...(order === undefined ? {} : { order: order as string[] }),
      ...(fallbacks === undefined ? {} : { allowFallbacks: fallbacks as boolean }),
      ...(strict === undefined ? {} : { strict: strict as boolean }),
    },
    ...(fetch === undefined ? {} : { fetch }),
  })
}
