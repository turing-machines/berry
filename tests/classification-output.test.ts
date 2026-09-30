import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Ajv} from 'ajv'
import {ClassificationOutput} from '../machine/models/classification-output.ts'
import {validateSchema, validateValue, type Schema} from '../machine/control/tool-definition.ts'
import {readQuestions, type Answer} from '../machine/models/classification.ts'

const choices = (values: Readonly<Record<string, number>>): Answer => ({type:'choice',
  choice:Object.keys(values).sort((a,b)=>values[b]!-values[a]!)[0]!,probabilities:values,confidence:0.8})

test('schema output preserves nested values, exact constants and probabilities without thresholding or rounding',()=>{
  const schema:Schema={type:'object',properties:{
    decision:{type:'object',properties:{accepted:{type:'boolean',description:'Is the candidate accepted?'},
      probability:{type:'number',minimum:0,maximum:1,description:'Does the evidence support the claim?'}},
      required:['accepted','probability'],additionalProperties:false},
    level:{type:'integer',enum:[-5,10,40]},
    fixed:{const:{keep:[true,null,2]}},
  },required:['decision','level','fixed'],additionalProperties:false}
  const plan=new ClassificationOutput(schema)
  assert.deepEqual(Object.keys(plan.questions),['decision.accepted','decision.probability','level'])
  const output=plan.decode({'decision.accepted':choices({'0':0.6,'1':0.4}),
    'decision.probability':{type:'noul',noul:0.43},level:choices({'0':0.1,'1':0.2,'2':0.7})})
  assert.deepEqual(output,{decision:{accepted:false,probability:0.43},level:40,fixed:{keep:[true,null,2]}})
  assert.equal(new Ajv().validate(schema,output),true)
})

test('whole structured alternatives are one correlated decision, and scalar roots need no synthetic wrapper',()=>{
  const plan=new ClassificationOutput({oneOf:[
    {const:{method:'send',args:{channel:'email'}},description:'Send email'},
    {const:{method:'show',args:{format:'html'}},description:'Present HTML'},
  ]})
  assert.equal(Object.keys(plan.questions).length,1)
  assert.deepEqual(plan.decode({'$':choices({'0':0.1,'1':0.9})}),{method:'show',args:{format:'html'}})
  assert.equal(new ClassificationOutput({type:'string',enum:['ready','revise']})
    .decode({'$':choices({ready:0.8,revise:0.2})}),'ready')
  assert.deepEqual(new ClassificationOutput({const:[null,false]}).decode({}),[null,false])
})

test('common const and oneOf validation agrees with an independent JSON Schema validator',()=>{
  const ajv=new Ajv({strict:false})
  for(const schema of [
    {type:'string',oneOf:[{const:'a'},{const:'b'}]},
    {oneOf:[{type:'number',minimum:0},{type:'integer'}]},
    {const:{a:[1,false,null]}},
  ] as Schema[]) {
    validateSchema(schema)
    const expected=ajv.compile(schema)
    for(const value of ['a','b','c',-1,0,1.5,null,false,{a:[1,false,null]},{a:[1,true,null]}]) {
      let valid=true
      try{validateValue(value,schema)}catch{valid=false}
      assert.equal(valid,expected(value),JSON.stringify({schema,value}))
    }
  }
})

test('incompatible schemas fail at preparation and impossible choices never become success',()=>{
  for(const schema of [
    {type:'string'}, {type:'integer',minimum:1,maximum:5}, {type:'array',items:{type:'boolean'}},
    {type:'object',properties:{flag:{type:'boolean'}},additionalProperties:false},
    {type:'object',properties:{flag:{type:'boolean'}},required:['flag']},
    {type:'number',minimum:0,maximum:1}, {oneOf:[{type:'string'},{type:'boolean'}]},
    {type:'string',enum:[1,2]}, {oneOf:[{const:'same'},{const:'same'}]},
  ] as Schema[]) assert.throws(()=>new ClassificationOutput(schema))
  const plan=new ClassificationOutput({type:'string',enum:['a','b']})
  assert.throws(()=>plan.decode({}))
  assert.throws(()=>plan.decode({'$':choices({a:1,b:0}),extra:{type:'noul',noul:1}}))
  assert.throws(()=>plan.decode({'$':{type:'choice',choice:'c',probabilities:{a:0.5,b:0.5},confidence:1}}))
  assert.throws(()=>plan.decode({'$':{type:'noul',noul:1}}))
})

test('schema paths keep distinct property identities including escaped separators',()=>{
  const plan=new ClassificationOutput({type:'object',properties:{'a.b':{type:'boolean'},
    a:{type:'object',properties:{b:{type:'boolean'}},required:['b'],additionalProperties:false}},required:['a.b','a'],additionalProperties:false})
  assert.deepEqual(Object.keys(plan.questions),['a.b','a~1b'])
  assert.deepEqual(plan.decode({'a~1b':choices({'0':1,'1':0}),'a.b':choices({'0':0,'1':1})}),{'a.b':false,a:{b:true}})
})

test('empty and escape-like property names remain valid distinct question identities',()=>{
  const plan=new ClassificationOutput({type:'object',properties:{'':{type:'boolean'},'~2':{type:'boolean'}},
    required:['','~2'],additionalProperties:false})
  readQuestions(plan.questions)
  assert.deepEqual(plan.decode({'~2':choices({'0':1,'1':0}),'~02':choices({'0':0,'1':1})}),{'':false,'~2':true})
})
