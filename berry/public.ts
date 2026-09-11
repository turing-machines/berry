/** Supported host integration. Private compositions import only this package surface. */
export { Composition, type CompositionOptions } from "./composition/runtime.ts"
export { BerryServer, type ServerOptions } from "./server/server.ts"
export type { AccessPolicy, AccessRequest, AccessDecision } from "./server/access.ts"
export { ModelCatalog } from "./adapters/model-catalog.ts"
export { ModelFactory, type ModelFactoryOptions } from "./adapters/model-factory.ts"
export type { Model, Generation, GenerationOptions, Context } from "./model.ts"
export type { Computer, ComputerProcess, ComputerLaunch, ComputerEvent } from "./world/computer.ts"
