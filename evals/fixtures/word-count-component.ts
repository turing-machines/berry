import {Component} from '../../machine/component.ts'
import type {ComponentContribution} from '../../components/contracts.ts'
import {WordCount} from './word-count.ts'

// Explicit evaluation supplier. Production composition has no demo registry.
class WordCountFixture extends Component<ComponentContribution> {
  constructor() {super('word-count-fixture')}
  start(): ComponentContribution {
    return {bindings:[{id:'word-count',version:'1',tool:new WordCount()}]}
  }
}

export const wordCountFixture = () => ({component:new WordCountFixture(),targets:['word-count']})
