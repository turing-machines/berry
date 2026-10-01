import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildComposition, readComposition} from '../native/build.ts'
import {importBundle} from '../machine/memory/bundle.ts'
import {parseSource} from '../native/parse.ts'
import {continuation} from '../native/links.ts'
import {parseYaml} from '../utils/yaml.ts'

const guide={path:'guide.md',content:'---\nname: ui.guide\ndescription: Shared instructions\n---\nExact source.'}
const code=(fields:string)=>({path:'main.md',content:`---\nname: main\ndescription: Reference witness\nlanguage: javascript\n${fields}\n---\nexport default input => input`})
function built(fields:string,extra=[guide]){
  const bundle=buildComposition([code(fields),...extra],'main')
  const graph=importBundle(bundle), composition=readComposition(ref=>graph.memory.get(ref),graph.root)
  return {graph,composition,source:composition.routines.find(item=>item.definition.name==='main')!,
    guide:[...composition.sources].find(([,item])=>item.source.definition.name==='ui.guide')?.[0]}
}

test('declared namespaces survive Markdown relocation across content and callable references',()=>{
  const worker={path:'workers/run.md',content:`---
name: workers.run
description: Return the original value.
language: javascript
---
export default input => input`}
  const main={path:'patterns/main.md',content:`---
name: patterns.main
description: Read one guide and delegate through explicit names.
model:
  select:
    operation: generation
tools:
  - workers.run
output:
  const: !ref patterns.react
next: workers.run
---
{{patterns.react}}
Read [[patterns.react]].`}
  const instruction={path:'patterns/react.md',content:`---
name: patterns.react
description: Observe and act.
---
Use the latest observation.`}
  const sources=[main,worker,instruction]
  const bytes=buildComposition(sources,'patterns.main')
  const moved=buildComposition(sources.map((source,index)=>({...source,path:`reorganized/${index}/source.md`})),'patterns.main')
  assert.deepEqual(moved,bytes,'Markdown paths do not contribute namespace prefixes or definition identities')
  const graph=importBundle(bytes), composition=readComposition(ref=>graph.memory.get(ref),graph.root)
  const source=composition.routines.find(item=>item.definition.name==='patterns.main')!
  assert.ok('model' in source)
  assert.deepEqual(source.tools,['workers.run'])
  assert.equal(source.next,'workers.run')
  const ref=[...composition.sources].find(([,item])=>item.source.definition.name==='patterns.react')![0]
  assert.equal(source.definition.output!.const,ref)
  assert.equal(source.instructions,`Use the latest observation.\nRead patterns.react — Observe and act. (reference: ${ref}).`)
  assert.throws(()=>buildComposition(sources,'reorganized.main'),/Unresolved source reference/)
  assert.throws(()=>buildComposition([...sources,{...instruction,path:'another/react.md'}],'patterns.main'),/Duplicate routine or instruction name/)
  assert.throws(()=>buildComposition([main,worker,{...instruction,content:instruction.content.replace('name: patterns.react','name: react')}],'patterns.main'),
    /Unresolved source reference: patterns.react/,'A matching directory must not invent the qualified name')
})

test('short content names resolve in the declared namespace and fail when globally ambiguous',()=>{
  const instruction=(name:string)=>({path:name.replaceAll('.','/')+'.md',content:`---\nname: ${name}\ndescription: Local instructions.\n---\n${name}`})
  const local=instruction('patterns.react'), other=instruction('other.react')
  const main={path:'unrelated/main.md',content:`---
name: patterns.main
description: Resolve a sibling by its declared namespace.
model:
  select:
    operation: generation
output:
  const: !ref react
---
{{react}}
[[react]]`}
  const graph=importBundle(buildComposition([main,local,other],null,['patterns.main']))
  const source=readComposition(ref=>graph.memory.get(ref),graph.root).exports[0]!
  assert.ok('model' in source)
  const target=graph.memory.get(source.definition.output!.const as string) as any
  assert.equal(target.source.definition.name,'patterns.react')
  assert.match(source.instructions,/^patterns\.react\npatterns\.react /)
  assert.throws(()=>buildComposition([{...main,content:main.content.replace('name: patterns.main','name: main')},local,other],null,['main']),
    /Ambiguous source reference: react/)
  const qualified={...main,content:main.content.replaceAll('!ref react','!ref other.react').replaceAll('{{react}}','{{other.react}}').replaceAll('[[react]]','[[other.react]]')}
  const explicit=importBundle(buildComposition([qualified,local,other],null,['patterns.main']))
  const qualifiedSource=readComposition(ref=>explicit.memory.get(ref),explicit.root).exports[0]!
  assert.ok('model' in qualifiedSource)
  const selected=qualifiedSource.definition.output!.const as string
  assert.equal((explicit.memory.get(selected) as any).source.definition.name,'other.react')
})

test('one tagged-reference mechanism links schemas, nested data and connection expressions',()=>{
  const b=built(`input: {const: !ref ui.guide}
output:
  type: object
  properties:
    from: {enum: [!ref ui.guide]}
    nested: {const: {items: [!ref ui.guide, {target: !ref ui.guide}]}}
next:
  to: load
  input:
    from: !ref ui.guide
    data: {$literal: {nested: [!ref ui.guide]}}`)
  assert.ok(b.guide)
  assert.deepEqual(b.source.definition.input,{const:b.guide})
  assert.deepEqual(b.source.definition.output!.properties!.from!.enum,[b.guide])
  assert.deepEqual(b.source.definition.output!.properties!.nested!.const,{items:[b.guide,{target:b.guide}]})
  assert.deepEqual(continuation(b.source.next!,undefined,null),{name:'load',args:{from:b.guide,data:{nested:[b.guide]}}})
  const entry=[...b.composition.sources.values()].find(item=>item.source.definition.name==='main')!
  assert.deepEqual(entry.references,[{$ref:b.guide}])
  assert.equal(JSON.stringify(b.source).includes('!ref'),false)
})

test('case labels that resemble operators do not change tagged-value lowering',()=>{
  const b=built(`next:
  to: load
  input:
    from:
      select: $.output
      cases:
        $literal: !ref ui.guide
        select: !ref ui.guide`)
  for(const label of ['$literal','select']) assert.deepEqual(continuation(b.source.next!,undefined,label),
    {name:'load',args:{from:b.guide}})
})

test('literal objects and quoted tag-looking strings are not source references',()=>{
  const b=built(`output:
  const:
    $ref: ui.missing
    text: '!ref ui.missing'
    schema: {$ref: '#/$defs/Item'}
next:
  to: load
  input: {$literal: {from: '!ref ui.missing'}}`,[])
  assert.deepEqual(b.source.definition.output!.const,{$ref:'ui.missing',text:'!ref ui.missing',schema:{$ref:'#/$defs/Item'}})
  assert.deepEqual(continuation(b.source.next!,undefined,null),{name:'load',args:{from:'!ref ui.missing'}})
  assert.equal(b.composition.sources.size,1)
  const singleton=built('output: {const: {$ref: ui.missing}}',[])
  assert.deepEqual(singleton.source.definition.output,{const:{$ref:'ui.missing'}})
  assert.equal(singleton.composition.sources.size,1)
  const mixed=built('output: {enum: [ui.guide, "!ref:0", !ref ui.guide]}')
  assert.deepEqual(mixed.source.definition.output!.enum,['ui.guide','!ref:0',mixed.guide])
})

test('missing, cyclic, misplaced and non-scalar tags fail during authoring',()=>{
  for(const fields of [
    'output: {const: !ref ui.missing}',
    'output: {const: !ref main}',
    'output: {const: !ref}',
    'output: {const: !ref " "}',
    'output: {const: !ref [ui.guide]}',
    'output: {const: !ref {name: ui.guide}}',
    'output: {const: !other ui.guide}',
    'tools: [!ref ui.guide]',
    'output: {const: {!ref ui.guide: value}}',
    'next: {to: load, input: {from: {$ref: ui.guide}}}',
  ]) assert.throws(()=>built(fields),fields)
  assert.throws(()=>parseSource(code('output: {const: !ref ui.guide}').content),/compile.*closure/)
  assert.throws(()=>parseYaml('x: !ref ui.guide','Catalog'),/Unresolved tag/)
  assert.throws(()=>built('output: {const: [ &x !ref ui.guide, *x ]}'),/alias/i)
})

test('tagged references use the same scoped names and pinned imports as body references',()=>{
  const library=buildComposition([guide],null,['ui.guide'])
  const bytes=buildComposition([code('output: {const: !ref imported}')],'main',[],[],[
    {name:'imported',export:'ui.guide',bundle:library},
  ])
  const graph=importBundle(bytes), result=readComposition(ref=>graph.memory.get(ref),graph.root)
  const source=result.routines[0]!, ref=source.definition.output!.const as string
  assert.equal((graph.memory.get(ref) as any).source.definition.name,'ui.guide')
  assert.ok([...result.sources.values()].find(item=>item.source.definition.name==='main')!.references.some(item=>item.$ref===ref))
  assert.throws(()=>buildComposition([code('output: {enum: [!ref ui.guide, !ref guide]}'),guide],'main'),/Duplicate enum/,
    'Aliases that resolve to one value must be revalidated before emitting a bundle')
})
