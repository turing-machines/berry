import {createHash} from 'node:crypto'
import {constants} from 'node:buffer'
import {componentDescriptor} from '../descriptor.ts'
import {Component} from '../../machine/component.ts'
import type {ComponentContribution} from '../contracts.ts'
import type {ComponentHost} from '../host.ts'
import type {ComponentRecord} from '../../machine/components.ts'
import type {Binding} from '../../machine/control/step.ts'
import {validateInput, type Schema, type ToolDefinition} from '../../machine/control/tool-definition.ts'
import {address, type Json} from '../../machine/memory/value.ts'
import {Refusal, workspacePath} from '../../adapters/workspace/workspace.ts'
import {encodeImage, imageFormats, type ImageEncoding} from '../../adapters/images/image.ts'

// Bump when conversion behavior changes; it is part of the Tool identity.
const implementation = 'images-v1'
const integer = (description: string, minimum = 1): Schema => ({type: 'integer', minimum, maximum: 16384, description})
const definition: ToolDefinition = {name: '', description: 'Write a converted copy of a workspace image: resize it to fit inside a width and height, change its format, compress it, crop a region or rotate it. The source stays as it is; output must be a new path. For a web page, write JPEG or WebP at the size the page shows it.',
  input: {type: 'object', properties: {
    path: {...workspacePath, description: 'The source image in the workspace: JPEG, PNG, WebP, GIF, AVIF, TIFF or HEIF.'},
    output: {...workspacePath, description: 'A new workspace path for the result; existing files are not replaced.'},
    format: {type: 'string', enum: Object.keys(imageFormats), description: 'Format of the result.'},
    maxWidth: integer('Largest width of the result in pixels; the image is never enlarged.'),
    maxHeight: integer('Largest height of the result in pixels; the image is never enlarged.'),
    quality: {type: 'integer', minimum: 1, maximum: 100, description: 'Encoding quality for JPEG, WebP and AVIF, default 82.'},
    rotate: {type: 'number', minimum: -360, maximum: 360, description: 'Clockwise rotation in degrees, after the camera orientation is applied.'},
    crop: {type: 'object', description: 'A region in pixels of the oriented and rotated image, kept before resizing.',
      properties: {left: integer('Left edge.', 0), top: integer('Top edge.', 0), width: integer('Width.'), height: integer('Height.')},
      required: ['left', 'top', 'width', 'height'], additionalProperties: false},
  }, required: ['path', 'output', 'format'], additionalProperties: false},
  output: {type: 'object'}}

// Image work for agents and people, through the machine's one image owner.
export class ImagesComponent extends Component<ComponentContribution> {
  static readonly package = componentDescriptor(new URL('./package.yaml', import.meta.url))
  readonly #host: ComponentHost
  constructor(host: ComponentHost, record: ComponentRecord) {
    super(record.id)
    this.#host = host
  }
  async start(): Promise<ComponentContribution> {
    const workspace = this.#host.workspace
    if (!workspace) return {bindings: []}
    const name = this.id + '.convert'
    const tool: ToolDefinition = {...definition, name, description: `${definition.description} ${workspace.pathDescription}`}
    const binding: Binding = {id: name, version: address({implementation, id: this.id, workspace: workspace.version, definition: tool as unknown as Json}), tool: {definition: tool,
      execute: async (args, call) => {
        validateInput(tool, args)
        const input = args as Readonly<{path: string; output: string} & ImageEncoding>
        try {
          // The encoder decodes from memory, so a source is bounded by what one buffer holds.
          const source = await workspace.bytes(input.path, call.signal, constants.MAX_LENGTH - 1)
          let image
          try {
            image = await encodeImage(source.content, {format: input.format, ...(input.maxWidth === undefined ? {} : {maxWidth: input.maxWidth}),
              ...(input.maxHeight === undefined ? {} : {maxHeight: input.maxHeight}), ...(input.quality === undefined ? {} : {quality: input.quality}),
              ...(input.rotate === undefined ? {} : {rotate: input.rotate}), ...(input.crop === undefined ? {} : {crop: input.crop})})
          } catch (error) {return {isError: true, content: `The image could not be converted: ${error instanceof Error ? error.message : String(error)}`}}
          call.signal.throwIfAborted()
          const sha256 = 'sha256:' + createHash('sha256').update(image.bytes).digest('hex')
          await workspace.restoreFile(input.output, (async function* () {yield image.bytes})(), {bytes: image.bytes.length, sha256}, call.signal)
          return {isError: false, content: {path: input.output, version: sha256, mediaType: image.mediaType, width: image.width, height: image.height,
            bytes: image.bytes.length, source: {path: input.path, version: source.version, bytes: source.bytes}} as Json}
        } catch (error) {
          if (error instanceof Refusal) return {isError: true, content: error.message}
          throw error
        }
      }}}
    return {bindings: [binding]}
  }
}
