import {test} from 'node:test'
import assert from 'node:assert/strict'
import {SingularPath} from '../utils/json-path.ts'
import {continuation, validateNext} from '../native/links.ts'
import {evaluate, validateValue} from '../native/values.ts'

test('RFC paths preserve root values and distinguish absence from null',()=>{
  for(const value of [null,false,0,'',[],{}]) assert.equal(new SingularPath('$').select(value),value)
  const data={input:null,output:{decision:'accept'}}
  assert.equal(new SingularPath('$.output.decision').select(data),'accept')
  assert.equal(new SingularPath("$['output'][\"decision\"]").select(data),'accept')
  assert.equal(new SingularPath('$.input').select(data),null)
  assert.equal(new SingularPath('$.missing').select(data),undefined)
  assert.equal(new SingularPath('$.input.child').select(data),undefined)
})

test('RFC quoted names retain dots, slashes, escapes and Unicode without normalization',()=>{
  const data={'a.b':{'/':{'~':7}},'':null,"it's":1,'"':2,'\\':3,'\n':4,'🍓':5,'é':6,'e\u0301':8}
  for(const [path,expected] of [
    [String.raw`$['a.b']['/']['~']`,7],[`$['']`,null],
    [String.raw`$['it\'s']`,1],[String.raw`$["\""]`,2],[String.raw`$['\\']`,3],
    [String.raw`$['\n']`,4],[String.raw`$['\uD83C\uDF53']`,5],
    ['$.🍓',5],['$.é',6],[String.raw`$['e\u0301']`,8],
  ] as const) assert.equal(new SingularPath(path).select(data),expected,path)
})

test('name selectors address objects and integer selectors address arrays, including negative indices',()=>{
  const data={items:['a','b'],object:{'0':'zero','-1':'minus'}}
  assert.equal(new SingularPath('$.items[0]').select(data),'a')
  assert.equal(new SingularPath('$.items[-1]').select(data),'b')
  assert.equal(new SingularPath('$.items[-2]').select(data),'a')
  assert.equal(new SingularPath("$.object['0']").select(data),'zero')
  assert.equal(new SingularPath("$.object['-1']").select(data),'minus')
  for(const path of ['$.items[-3]','$.items[2]',"$.items['0']",'$.items.length','$.object[0]',
    '$.items[9007199254740991]','$.items[-9007199254740991]']) assert.equal(new SingularPath(path).select(data),undefined,path)
})

test('selection is limited to owned JSON members and never follows object prototypes',()=>{
  assert.equal(new SingularPath('$.toString').select({}),undefined)
  assert.equal(new SingularPath('$.__proto__').select({}),undefined)
  const value=JSON.parse('{"__proto__":{"constructor":"data"}}')
  assert.equal(new SingularPath('$.__proto__.constructor').select(value),'data')
})

test('malformed and non-singular paths fail before data is available',()=>{
  for(const path of ['/output/decision','output.decision','@.output','$.','$.0','$[01]','$[-0]',
    '$[+1]','$[1.0]',String.raw`$['\x41']`,'$[9007199254740992]','$[-9007199254740992]',
    String.raw`$['\uD800']`,'$.*','$..decision','$[0,1]','$[0:1]','$[?@.ok]','$["a","a"]']) {
    assert.throws(()=>new SingularPath(path),path)
  }
  assert.throws(()=>new SingularPath('$'+'.x'.repeat(257)),/256 segments/)
  assert.throws(()=>new SingularPath('$.'+'x'.repeat(8192)),/8192/)
})

test('native expressions use the same paths for branches and typed projections',()=>{
  const next={select:'$.output.decision',cases:{accept:null,revise:'draft',exhausted:null},
    input:{task:'$.input.task',draft:'$.output.drafts[-1]',metadata:'$.output["a.b"]'}}
  validateNext(next)
  assert.deepEqual(continuation(next,{task:'Write a report'},{decision:'revise',drafts:['old','new'],'a.b':null}),
    {name:'draft',args:{task:'Write a report',draft:'new',metadata:null}})
  assert.equal(continuation(next,undefined,{decision:'accept'}),undefined)
  assert.throws(()=>continuation(next,{}, {decision:'unexpected'}),/offered case/)
  assert.throws(()=>continuation(next,{}, {decision:'revise'}),/Missing connection value/)
  validateValue({literal:{$literal:'$.output'},selected:'$.output'})
  assert.deepEqual(evaluate({literal:{$literal:'$.output'},selected:'$.output'},{output:false}),{literal:'$.output',selected:false})
  assert.throws(()=>validateNext({select:'$.output[*]',cases:{yes:'draft'}}),/singular/)
  assert.throws(()=>validateValue({nested:['/input']}),/JSONPath/)
})
