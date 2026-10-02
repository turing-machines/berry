import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Ajv2020} from 'ajv/dist/2020.js'
import {buildComposition} from '../native/build.ts'
import {parseSource} from '../native/parse.ts'
import {validateSchema, validateValue, type Schema} from '../machine/control/tool-definition.ts'

test('YAML block, flow and JSON frontmatter compile to identical retained content',()=>{
  const declaration={name:'main',description:'Native format witness',language:'javascript',tools:['lookup',{worker:'async'}],
    input:{type:'object',properties:{ready:{type:'boolean'},note:{type:'string'}},required:['ready']},
    output:{type:'string'},next:{to:'finish',input:{ready:'$.input.ready',draft:'$.output',label:{$literal:'01'}}}}
  const body='export default input => input.note'
  const sources=[JSON.stringify(declaration),`name: main
description: Native format witness
language: javascript
tools:
  - lookup
  - worker: async
input:
  type: object
  properties:
    ready: {type: boolean}
    note: {type: string}
  required: [ready]
output: {type: string}
next:
  to: finish
  input:
    ready: $.input.ready
    draft: $.output
    label: {$literal: '01'}`,`# Comments and collection style do not change identity.
name: main
description: 'Native format witness'
language: javascript
tools: [lookup, {worker: async}]
input: {type: object, properties: {ready: {type: boolean}, note: {type: string}}, required: [ready]}
output: {type: string}
next: {to: finish, input: {ready: $.input.ready, draft: $.output, label: {$literal: "01"}}}`]
    .map(frontmatter=>({path:'main.md',content:`---\n${frontmatter}\n---\n${body}`}))
  const bundle=buildComposition([sources[0]!],'main',[],['lookup','worker','finish'])
  for(const source of sources.slice(1)){
    assert.deepEqual(parseSource(source.content),parseSource(sources[0]!.content))
    assert.deepEqual(buildComposition([source],'main',[],['lookup','worker','finish']),bundle)
  }
})

test('supported schema keywords retain Draft 2020-12 meaning across typed boundaries',()=>{
  const ajv=new Ajv2020({strict:false,allErrors:true})
  const schemas:Schema[]=[{}, {type:'null'}, {type:'boolean'}, {type:'string'},
    {type:'number',minimum:-1,maximum:2}, {type:'integer',minimum:0},
    {type:'array',items:{oneOf:[{type:'string'},{type:'integer'}]}},
    {type:'array',items:{},minItems:1,maxItems:2},
    {type:'array',items:{type:'integer'},minItems:2,maxItems:2},
    {type:'array',items:{},maxItems:0},
    {type:'object',properties:{x:{enum:[1,null]},y:{const:'yes'}},required:['x'],additionalProperties:false},
    {type:'object',required:['unlisted']},
    {type:'object',properties:{x:{type:'integer'}}},
    {oneOf:[{type:'number'},{type:'integer'}]},
    {const:{nested:[true,null,3]}},
  ]
  const values=[null,true,false,'yes',1,1.5,2,3,-2,'01',[],[1,'a'],[null],[1,2],[1,2,3],{},
    {x:null},{x:1,y:'yes'},{x:1,y:'no'},{x:2},{unlisted:true},{x:1,extra:false},{nested:[true,null,3]}]
  for(const schema of schemas){
    validateSchema(schema)
    const standard=ajv.compile(schema)
    for(const value of values){
      let valid=true
      try{validateValue(value,schema)}catch{valid=false}
      assert.equal(valid,standard(value),JSON.stringify({schema,value}))
    }
  }
})
