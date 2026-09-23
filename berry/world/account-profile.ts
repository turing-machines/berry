import { decodeJson, encodeJson, type Json } from "../utils/json.ts"
import { validateSchema } from "../utils/schema.ts"
import schema from "./account-profile.schema.json" with { type: "json" }

export type AccountProfile = Readonly<{ id: string; name: string; email: string }>
export type AccountProfileSource = Readonly<{ read(signal: AbortSignal): Promise<AccountProfile> }>
export const accountProfileSchema = decodeJson(encodeJson(schema))

export const accountProfile = (value: unknown): AccountProfile => {
  validateSchema(value as Json, accountProfileSchema, "account profile")
  return decodeJson(encodeJson(value as Json)) as AccountProfile
}
