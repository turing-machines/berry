import {scenario} from '../scenario.ts'
import subject from './routing-team.ts'

export default scenario({...subject,id:'routing-team-preflight',modelMode:'controlled',
  description:'No-inference preflight: ten distinct installed worker agents overlap, cancellation preserves nine peers, and all controlled boundaries retire.',
  run:context=>subject.run({...context,input:{agents:10,budgetUSD:'0.05',preflight:true}}),
  graders:[{id:'team-preflight',version:'1',required:true,async assess(evidence){const result=await evidence.json<any>('preflight')
    return {status:result.agents===10&&result.concurrent===10&&result.peersPreserved===9&&result.modelRequests===0?'pass':'fail',
      explanation:'Ten public worker identities start simultaneously; cancellation remains scoped; no provider request occurs.',evidence:['preflight','concurrent']}}}],
})
