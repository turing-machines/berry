# Hugging Face TEI

`berry/tei@1` is an optional model-provider component for an independently managed
[Text Embeddings Inference](https://huggingface.co/docs/text-embeddings-inference/index)
server. It supplies one finite `EmbeddingResource` per installed connection.
Install several instances for independent endpoints/accounts. Models come from
the saved component configuration, not a TypeScript or global catalog.

The connector owns access only. It downloads no weights, starts no process and
does not stop the server on removal. Owned deployments use the existing Services
and concrete process/container drivers under an explicit deployment package.
The abstract Component and ModelResource contracts remain unchanged.

## Configuration

Select `berry/tei@1` through ordinary component management or a new machine's
flat `packages` configuration. This template is intentionally incomplete: replace
the model/build hashes and pipeline identity with your pinned deployment values.
It is not a preconfigured public model or a command to modify the legacy server.

```yaml
packages:
  - package: berry/tei@1
    id: embeddings
    config:
      url: http://127.0.0.1:8600
      # Optional custody name authorized for model:embeddings, never a key value.
      # secret: TEI_ACCESS
      model:
        id: YOUR_HUB_MODEL_ID
        revision: YOUR_EXACT_MODEL_SHA
        runtime_version: YOUR_TEI_VERSION
        runtime_revision: YOUR_TEI_BUILD_SHA
        dtype: float32
        pooling: mean
        dimensions: 1024
        pipeline_revision: YOUR_IMMUTABLE_DEPLOYMENT_CONFIGURATION_REVISION
        query_prefix: ""
        document_prefix: ""
        max_inputs: 8
        max_input_bytes: 65536
permissions: [embeddings-embedding]
```

Use the correct purpose prefixes and pooling for your actual model. Model/build
revisions must be exact 40- or 64-character hexadecimal values. The pipeline
revision must identify tokenizer/weights, prompts, dense projection, runtime
image/configuration and any other transformation not exposed by `/info`.
Deploy with automatic truncation disabled; the connector refuses `auto_truncate`
unless it is explicitly false. Local HTTP is restricted to loopback; remote
endpoints require HTTPS. Redirects are refused. Only selected credential headers
reach the endpoint; ambient OpenAI settings supply no access authority.

`url` is the service base URL and may include a gateway mount such as
`https://models.lan/team/embeddings`. Both `/info` and `/v1/embeddings` stay below
that mount. Changing the route changes access identity, while an unchanged
declared model pipeline retains its vector-space identity. No discovery or
redirect can switch routes. Removing this integration releases its access;
even a loopback server remains independently operated.

## Use and compatibility

Read the selected descriptor's `embedding.space`. For a new index, retain that
space with its source references and vectors. For a later query, supply the
space already retained with the index:

```json
{"space":"<retained descriptor space>","purpose":"query","texts":["Find the relevant note"]}
```

The callable is `<installation>-embedding`. Success returns `space`, `purpose`,
`vectors` in original input order, `observation: {info, response}` and provider
`usage`. Document/query preprocessing is explicit and contributes to space
identity. Space mismatch, empty input or declared input limits refuse before
Usage and network access. No automatic segmentation, normalization, truncation,
fallback or retry occurs. Output normalization is checked against TEI's declared
L2 profile; raw observations survive invalid results.

The official OpenAI SDK implements `/v1/embeddings` with explicit float output,
zero retries and a 35-second request timeout. Output is bounded to one million
vector values and 64 MiB of response bytes; `/info` is bounded to 64 KiB. There is
no automatic recovery of a lost inference response. Component close fences new
requests and aborts its in-flight transport; it does not prove remote termination.

`/info` and inference are separate operations. Their observations do not attest
unchanged hidden settings or atomic server identity. Use a homogeneous endpoint
whose pinned deployment you control. This profile does not claim secure remote
attestation, equivalence across arbitrary providers or compatibility with vectors
previously produced by the legacy adapter. A changed pipeline requires an
explicit index migration. Equal dimensions are insufficient.

TEI publishes counters, not your electricity cost or reseller invoice. This
component declares no tariff; Usage retains successful work as unpriced. With a
spending threshold configured, existing unknown-cost policy may stop later work.
The common finite embedding contract also supports declared input-token tariffs
for suppliers that actually provide them, without inventing output-token counts.

See [the study](../../docs/EMBEDDING_INFRASTRUCTURE_RESEARCH_2026_10_07.md),
[Model Catalog](../../docs/MODEL_CATALOG.md#finite-embeddings) and
[the acceptance record](../../docs/CAPABILITY_COMPOSITION.md#30-finite-embeddings-and-tei).
Controlled witnesses prove SDK/contract/lifecycle behavior, not model quality.
