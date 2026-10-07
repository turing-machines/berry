import {test} from 'node:test'
import assert from 'node:assert/strict'
import {offerReference, resolveOffer, offerUnavailable, componentViewReference, resolveComponentView,
  componentViewUnavailable, publicationUnavailable, serviceUnavailable, siteUnavailable} from '../clients/app/src/presentation.ts'
import {formats as browser} from '../clients/app/src/platform/site-support.ts'
import {formats as native} from '../clients/app/src/platform/site-support.native.ts'
import {connection} from '../clients/shared/connection.ts'
import {Api} from '../clients/shared/api.ts'
import {readComponentViews, readInterfaceOffers} from '../server/presentation.ts'

const offer = {root:'original-preparation', name:'editor', title:'Editor', fallback:'Saved content', format:'html', available:true,
  target:'exact-target', scope:'instance' as const, instanceId:'initial-instance'}

test('an open selection reads changed owner availability and cannot inherit a replacement', () => {
  const selected = offerReference(offer)
  const unavailable = {...offer, title:'Updated title', available:false, reason:'Permission was withdrawn.'}
  const fresh = resolveOffer(readInterfaceOffers([unavailable]), selected)!
  assert.equal(fresh.title, unavailable.title)
  assert.equal(offerUnavailable(fresh,browser,true), unavailable.reason)
  assert.equal(resolveOffer([],selected),undefined)
  for (const changed of [{root:'replacement'}, {target:'other-target'}, {format:'mcp-app'}, {instanceId:'other-instance'}]) {
    assert.equal(resolveOffer(readInterfaceOffers([{...offer,...changed}]),selected),undefined)
  }
  const {scope:_, ...unscoped}=offer
  assert.equal(resolveOffer(readInterfaceOffers([unscoped]),selected),undefined)
  assert.equal(offerUnavailable(resolveOffer([offer],selected)!,browser,true),undefined)
  assert.ok(!('available' in selected) && !('title' in selected), 'A view reference is not a retained declaration')
})

test('another installation with identical content cannot resurrect the removed selection', () => {
  const original = {...offer,selection:{id:'installed',root:'bundle',version:1}}
  const selected = offerReference(original)
  assert.equal(resolveOffer([{...original,selection:{...original.selection,id:'another'}}],selected),undefined)
  assert.equal(resolveOffer([{...original,available:false,selection:{...original.selection,version:2}}],selected)?.available,false)
})

test('client format support narrows the owner without poisoning another optional interface', () => {
  const items = readInterfaceOffers([offer,{...offer,name:'future',format:'future/42'},{...offer,name:'app',format:'mcp-app'}])
  assert.equal(offerUnavailable(items[0]!,native,true),undefined)
  assert.match(offerUnavailable(items[1]!,browser,true)!,/does not support/)
  assert.match(offerUnavailable(items[2]!,native,true)!,/does not support/)
  assert.equal(offerUnavailable(items[2]!,browser,true),undefined)
  assert.match(offerUnavailable({...offer,available:false},browser,true)!,/unavailable/)
  const {instanceId:_, ...unattached}=offer
  assert.match(offerUnavailable(unattached,browser,true)!,/agent instance/)
  assert.equal(publicationUnavailable('input',native,false),undefined, 'Native questions need no loopback site')
  assert.match(publicationUnavailable('html',native,false)!,/machine device/)
})

test('component selection resolves its current declaration and refuses a new revision or profile', () => {
  const view={id:'browser',owner:'installed',revision:'original',profile:'browser',resource:'view',title:'Browser',available:true}
  const selected=componentViewReference(view)
  const changed=resolveComponentView([{...view,available:false,reason:'Removed access'}],selected)!
  assert.equal(componentViewUnavailable(changed),'Removed access')
  for (const replacement of [{revision:'next'},{owner:'other'},{resource:'different'},{profile:'json'}])
    assert.equal(resolveComponentView([{...view,...replacement}],selected),undefined)
  assert.match(componentViewUnavailable({...view,profile:'future'})!,/does not support/)
  assert.equal(resolveComponentView([],selected),undefined)
})

test('ambiguous identities fail rather than choosing whichever declaration arrived first', () => {
  assert.throws(()=>readInterfaceOffers([offer,{...offer,available:false}]),/Duplicate/)
  const view={id:'browser',owner:'installed',revision:'one',profile:'browser',resource:'view',title:'Browser',available:true}
  assert.throws(()=>readComponentViews([view,{...view,resource:'substitute'}]),/Duplicate/)
})

test('remote and tunneled API endpoints never imply access to machine-local interfaces', () => {
  const saved={url:'http://127.0.0.1:1234',token:'controlled-token-at-least-32-characters'}
  assert.equal(new Api(saved,fetch).sameHost,false)
  assert.equal(new Api(connection({...saved,sameHost:true}),fetch).sameHost,true)
  assert.throws(()=>connection({...saved,sameHost:'true'}),/route/)
  for (const url of ['http://127.0.0.1:123/', 'http://127.1/', 'http://2130706433/', 'http://localhost/',
    'http://localhost./', 'http://child.localhost/', 'http://[::1]/', 'http://[::ffff:127.0.0.1]/']) {
    assert.match(siteUnavailable(url,false)!,/machine device/)
    assert.equal(siteUnavailable(url,true),undefined)
  }
  for (const url of ['http://0.0.0.0/', 'http://[::]/', 'javascript:alert(1)', 'file:///private', 'https://user:pass@example.com'])
    assert.ok(siteUnavailable(url,true))
  assert.equal(siteUnavailable('https://interface.example.com/scoped/',false),undefined)
  const service={id:'service',name:'Terminal',driver:'process',desired:'running' as const,status:'running' as const,
    observation:{url:'http://127.0.0.1:1000/scoped/',presentation:'terminal/1',stdout:'Original output'}}
  assert.match(serviceUnavailable(service,false)!,/machine device/)
  assert.equal(serviceUnavailable(service,true),undefined)
  assert.match(serviceUnavailable({...service,status:'unknown'},true)!,/not running/)
  assert.match(serviceUnavailable({...service,observation:{...service.observation,presentation:'future/1'}},true)!,/does not support/)
  assert.equal(service.observation.stdout,'Original output')
})
