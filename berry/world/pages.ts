import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import type { Generation } from "../model.ts"
import { appendValue } from "../processor/invocation.ts"
import { reference } from "../processor/references.ts"
import { errorMessage } from "../utils/errors.cjs"
import { decodeUtf8 } from "../utils/utf8.ts"
import { absent, admit, manifest, type FileLimits, type Files, type FileValue } from "./files.ts"

/** The refusal's code beside its words, as a cut's: the record keeps why the words were not admitted as data. */
export const ABSENT_PAGE_CAUSE = "absent_page"

// Code is quoted, never said: a link inside a fence or a code span names nothing.
const CODE = /```[\s\S]*?(?:```|$)|`[^`\n]*`/g
const LINK = /(?<!!)\[([^\]\n]*)\]\(\s*(<[^>\n]+>|[^()\s]+)(?:\s+"[^"\n]*")?\s*\)/g
const ELSEWHERE = /^[a-z][a-z0-9+.-]*:|^\/\/|^#/i
const BESIDE = /\b(?:src|href|poster)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi

/** The targets of the links words name, in order and once each, by the one reading of a link: code is quoted, never
 * said, so a link inside a fence or a code span names nothing. */
export const linkTargets = (text: string): readonly string[] => {
  const quoted = [...text.matchAll(CODE)].map(match => [match.index, match.index + match[0].length] as const)
  return [...new Set([...text.matchAll(LINK)].filter(match => !quoted.some(([start, end]) => match.index >= start && match.index < end)).map(match => match[2]!.replace(/^<|>$/g, "")))]
}

/** The workspace path a link's target names: no scheme, no host, no bare fragment. A path that ends in .html names
 * a page; any other names a file. */
const workspacePath = (target: string): string | undefined => {
  let path = target.replace(/^<|>$/g, "").replace(/[?#].*$/, "")
  try { path = decodeURIComponent(path) } catch { return undefined }
  return path === "" || ELSEWHERE.test(path) ? undefined : path.replace(/^\.\//, "")
}
const PAGE = /\.html?$/i

/** Whether a page's reference names something that stands under the page's own directory. */
const stands = (directory: FileValue, target: string): boolean => {
  let path = target.replace(/[?#].*$/, "")
  try { path = decodeURIComponent(path) } catch { return false }
  if (path === "" || path.startsWith("/") || ELSEWHERE.test(path)) return false
  let at: FileValue | undefined = directory
  for (const segment of path.split("/").filter(part => part !== "" && part !== ".")) {
    at = segment === ".." || at?.kind !== "directory" ? undefined : at.entries.find(entry => entry.name === segment)?.value
  }
  return at !== undefined && at !== directory
}

/** A page is published by being named. The model's whole act is an ordinary Markdown link to the workspace path of
 * an HTML file, in the words that end its turn; before those words are admitted the machine reads the file through
 * the file port, stores the screen's descriptor itself, titled by the link's name, and the link names that screen
 * from then on, so the person's tap opens it and the Screens panel lists it as any screen. An index.html that names
 * files standing beside it is published as its directory, the immutable graph import_directory makes. A link to a
 * page that does not stand refuses the words whole, in words that name the path, so "published" is never said of
 * nothing (desktop 2026-09-19: a task wrote a whole site with write_file, never called store, and returned that it
 * was published; the chain write, copy the file's address, store, copy the descriptor's address held no decision).
 *
 * A link to any other workspace file is the same chain with no decision in it, read_file, copy the file's address,
 * spell [name](sha256:...), so the door walks it too: the file is read through the file port, its bytes stand in
 * memory, and the link names them in the form the clients already open for a stored file, the message's own edge
 * resolved by its address. A bare path reached the person as a guess among the versions of the file the line had
 * recorded (phone 2026-09-19T22:13Z: an ending linked site/styles.css and site/app.js and the phone showed two
 * broken attachments). So every link to a workspace path in words that end a turn opens something, or the words are
 * refused in words that name the path. */
export class Pages {
  readonly #files: Files
  readonly #memory: Memory
  readonly #limits: FileLimits

  constructor(files: Files, memory: Memory, limits: FileLimits) {
    this.#files = files
    this.#memory = memory
    this.#limits = limits
  }

  /** The one file standing at a workspace path, within the limit of a published file. */
  async #standing(path: string, directory: string): Promise<Extract<FileValue, { kind: "file" }>> {
    const value = await this.#files.read(path)
    if (value === undefined) throw new Error(await absent(this.#files, path).catch(() => `filesystem value does not stand: ${path}`))
    if (value.kind !== "file") throw new Error(`${path} is a directory; ${directory}`)
    if (value.size > this.#limits.bytes) throw new Error(`${path} is ${value.size} bytes, past the ${this.#limits.bytes}-byte limit of a published file`)
    return value
  }

  /** The bytes of the file standing at a workspace path, as they stand now: a value of memory, immutable from here. */
  async file(path: string): Promise<Address> {
    return this.#memory.append(await (await this.#standing(path, "a link opens one file: name a file in it")).read(), [])
  }

  /** The screen of the page standing at a workspace path, as it stands now: its descriptor, immutable from here. */
  async screen(path: string, title?: string): Promise<Address> {
    const value = await this.#standing(path, "a page is one HTML file: name its index.html")
    const bytes = await value.read()
    const cut = path.lastIndexOf("/")
    const directory = cut > 0 ? path.slice(0, cut) : cut === 0 ? "/" : "."
    // The entry of a directory application is index.html; a page that names nothing beside it is one file, and the
    // directory is never walked for it.
    const beside = path.slice(cut + 1) !== "index.html" ? [] : [...decodeUtf8(bytes, false).matchAll(BESIDE)].map(match => match[1] ?? match[2]!).filter(target => target !== "" && !target.startsWith("/") && !ELSEWHERE.test(target))
    const tree = beside.length === 0 ? undefined : await this.#files.read(directory)
    const site = tree !== undefined && tree.kind === "directory" && beside.some(target => stands(tree, target)) ? tree : undefined
    if (site !== undefined) admit(site, this.#limits, `publishing ${path} with the files beside it copies every file under ${directory} into memory`, directory)
    const content = site === undefined ? this.#memory.append(bytes, []) : await manifest(site, this.#memory)
    const named = (title ?? "").replace(/[*`]/g, "").trim().slice(0, 200) || (directory === "." || directory === "/" ? path.slice(cut + 1) : directory.slice(directory.lastIndexOf("/") + 1))
    return appendValue(this.#memory, { title: named, content: reference(content), mediaType: site === undefined ? "text/html" : "application/vnd.berry.directory" })
  }

  /** The words that end a turn, with every workspace path they link made openable: a page published and its link
   * naming the screen, any other file read into memory and its link naming the bytes. Words beside a call are not an
   * ending and publish nothing. A path that cannot be opened refuses the words as a cut does: nothing is admitted,
   * the reason names the path and the words rest as data. */
  async publish(generation: Generation): Promise<Generation> {
    if ((generation.finishReason !== "stop" && generation.finishReason !== "yield") || generation.items.some(item => item.kind === "call")) return generation
    const made = new Map<string, Address>()
    try {
      const items: Generation["items"][number][] = []
      for (const item of generation.items) items.push(item.kind !== "text" ? item : { kind: "text", text: await this.#linked(item.text, made) })
      return made.size === 0 ? generation : { ...generation, items, made: [...new Set([...generation.made ?? [], ...[...made.values()].map(String)])] }
    } catch (error) {
      return { ...generation, finishReason: "limit", limit: errorMessage(error), cause: ABSENT_PAGE_CAUSE }
    }
  }

  async #linked(text: string, made: Map<string, Address>): Promise<string> {
    const quoted = [...text.matchAll(CODE)].map(match => [match.index, match.index + match[0].length] as const)
    let result = "", from = 0
    for (const match of text.matchAll(LINK)) {
      const path = workspacePath(match[2]!)
      if (path === undefined || quoted.some(([start, end]) => match.index >= start && match.index < end)) continue
      // A screen is titled by its link, so one page under two names is two screens; a file's bytes have one address.
      const page = PAGE.test(path), key = page ? `${path}\n${match[1]!}` : path
      if (!made.has(key)) {
        try { made.set(key, page ? await this.screen(path, match[1]!) : await this.file(path)) } catch (error) {
          throw new Error(`the link ${match[0]} names ${page ? "no page that can be published" : "no file that can be opened"}, so nothing of these words was said and the person would open nothing: ${errorMessage(error)}. A link to a workspace path opens what stands there, ${page ? "a page published by the link that names its HTML file" : "a file by the link that names it"}: write the file first or name the path where it stands, and write a web address whole, with its https://`)
        }
      }
      result += `${text.slice(from, match.index)}[${match[1]!}](${page ? "screen:" : ""}${reference(made.get(key)!)})`
      from = match.index + match[0].length
    }
    return result + text.slice(from)
  }
}
