import { fileURLToPath } from "node:url"
import { ModelCatalog } from "../adapters/models/model-catalog.ts"

/** The catalog an eval runs against: BERRY_CATALOG names the file (the Cloud's business catalog, a BYOK operator's
 * own), else the package's example catalog beside this repository. The same knob the Composition reads. */
export const catalogFile = (environment: Readonly<Record<string, string | undefined>> = process.env): string =>
  environment["BERRY_CATALOG"] ?? fileURLToPath(new URL("../catalog/models.yaml", import.meta.url))

export const loadCatalog = (environment: Readonly<Record<string, string | undefined>> = process.env): ModelCatalog => ModelCatalog.fromFile(catalogFile(environment))
