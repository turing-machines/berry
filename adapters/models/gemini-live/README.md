# Gemini Live

The local placement reads the `conversation` profile, selects its credential
and supplies a Live resource. The resource binds one admitted invocation to
the original duplex audio call. The published binding includes the selected
access identity and profile limits. [Local models](../../../host/local-models.ts) · [Profile reader](catalog.ts) · [Binding](resource.ts)

## Conversation lifetime

The caller supplies instructions, a lent audio call and a finite capture duration.
The profile bounds capture, responses, output samples and tokens. The adapter
starts a provider connection, forwards audio and reports transcript, interruption
and tool proposals to the composition. Tool results must match an outstanding
proposal. The calling composition owns tool execution. [Catalog](models.yaml) ·
[Conversation](conversation.ts)

The adapter retains provider observations in Content and keeps resumption
credentials out of the retained payload. An announced connection retirement
can use an observed checkpoint under the original access. Unexpected loss
leaves the outcome uncertain. Release stops the live use and joins its work.
[Conversation](conversation.ts) · [SDK connection](connection.ts) ·
[Cancellation witness](connection.test.ts)

The adapter emits the provider’s `live.usage` observations for the selected provider account.
