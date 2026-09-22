export type CloudService = Readonly<{ mode: "cloud"; gateway: string; token: string }>
export type ByokService = Readonly<{ mode: "byok"; environment: Readonly<Record<string, string | undefined>> }>
export type HostedService = Readonly<{ mode: "self-host"; endpoint: string; key?: string }>
export type ServiceConnection = CloudService | ByokService | HostedService
export type ServiceAccess = Readonly<{
  /** Product installations select Cloud here. Advanced deployments override individual services. */
  default?: CloudService | ByokService
  models?: Readonly<Record<string, ServiceConnection>>
  search?: ServiceConnection
  embeddings?: ServiceConnection
  audio?: ServiceConnection
  transcription?: ServiceConnection
  /** Where words nobody saw are told, so a closed phone can be reached. Never taken from `default`: a local machine
   * keeps its replies to itself, and only a host that reaches the account's devices names this. */
  notices?: CloudService
  /** The machine's own mail at its Cloud: its address, its outbox and its inbox, under `/api/services`. */
  mail?: CloudService
}>

/** The model door is `/api/inference`; the machine's services stand beside it at `/api/services` on the same Cloud. */
export function cloudGateway(connection: CloudService, path: "/api/inference" | "/api/services" = "/api/inference"): string {
  const url = new URL(connection.gateway)
  if (url.username || url.password || url.search || url.hash || url.pathname !== path ||
    !(url.protocol === "https:" || url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) || !connection.token) throw new Error("invalid_cloud_service_authority")
  return connection.gateway
}
