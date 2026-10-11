import {test} from 'node:test'
import assert from 'node:assert/strict'
import {team,calculate} from '../evals/fixtures/routing-team.ts'

test('ten independent worker capabilities produce the declared edge-case results',()=>{
  assert.equal(new Set(team.map(item=>item.name)).size,10)
  assert.equal(new Set(team.map(item=>item.description)).size,10)
  for(const item of team)assert.deepEqual(calculate(item.name,item.revised),item.expected,item.name)
  assert.throws(()=>calculate('csv','"unfinished'),/Unclosed/)
  assert.throws(()=>calculate('dependencies',{a:['b'],b:['a']}),/cycle/)
})
