import { ModelFactory, type ModelFactoryOptions } from "../adapters/models/model-factory.ts"
import { ModelScheduler } from "../adapters/models/model-scheduler.ts"
import type { ModelCatalog } from "../adapters/models/model-catalog.ts"
import { SerperSearch } from "../adapters/web/serper-search.ts"
import { RemoteSearch } from "../adapters/web/remote-search.ts"
import type { Search } from "../adapters/web/search.ts"
import type { Embedder } from "../world/embedding.ts"
import { embeddingService } from "./embeddings.ts"

import { cloudGateway, type ServiceAccess } from "./service-access.ts"

/** Routing is explicit per service. Neither placement nor a failed request changes its binding. */
export class Services {
  readonly search: Search | undefined
  readonly embeddings: Embedder | undefined
  readonly #access: ServiceAccess
  readonly #catalog: ModelCatalog
  readonly #fetch: typeof globalThis.fetch
  constructor(access: ServiceAccess, catalog: ModelCatalog, fetch: typeof globalThis.fetch = globalThis.fetch) {
    this.#access = access
    this.#catalog = catalog
    this.#fetch = (url, options) => fetch(url, { ...options, redirect: "error" })
    const embeddings = access.embeddings ?? (access.default?.mode === "byok" && !access.default.environment.BERRY_EMBED_MODEL ? undefined : access.default)
    if (embeddings?.mode === "cloud") cloudGateway(embeddings)
    this.embeddings = embeddings ? embeddingService(embeddings, fetch) : undefined
    for (const name of Object.keys(access.models ?? {})) catalog.entry(name)
    for (const name of catalog.names()) this.#model(name)
    const search = access.search ?? access.default
    if (!search) this.search = undefined
    else if (search.mode === "cloud") this.search = new RemoteSearch(`${cloudGateway(search)}/search`, search.token, fetch)
    else if (search.mode === "self-host") this.search = new RemoteSearch(search.endpoint, search.key, fetch)
    else {
      const key = search.environment.SERPER_API_KEY
      if (!key && access.search) throw new Error("search BYOK key is required")
      this.search = key ? new SerperSearch({ key, fetch, timeoutMs: 30_000, maxBytes: 1_048_576 }) : undefined
    }
  }
  models(options: Omit<ModelFactoryOptions, "catalog" | "environment" | "fetch">): Pick<ModelFactory, "create" | "openLive"> {
    const { maxConcurrency, ...policy } = options
    const scheduler = maxConcurrency === undefined ? undefined : new ModelScheduler(maxConcurrency, options.log)
    const factories = new Map(this.#catalog.names().map(name => [name, new ModelFactory({ ...policy, catalog: this.#catalog, fetch: this.#fetch, ...this.#model(name) })]))
    const factory = (name: string): ModelFactory => {
      const found = factories.get(name)
      if (!found) throw new Error(`model ${name} is not configured`)
      return found
    }
    return { create: (name, overrides) => {
      const model = factory(name).create(name, overrides)
      return scheduler ? { generate: (context, signal, generation) => scheduler.generate(model, context, signal, generation) } : model
    }, openLive: (name, options, overrides) => factory(name).openLive(name, options, overrides) }
  }
  #model(name: string): Pick<ModelFactoryOptions, "environment" | "authentication"> {
    const { provider } = this.#catalog.entry(name)
    const connection = this.#access.models?.[name] ?? this.#access.default
    if (!connection) throw new Error(`model ${name} has no service connection`)
    if (connection.mode === "cloud") {
      if (provider.baseUrl !== cloudGateway(connection) || provider.authEnv !== "BERRY_CLOUD_TOKEN" || !["openrouter", "berry"].includes(provider.protocol)) throw new Error("cloud_model_outside_service_authority")
      return { environment: { BERRY_CLOUD_TOKEN: connection.token } }
    }
    if (connection.mode === "self-host") {
      const url = new URL(connection.endpoint)
      if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash || provider.baseUrl !== connection.endpoint || provider.protocol !== "openai") throw new Error("invalid_self_host_model_endpoint")
      return { environment: { [provider.authEnv]: connection.key }, authentication: connection.key ? "required" : "none" }
    }
    if (connection.environment.BERRY_CLOUD_TOKEN || provider.authEnv === "BERRY_CLOUD_TOKEN" || provider.protocol === "berry") throw new Error("cloud_credentials_require_cloud_service_authority")
    return { environment: connection.environment }
  }
}
