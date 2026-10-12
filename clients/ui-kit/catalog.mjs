import {z} from 'zod'
import {shadcnComponentDefinitions} from '@json-render/shadcn/catalog'

export const catalogId='urn:berry:json-render:shadcn:1'
export const componentDefinitions={...shadcnComponentDefinitions,
  AgentPermissions:{description:"Let the user change Tool access for this conversation directly in its feed. Use exact capability IDs observed in machine.catalog.read as suggestedTools and a short reason tied to the task. Suggestions never grant access or preselect new permissions. Berry displays the actual agent, available Tools and current grants; only the user can confirm a change. The same conversation retains its context; a running response finishes before the new permissions apply. Provider login and machine availability remain separate. No instance ID or permission action binding is needed.",
    props:z.object({reason:z.string().min(1).max(2048),suggestedTools:z.array(z.string().min(1).max(1024)).max(32)}),slots:[],events:[]},
  ReferenceChip:{description:'Open existing work or an attachment in Berry. Use kind:instance for an exact public instance ID, kind:execution for an exact admitted child execution ID, or kind:file with a standard media part: a retained file, a direct HTTPS URL, or inline base64. Copy the part from an observed result; never invent references, URLs or MIME types. A URL is remote media, not a saved file. Opening uses the shared attachment viewer and starts no agent or generation. Title and detail describe the reference at the time of this message; they are not live status.',
    props:z.object({title:z.string().min(1).max(256),detail:z.string().max(65536),reference:z.discriminatedUnion('kind',[
      z.object({kind:z.literal('instance'),id:z.string().min(1).max(512).regex(/^[A-Za-z0-9._:/-]+$/)}).strict(),
      z.object({kind:z.literal('execution'),id:z.string().min(1).max(512).regex(/^[A-Za-z0-9._:/-]+$/)}).strict(),
      z.object({kind:z.literal('file'),part:z.union([
        z.object({file:z.object({$ref:z.string().regex(/^sha256:[a-f0-9]{64}$/)}).strict(),
          mediaType:z.string().min(1).max(256),filename:z.string().min(1).max(255),bytes:z.number().int().nonnegative()}).strict(),
        z.object({url:z.string().url().regex(/^https:\/\//),mediaType:z.string().min(1).max(256),filename:z.string().min(1).max(255).optional()}).strict(),
        z.object({raw:z.string(),mediaType:z.string().min(1).max(256),filename:z.string().min(1).max(255).optional()}).strict(),
      ])}).strict(),
    ])}),slots:[],events:[]}}
export const bindingSchema={type:'object',properties:{$state:{type:'string',pattern:'^/'},$bindState:{type:'string',pattern:'^/'}},minProperties:1,maxProperties:1,additionalProperties:false}

export function describeCatalog() {
  const components=Object.fromEntries(Object.entries(componentDefinitions).map(([name,definition])=>{
    const props=z.object(Object.fromEntries(Object.entries(definition.props.shape).map(([name,field])=>[name,field.isNullable() ? field.optional() : field]))).strict()
    const schema=z.toJSONSchema(props)
    delete schema.$schema
    return [name,{description:definition.description,slots:definition.slots ?? [],events:definition.events ?? [],
      schema:{...schema,properties:Object.fromEntries(Object.entries(schema.properties).map(([name,value])=>[name,{anyOf:[value,bindingSchema]}]))}}]
  }))
  return {id:catalogId,title:'shadcn/ui for json-render',upstream:'@json-render/shadcn@0.21.0',components}
}
