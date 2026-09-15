import { Modalities, type ModalityDefinition, type MessagePart, type GenerationItem } from "../../../model.ts"
import { dataUrl, extension } from "../../../utils/media.ts"
import { encodeBase64 } from "../../../utils/base64.ts"
import { decodeUtf8 } from "../../../utils/utf8.ts"
import type { Json } from "../../../utils/json.ts"

export type ResponsesMediaOptions = Readonly<{ provider: "openai" | "openrouter"; modalities?: ModalityDefinition }>

/** Model capability and wire capability are separate: a Responses endpoint
 * cannot request audio output merely because the underlying model supports it. */
export class ResponsesMedia {
  readonly modalities: Modalities
  readonly #provider: ResponsesMediaOptions["provider"]

  constructor(options: ResponsesMediaOptions) {
    this.#provider = options.provider
    this.modalities = new Modalities(options.modalities).intersect({
      input: options.provider === "openrouter" ? ["text", "image", "audio", "video", "file"] : ["text", "image", "file"],
      output: ["text", "image"],
    })
  }

  input(parts: readonly MessagePart[]): string | Json[] {
    if (parts.every(part => part.kind === "text")) return parts.map(part => part.text).join("\n")
    return parts.flatMap((part): Json[] => {
      if (part.kind === "text") return [{ type: "input_text", text: part.text }]
      const label = { type: "input_text", text: part.name === undefined ? part.mediaType : `${part.name} (${part.mediaType})` }
      if (part.mediaType === "text/plain" || part.mediaType === "application/json") return [label, { type: "input_text", text: decodeUtf8(part.data) }]
      const supported = this.modalities.accepts("input", part.mediaType)
      if (supported && part.mediaType.startsWith("image/")) return [label, { type: "input_image", image_url: dataUrl(part) }]
      if (supported && this.#provider === "openrouter" && part.mediaType.startsWith("audio/")) return [label, { type: "input_audio", input_audio: { data: encodeBase64(part.data), format: extension(part.mediaType) } }]
      if (supported && this.#provider === "openrouter" && part.mediaType.startsWith("video/")) return [label, { type: "input_video", video_url: dataUrl(part) }]
      // A PDF rides the router road whole: a model that reads files gets the file, any other gets the router's own
      // text extraction (pdfEngine), so a document never sends the machine improvising with scripts.
      if (part.mediaType === "application/pdf" && (supported || this.#provider === "openrouter")) return [label, { type: "input_file", file_data: dataUrl(part), filename: part.name !== undefined && /\.pdf$/i.test(part.name) && part.name.length <= 200 ? part.name : `${part.address}.pdf` }]
      const format = part.mediaType === "application/pdf" ? "PDF" : part.mediaType.split("/")[0]
      return [{ type: "input_text", text: `${part.mediaType} (${part.data.length} bytes; this model endpoint does not accept native ${format} input in this format. The complete file is stored at the address above, but its contents are not shown. Use file tools to materialize its bytes and choose a suitable parser or extractor.)` }]
    })
  }

  /** The router's PDF engine: native for a model that reads files itself, otherwise its free text extraction; never OCR
   * bought silently (mistral-ocr is paid per page). Absent off the router. */
  pdfEngine(): "native" | "pdf-text" | undefined {
    if (this.modalities.accepts("input", "application/pdf")) return "native"
    return this.#provider === "openrouter" ? "pdf-text" : undefined
  }

  validateOutput(items: readonly GenerationItem[]): void {
    for (const item of items) {
      if (item.kind === "call") continue
      const type = item.kind === "text" ? "text/plain" : item.mediaType
      if (!this.modalities.accepts("output", type)) throw new Error(`model returned an undeclared output modality: ${type}`)
    }
  }
}
