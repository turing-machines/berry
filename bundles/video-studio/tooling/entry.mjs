import {Component, uiContext} from './berry-sdk.mjs'
import {readFile} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {reviewDriver} from './review.mjs'

const digest = value => 'sha256:' + createHash('sha256').update(JSON.stringify(value)).digest('hex')

// Only the solution's presentation. Services owns each opened viewer; this
// component borrows Content without provider, executable or workspace access.
export default class VideoReview extends Component {
  constructor(_host, record) {super(record.id)}
  async start() {
    let content
    const version = digest({entry: await readFile(new URL(import.meta.url), 'utf8'), code: await readFile(new URL('./review.mjs', import.meta.url), 'utf8'), uiContext})
    const review = reviewDriver(this.id, version, () => {
      if (!content) throw new Error('Review Content is not bound')
      return content
    })
    return {drivers: [review], bind: context => {content = context.content; return {value: {bindings: []}}}}
  }
}
