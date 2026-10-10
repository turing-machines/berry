import {z} from 'zod'
import {shadcnComponentDefinitions} from '@json-render/shadcn/catalog'

export const catalogId='urn:berry:json-render:shadcn:1'
export const componentDefinitions={...shadcnComponentDefinitions,
  ReferenceChip:{description:'Open existing work or a retained file in Berry. Use the exact instance ID from a delegation receipt or observed machine work, or an explicit retained file part. This is navigation, never a Tool call or permission to start work. Title and detail describe the reference at the time of this message; they are not live status.',
    props:z.object({title:z.string().min(1).max(256),detail:z.string().max(1024),reference:z.discriminatedUnion('kind',[
      z.object({kind:z.literal('instance'),id:z.string().min(1).max(512).regex(/^[A-Za-z0-9._:/-]+$/)}).strict(),
      z.object({kind:z.literal('file'),part:z.object({file:z.object({$ref:z.string().regex(/^sha256:[a-f0-9]{64}$/)}).strict(),
        mediaType:z.string().min(1).max(256),filename:z.string().min(1).max(255),bytes:z.number().int().nonnegative()}).strict()}).strict(),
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
