// Exact public descriptors from f4f19e68, retained only as upgrade input.
// No executable implementation or compatibility alias is registered.
export const resend = {credentials: [{path: ['*', 'secret'], destination: 'mail:https://api.resend.com'}], id: 'mail', revision: '2',
  presentation: {name: 'Berry Resend Mail', description: 'Send mail and receive correspondence using Resend accounts.', publisher: 'Berry', version: '2', family: 'mail'}, dependencies: [], capabilities: ['mail'], defaults: [], configuration: {
  type: 'array' as const, description: 'Configured mailboxes. Secret names refer to credential custody; never enter credential values here.', maxItems: 16,
  items: {type: 'object' as const, properties: {id: {type: 'string' as const}, address: {type: 'string' as const},
    secret: {type: 'string' as const, description: 'Credential custody name authorized for mail:https://api.resend.com.'}}, required: ['id', 'address', 'secret'], additionalProperties: false}}}

export const cloud = {id: 'cloud-mail', revision: '1',
  presentation: {name: 'Berry Account Mail', description: 'Use account-owned Berry mailboxes with independent read and send access for this machine.', publisher: 'Berry', version: '1', family: 'mail'},
  dependencies: [], capabilities: ['{id}.mail'], defaults: {mailboxes: [], profile: ''}, configuration: {
    type: 'object' as const, properties: {
      mailboxes: {type: 'array' as const, maxItems: 16, items: {type: 'string' as const}, description: 'Optional distinct mailbox IDs. Empty selects all mailboxes Cloud currently permits this machine to use.'},
      profile: {type: 'string' as const, description: 'Optional exact sending profile revision. Required when more than one funded profile is available for a mailbox domain.'}},
    required: ['mailboxes', 'profile'], additionalProperties: false}}
