import {test} from 'node:test'
import assert from 'node:assert/strict'
import {presentInput} from '../adapters/models/input.ts'

test('described model input preserves typed leaves, paths, escaping and empty values',()=>{
  const input={topic:'A\nB',facts:['one', ''],empty:[],value:null,count:2,enabled:false}
  const schema={type:'object' as const,properties:{topic:{type:'string' as const,description:'Topic'},facts:{type:'array' as const,items:{type:'string' as const},description:'Evidence'}}}
  const rendered=presentInput(input,schema)
  assert.equal(rendered,'$: object\n$["topic"] "Topic": "A\\nB"\n$["facts"] "Evidence": array\n$["facts"][0]: "one"\n$["facts"][1]: ""\n$["empty"]: []\n$["value"]: null\n$["count"]: 2\n$["enabled"]: false')
  assert.equal(presentInput(input,{}),input)
  assert.equal(input.topic,'A\nB')
})
test('input presentation never flattens media or conceals invalid nested attachments',()=>{
  const media={parts:[{mediaType:'image/png',raw:'AQ=='}]}
  assert.equal(presentInput(media,{description:'Picture'}),media)
  assert.throws(()=>presentInput({picture:media.parts[0]!},{description:'Picture'}),/outside the model content envelope/)
})
// A calorie estimator received its photo as a base64 string and spent minutes
// and 65,536 output tokens guessing at letters; it never saw the picture.
test('routine input refuses encoded bytes carried as text but keeps native media and short data',()=>{
  const raw=Buffer.from(Array.from({length:12000},(_,index)=>index*7%256)).toString('base64')
  assert.throws(()=>presentInput({note:'lunch',photo:raw}),/\$\["photo"\] carries \d+ characters of base64-encoded data as text.*input_modalities \[text, image\]/)
  assert.throws(()=>presentInput({parts:[{text:raw}]}),/\$\.parts\[0\]\.text carries/)
  const media={parts:[{text:'What food is this?'},{mediaType:'image/jpeg',raw}]}
  assert.equal(presentInput(media,{description:'Photo'}),media)
  const page={html:`<img src="data:image/png;base64,${Buffer.from('a small icon').toString('base64')}">`}
  assert.equal(presentInput(page),page)
})
