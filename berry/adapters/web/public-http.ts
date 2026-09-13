import { lookup } from "node:dns/promises"
import { request as http } from "node:http"
import { request as https } from "node:https"
import { BlockList, isIP } from "node:net"

const denied = new BlockList()
for (const [network, prefix] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4]] as const) denied.addSubnet(network, prefix, "ipv4")
denied.addAddress("168.63.129.16", "ipv4")
denied.addSubnet("2001::", 23, "ipv6")
denied.addSubnet("2001:db8::", 32, "ipv6")
denied.addSubnet("2002::", 16, "ipv6")
const globalV6 = new BlockList()
globalV6.addSubnet("2000::", 3, "ipv6")

export const publicAddress = (address: string): boolean => isIP(address) === 4 ? !denied.check(address, "ipv4")
  : isIP(address) === 6 && globalV6.check(address, "ipv6") && !denied.check(address, "ipv6")

export type PublicResource = Readonly<{ url: string; type: string; bytes: Uint8Array; complete: boolean }>
export interface PublicReader { read(url: URL, limit: number, signal: AbortSignal): Promise<PublicResource> }

/** Anonymous preview egress pins a reviewed DNS answer on every redirect. */
export class PublicHttp implements PublicReader {
  async read(initial: URL, limit: number, signal: AbortSignal): Promise<PublicResource> {
    let url = initial
    for (let redirects = 0; redirects <= 3; redirects++) {
      if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.port) throw new Error("Preview URL is not a public web endpoint")
      const hostname = url.hostname.replace(/^\[|\]$/g, "")
      const result = await new Promise<PublicResource | URL>((resolve, reject) => {
        const abort = () => reject(new Error("Preview request cancelled"))
        if (signal.aborted) { abort(); return }
        signal.addEventListener("abort", abort, { once: true })
        const finish = <T>(action: (value: T) => void, value: T) => { signal.removeEventListener("abort", abort); action(value) }
        void lookup(hostname, { all: true }).then(addresses => {
          signal.throwIfAborted()
          if (!addresses.length || addresses.some(value => !publicAddress(value.address))) throw new Error("Preview address is not public")
          const address = addresses[0]!
          const call = (url.protocol === "https:" ? https : http)(url, {
            method: "GET", signal, agent: false, maxHeaderSize: 16_384,
            headers: { accept: "text/html,image/*;q=0.8", "accept-encoding": "identity", "user-agent": "Berry-LinkPreview/1.0" },
            lookup: (_host, options, callback) => {
              if (typeof options === "object" && options.all) callback(null, [address])
              else callback(null, address.address, address.family)
            },
          }, response => {
            const status = response.statusCode ?? 0
            if ([301, 302, 303, 307, 308].includes(status) && response.headers.location) {
              try { finish(resolve, new URL(response.headers.location, url)) } catch (error) { finish(reject, error) }
              response.destroy(); return
            }
            if (status !== 200 || (response.headers["content-encoding"] && response.headers["content-encoding"] !== "identity")) {
              finish(reject, new Error("Preview resource unavailable")); response.destroy(); return
            }
            const chunks: Buffer[] = []
            let bytes = 0, done = false
            const finishBody = (complete: boolean) => {
              if (done) return
              done = true
              finish(resolve, { url: url.href, type: response.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() ?? "", bytes: Buffer.concat(chunks), complete })
            }
            response.on("data", (chunk: Buffer) => {
              const room = limit - bytes
              chunks.push(chunk.subarray(0, room)); bytes += Math.min(room, chunk.length)
              if (chunk.length > room) { finishBody(false); response.destroy() }
            })
            response.once("end", () => finishBody(true))
            response.once("error", error => finish(reject, error))
            response.once("aborted", () => { if (!done) finish(reject, new Error("Preview response was interrupted")) })
          })
          call.once("error", error => finish(reject, error))
          call.end()
        }).catch(error => finish(reject, error))
      })
      if (!(result instanceof URL)) return result
      url = result
    }
    throw new Error("Preview redirected too many times")
  }
}
