import { ModelFactory as SourceFactory } from "../../adapters/models/model-factory.ts"
import { ModelCatalog as SourceCatalog } from "../../adapters/models/model-catalog.ts"
import { Composition as SourceComposition, FileSystem as SourceFiles, WebRtcPeers as SourcePeers, BerryServer as SourceServer } from "../../public.ts"

// The same protocol witnesses can exercise the installed Desktop package,
// including its compiled SDK worker, without a separate Windows implementation.
const installed = process.env["BERRY_TEST_MODEL_PACKAGE"]
const source = { ModelFactory: SourceFactory, ModelCatalog: SourceCatalog, Composition: SourceComposition, FileSystem: SourceFiles, WebRtcPeers: SourcePeers, BerryServer: SourceServer }
const providers = installed === undefined ? source : await import(installed) as typeof source
export const { ModelFactory, ModelCatalog, Composition, FileSystem, WebRtcPeers, BerryServer } = providers
