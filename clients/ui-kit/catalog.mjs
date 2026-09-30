import {z} from 'zod'
import {shadcnComponentDefinitions} from '@json-render/shadcn/catalog'

export const catalogId='urn:berry:json-render:shadcn:1'
export const componentDefinitions=shadcnComponentDefinitions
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
