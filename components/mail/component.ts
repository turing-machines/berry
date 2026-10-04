import {Component} from '../../machine/component.ts'
import type {ComponentContribution, BindingContext, BoundComponent} from '../contracts.ts'
import type {MailProvider} from './provider.ts'
import {Mail} from './mail.ts'

// Provider implementations supply mailboxes. Admission, queues, cursor retention
// and uncertain-send semantics are shared once at this family boundary.
export abstract class MailComponent extends Component<ComponentContribution> {
  protected abstract readonly mailboxes: readonly MailProvider[]
  start(): ComponentContribution {
    if (new Set(this.mailboxes.map(box => box.configuration.id)).size !== this.mailboxes.length) throw new Error('Mailboxes require unique IDs')
    return {bind: this.bind.bind(this)}
  }
  bind(access: BindingContext): {value: BoundComponent; close(): Promise<void>} {
    const mail = new Mail(access, this.mailboxes)
    return {value: {bindings: [mail.binding], scope: mail.scope.bind(mail)}, close: mail.close.bind(mail)}
  }
  override async close(): Promise<void> {
    const results = await Promise.allSettled(this.mailboxes.map(box => box.close()))
    const errors = results.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
    if (errors.length) throw new AggregateError(errors, 'Mail provider cleanup is unconfirmed')
  }
}
