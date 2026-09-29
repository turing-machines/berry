# Pinned A2UI schema sources

The three JSON files are unmodified upstream A2UI v0.9.1 schemas,
retrieved on 2026-09-29 from commit
`a75c8b09a84a93dc83e313767869ad15a12d2cec` of
[a2ui-project/a2ui](https://github.com/a2ui-project/a2ui).
`LICENSE` is the upstream Apache-2.0 license. Their upstream `$id` values
still use `v0_9`; do not rewrite these identifiers when updating provenance.

| File / original | SHA-256 |
|---|---|
| [common_types.json](https://github.com/a2ui-project/a2ui/blob/a75c8b09a84a93dc83e313767869ad15a12d2cec/specification/v0_9_1/json/common_types.json) | `ac79788e95e5bdf0a39808953593a53c1bc9fcdcdb55480f4610613c6591e94c` |
| [server_to_client.json](https://github.com/a2ui-project/a2ui/blob/a75c8b09a84a93dc83e313767869ad15a12d2cec/specification/v0_9_1/json/server_to_client.json) | `ed1ee11b4f1e94dd08ebe0d57bedb436cb452cc546d26cae407858ae477af288` |
| [client_to_server.json](https://github.com/a2ui-project/a2ui/blob/a75c8b09a84a93dc83e313767869ad15a12d2cec/specification/v0_9_1/json/client_to_server.json) | `f049f8a554296a603cd3c1cef37dd6811006dc90e3ff52ce845d1674cd00a6b7` |

Berry's separately authored `../catalog.ts` supplies the catalog schema reference.
The official envelopes accept `v0.9` and `v0.9.1`; Berry emits `v0.9.1` actions.
The adapter does not advertise the upstream Basic Catalog. See `../README.md`
for the finite packaged-document profile and its verification limits.
