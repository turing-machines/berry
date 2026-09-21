import { Modalities, type ModalityDefinition, type MessagePart, type GenerationItem } from "../../../model.ts"
import { dataUrl } from "../../../utils/media.ts"
import { decodeUtf8 } from "../../../utils/utf8.ts"
import type { Json } from "../../../utils/json.ts"

export type ResponsesMediaOptions = Readonly<{ modalities?: ModalityDefinition }>

/** Model capability and wire capability are separate: a Responses endpoint
 * cannot request audio output merely because the underlying model supports it. */
export class ResponsesMedia {
  readonly modalities: Modalities
  constructor(options: ResponsesMediaOptions, supported: ModalityDefinition = {
      input: ["text", "image", "file"],
      output: ["text", "image"],
    }) {
    this.modalities = new Modalities(options.modalities).intersect(supported)
  }

  input(parts: readonly MessagePart[]): string | Json[] {
    if (parts.every(part => part.kind === "text")) return parts.map(part => part.text).join("\n")
    return parts.flatMap((part): Json[] => {
      if (part.kind === "text") return [{ type: "input_text", text: part.text }]
      const label = { type: "input_text", text: part.name === undefined ? part.mediaType : `${part.name} (${part.mediaType})` }
      if (part.mediaType === "text/plain" || part.mediaType === "application/json") return [label, { type: "input_text", text: decodeUtf8(part.data) }]
      const content = this.data(part)
      if (content !== undefined) return [label, content]
      const format = part.mediaType === "application/pdf" ? "PDF" : part.mediaType.split("/")[0]
      return [{ type: "input_text", text: `${part.mediaType} (${part.data.length} bytes; this model endpoint does not accept native ${format} input in this format. The complete file is stored at the address above, but its contents are not shown. Use file tools to materialize its bytes and choose a suitable parser or extractor.)` }]
    })
  }

  protected data(part: Extract<MessagePart, { kind: "data" }>): Json | undefined {
    if (!this.modalities.accepts("input", part.mediaType)) return undefined
    if (part.mediaType.startsWith("image/")) return { type: "input_image", image_url: dataUrl(part) }
    if (part.mediaType === "application/pdf") return { type: "input_file", file_data: dataUrl(part), filename: `${part.address}.pdf` }
    return undefined
  }

  validateOutput(items: readonly GenerationItem[]): void {
    for (const item of items) {
      if (item.kind === "call") continue
      const type = item.kind === "text" ? "text/plain" : item.mediaType
      if (!this.modalities.accepts("output", type)) throw new Error(`model returned an undeclared output modality: ${type}`)
    }
  }
}
