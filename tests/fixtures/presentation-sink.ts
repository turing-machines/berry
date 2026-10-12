import type {Binding} from '../../machine/control/step.ts'

// Context/routing witnesses never deliver UI. Keep the dependency explicit and
// fail if a fixture unexpectedly attempts to claim an interface was displayed.
export const unusedPresentation: Binding = {id:"machine.ui.publish",version:'test',
  port:{input:false,output:true,limits:{messages:1,bytes:65536,pending:1}},
  tool:{definition:{name:"machine.ui.publish",description:'Unexpected presentation guard',input:{type:'object'},output:{type:'object'}},
    async execute(){throw new Error('This fixture does not publish UI')}}}
