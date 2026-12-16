# Hugging Face TEI

A host embedding can supply an existing TEI server to `localRuntime` through its `supplier` option.
Create the supplier with `teiSupplier(id, configuration)`. The configuration names the endpoint, the exact model and server revisions, the embedding pipeline and its limits. The `secret` field selects a custody entry authorized for the endpoint URL. A host that explicitly lends an anonymous endpoint can construct the model with `teiModel` and its own lifetime signal.

The supplier checks the server's `/info` before each inference. A call supplies the declared space, a `query` or `document` purpose, and original texts. The adapter sends the corresponding prefix, validates the order, dimensions and normalization of the vectors and retains observed token usage. Closing the supplier ends its access to the independently managed server.

[Configuration schema](configuration.schema.json)
