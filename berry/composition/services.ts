import { ModelFactory, type ModelFactoryOptions } from "../adapters/models/model-factory.ts"
import type { ModelCatalog } from "../adapters/models/model-catalog.ts"
import { SerperSearch } from "../adapters/web/serper-search.ts"
import { DuckDuckGoSearch } from "../adapters/web/duckduckgo-search.ts"
import { RemoteSearch } from "../adapters/web/remote-search.ts"
import type { Search } from "../world/search.ts"
import type { Embedder } from "../world/embedding.ts"
import { embeddingService } from "./embeddings.ts"
import { RemoteAcousticFeatures, RemoteOwnerVoice, RemoteTranscription } from "../adapters/audio/remote.ts"
import { RemoteSpeechStreams } from "../adapters/audio/remote-speech.ts"
import type { AcousticFeatures, OwnerVoiceRecognition, SpeechStreams, SpeechTranscription } from "../world/audio.ts"
import { RemoteNotices } from "../adapters/web/remote-notices.ts"
import { RemoteMail } from "../adapters/web/remote-mail.ts"
import { RemoteProfile } from "../adapters/web/remote-profile.ts"
import type { AccountProfileSource } from "../world/account-profile.ts"
import type { MailPort } from "../world/mail.ts"
import type { NoticeDelivery } from "../world/attention.ts"

import { cloudGateway, type ServiceAccess } from "./service-access.ts"

/** Routing is explicit per service. Neither placement nor a failed request changes its binding. */
export class Services {
  readonly search: Search | undefined
  readonly embeddings: Embedder | undefined
  readonly audio: AcousticFeatures | undefined
  readonly ownerVoice: OwnerVoiceRecognition | undefined
  readonly transcription: SpeechTranscription | undefined
  readonly speech: SpeechStreams | undefined
  readonly notices: NoticeDelivery | undefined
  readonly mail: MailPort | undefined
  readonly profile: AccountProfileSource | undefined
  readonly #access: ServiceAccess
  readonly #catalog: ModelCatalog
  readonly #fetch: typeof globalThis.fetch
  constructor(access: ServiceAccess, catalog: ModelCatalog, fetch: typeof globalThis.fetch = globalThis.fetch) {
    this.#access = access
    this.#catalog = catalog
    this.#fetch = (url, options) => fetch(url, { ...options, redirect: "error" })
    const account = access.default?.mode === "cloud" ? access.default : undefined
    this.profile = account ? new RemoteProfile(new URL("/api/services/profile", cloudGateway(account)).href, account.token, fetch) : undefined
    // Embeddings are named, never implied by the default road: a Cloud says whether it offers them, since a machine
    // that asked an unoffered door faulted at every start (staging 2026-09-22), and a BYOK machine names its model.
    const embeddings = access.embeddings ?? (access.default?.mode === "cloud" || (access.default?.mode === "byok" && !access.default.environment.BERRY_EMBED_MODEL) ? undefined : access.default)
    this.embeddings = embeddings ? embeddingService(embeddings, fetch) : undefined
    const audio = access.audio ?? (access.default?.mode === "cloud" ? access.default : undefined)
    if (audio?.mode === "byok") throw new Error("audio_byok_not_supported")
    this.audio = audio ? new RemoteAcousticFeatures([audio.mode === "cloud" ? `${cloudGateway(audio)}/audio/features` : audio.endpoint], audio.mode === "cloud" ? audio.token : audio.key, fetch) : undefined
    this.ownerVoice = audio?.mode === "cloud" ? new RemoteOwnerVoice([`${cloudGateway(audio)}/audio/identify`], audio.token, fetch) : undefined
    const transcription = access.transcription ?? (access.default?.mode === "cloud" ? access.default : undefined)
    if (transcription?.mode === "byok") throw new Error("transcription_byok_not_supported")
    // A stream is segmented and paid for in Cloud; a self-hosted ASR endpoint answers bounded utterances only.
    this.speech = transcription?.mode === "cloud" ? new RemoteSpeechStreams(`${cloudGateway(transcription)}/audio/stream`, transcription.token) : undefined
    this.transcription = transcription ? new RemoteTranscription([transcription.mode === "cloud" ? `${cloudGateway(transcription)}/audio/transcribe` : transcription.endpoint], transcription.mode === "cloud" ? transcription.token : transcription.key, fetch) : undefined
    this.notices = access.notices ? new RemoteNotices(`${cloudGateway(access.notices, "/api/services")}/notices`, access.notices.token, fetch) : undefined
    // Never taken from `default`: only a Cloud that gives machines addresses names this, and a BYOK machine has none.
    this.mail = access.mail ? new RemoteMail(cloudGateway(access.mail, "/api/services"), access.mail.token, fetch) : undefined
    for (const name of Object.keys(access.models ?? {})) catalog.entry(name)
    for (const name of [...catalog.names(), ...catalog.names("live"), ...catalog.names("classifier")]) this.#model(name)
    const search = access.search ?? access.default
    if (!search) this.search = undefined
    else if (search.mode === "cloud") this.search = new RemoteSearch(`${cloudGateway(search)}/search`, search.token, fetch)
    else if (search.mode === "self-host") this.search = new RemoteSearch(search.endpoint, search.key, fetch)
    else {
      // A key buys the paid engine; without one the machine still searches, through the engine that needs none.
      const key = search.environment.SERPER_API_KEY
      this.search = key ? new SerperSearch({ key, fetch, timeoutMs: 30_000, maxBytes: 1_048_576 }) : new DuckDuckGoSearch({ fetch, timeoutMs: 30_000, maxBytes: 1_048_576 })
    }
  }
  models(options: Omit<ModelFactoryOptions, "catalog" | "authority" | "fetch">): ModelFactory {
    return new ModelFactory({ ...options, catalog: this.#catalog, fetch: this.#fetch, authority: name => this.#model(name) })
  }
  #model(name: string): ReturnType<ModelFactoryOptions["authority"]> {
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
