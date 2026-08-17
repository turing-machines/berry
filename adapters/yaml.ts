import { parse } from "yaml"
import type { JsonValue } from "../core/json.ts"

/** The one YAML reading (§19.5): a bought parser (the vendor rule —
 * protocol automata are bought, never hand-rolled), narrowed to the
 * JSON value model the machine speaks. The catalog sheets and the
 * seed's `.yaml` sources read here. */
export const parseYaml = (text: string): JsonValue => parse(text) as JsonValue
