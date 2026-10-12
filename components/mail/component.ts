import {Component} from '../../machine/component.ts'
import type {ComponentContribution, BindingContext, BoundComponent} from '../contracts.ts'
import type {MailResource} from '../../machine/mail.ts'
import {Mail} from './mail.ts'

// Provider implementations supply mailboxes. Admission, queues, cursor retention
// and uncertain-send semantics are shared once at this family boundary.
export abstract class MailComponent extends Component<ComponentContribution> {
  readonly #bindingName: string
  constructor(id: string, bindingName = 'mail') {super(id); this.#bindingName = bindingName}
  abstract readonly resources: readonly MailResource[]
  async start(): Promise<ComponentContribution> {
    if (new Set(this.resources.map(box => box.id)).size !== this.resources.length) throw new Error('Mailboxes require unique IDs')
    return {resources: this.resources, bind: this.bind.bind(this)}
  }
  bind(access: BindingContext): {value: BoundComponent; close(): Promise<void>} {
    const mail = new Mail(access, this.resources, this.#bindingName)
    return {value: {bindings: [mail.binding], scope: mail.scope.bind(mail), bindingFor: mail.bindingFor.bind(mail)}, close: mail.close.bind(mail)}
  }
  override async close(): Promise<void> {
    const results = await Promise.allSettled(this.resources.map(box => box.close()))
    const errors = results.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
    if (errors.length) throw new AggregateError(errors, 'Mail provider cleanup is unconfirmed')
  }
}
