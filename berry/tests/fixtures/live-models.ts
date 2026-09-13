import { ModelFactory as SourceFactory } from "../../adapters/models/model-factory.ts"
import { ModelCatalog as SourceCatalog } from "../../adapters/models/model-catalog.ts"
import { Composition as SourceComposition, FileSystem as SourceFiles } from "../../public.ts"

// The same protocol witnesses can exercise the installed Desktop package,
// including its compiled SDK worker, without a separate Windows implementation.
const installed = process.env["BERRY_TEST_MODEL_PACKAGE"]
const providers = installed === undefined ? { ModelFactory: SourceFactory, ModelCatalog: SourceCatalog, Composition: SourceComposition, FileSystem: SourceFiles }
  : await import(installed) as { ModelFactory: typeof SourceFactory; ModelCatalog: typeof SourceCatalog; Composition: typeof SourceComposition; FileSystem: typeof SourceFiles }
export const { ModelFactory, ModelCatalog, Composition, FileSystem } = providers
