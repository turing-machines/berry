const ADDRESS = /^sha256:[0-9a-f]{64}$/

/** One browser-visible Glass location. Route state names only a projection;
 * the selected address never becomes machine state (§13). */
export class GlassRoute {
  readonly kind: "chat" | "memory"
  readonly address: string | undefined

  private constructor(kind: "chat" | "memory", address?: string) {
    this.kind = kind
    this.address = address
    Object.freeze(this)
  }

  static chat(): GlassRoute {
    return new GlassRoute("chat")
  }

  static memory(address?: string): GlassRoute {
    return new GlassRoute("memory", address)
  }

  static parse(pathname: string, search = ""): GlassRoute {
    if (pathname !== "/memory") return GlassRoute.chat()
    const address = new URLSearchParams(search).get("address") ?? undefined
    return GlassRoute.memory(address)
  }

  get href(): string {
    if (this.kind === "chat") return "/"
    if (this.address === undefined) return "/memory"
    return `/memory?address=${encodeURIComponent(this.address)}`
  }

  get canonicalAddress(): string | undefined {
    return this.address !== undefined && ADDRESS.test(this.address) ? this.address : undefined
  }
}

export const isCanonicalAddress = (value: string): boolean => ADDRESS.test(value)
