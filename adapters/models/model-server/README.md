# Model server adapter

Berry can lend a routine a transcription binding backed by an existing HTTP
model server. The local placement selects the endpoint and credential. The server
operator owns its process, model artifacts, capacity and availability. [Local models](../../../host/local-models.ts) · [Host architecture](../../../host/README.md)

## Connect to an existing server

Select `BERRY_TRANSCRIPTION=model-server` and set `BERRY_MODEL_SERVER` to a
JSON object like the following. Replace the URL and revision with those of the
provisioned server. The `secret` field names an operator credential for that
destination. [Configuration reader](selection.ts)

```json
{"url":"http://127.0.0.1:8000","model":"speech","revision":"<revision from /v1/models>","secret":"MODEL_KEY"}
```

[Host model selection](../../../host/local-models.ts) · [Adapter implementation](selection.ts)
