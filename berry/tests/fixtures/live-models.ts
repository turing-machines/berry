import { ModelFactory as SourceFactory } from "../../adapters/models/model-factory.ts"
import { ModelCatalog as SourceCatalog } from "../../adapters/models/model-catalog.ts"

// The same protocol witnesses can exercise the installed Desktop package,
// including its compiled SDK worker, without a separate Windows implementation.
const installed = process.env["BERRY_TEST_MODEL_PACKAGE"]
const providers = installed === undefined ? { ModelFactory: SourceFactory, ModelCatalog: SourceCatalog }
  : await import(installed) as { ModelFactory: typeof SourceFactory; ModelCatalog: typeof SourceCatalog }
export const { ModelFactory, ModelCatalog } = providers
