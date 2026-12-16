import type {ContentBlock} from '@agentclientprotocol/sdk'
import schema from '@agentclientprotocol/sdk/schema/schema.json' with {type: 'json'}
import {validateBase64} from '../../utils/base64.ts'
import {MediaType} from '../../utils/media-type.ts'
import {documentValidator} from '../../utils/schema-document.ts'

const validate = documentValidator(JSON.stringify({$schema: schema.$schema, $defs: schema.$defs,
  type: 'array', minItems: 1, maxItems: 128, items: {$ref: '#/$defs/ContentBlock'}}))

// A borrowed link conveys a URL, not authority to a host path or credentials.
export function readPrompt(input: unknown): ContentBlock[] {
  const invalid = validate(input)
  if (invalid) throw new Error('Invalid ACP prompt: ' + invalid)
  const blocks = input as ContentBlock[]
  for (const block of blocks) {
    if (block.type === 'image' || block.type === 'audio') {
      validateBase64(block.data)
      if (new MediaType(block.mimeType).type !== block.type) throw new Error('ACP content MIME does not match its native kind')
    } else if (block.type === 'resource') {
      if ('blob' in block.resource) validateBase64(block.resource.blob)
      if (block.resource.mimeType) new MediaType(block.resource.mimeType)
    } else if (block.type === 'resource_link') {
      const url = new URL(block.uri)
      if (url.protocol !== 'https:' || url.username || url.password) throw new Error('ACP resource links require HTTPS without credentials')
      if (block.mimeType) new MediaType(block.mimeType)
    }
  }
  return blocks
}
