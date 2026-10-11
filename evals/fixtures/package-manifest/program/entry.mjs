import {Component} from './berry-sdk.mjs'
import {value} from './value.mjs'

export default class Reader extends Component {
  constructor(host, record) {
    super(record.id)
    this.label = record.selection.configuration.label
  }
  start() {
    return {bindings: [{id: this.id + '.read', version: '1', tool: {
      definition: {name: this.id + '.read', description: 'Read a retained fixture value'},
      execute: async () => ({isError: false, content: {value, label: this.label}}),
    }}]}
  }
}
