# Retained Files

Distribution package `berry/retained-files@2`, installed as `files`, has one
implementation with three independently granted operations. Each consumer needs its explicit
Tool grants; discovery alone grants nothing.
It supplies generic workspace file operations through existing Content/History.
Selecting it does not change Computer, start a process, grant any agent access,
or select it in an existing machine. Add the required Tool names to the saved
host ceiling and to each consuming composition's explicit permissions.

```yaml
packages:
  berry/retained-files:
    version: "2"
permissions: [files.retain, files.read, files.export]
```

- `files.retain({path, mediaType, filename})` captures a regular workspace file
  up to 8 GiB. The result contains `file: {$ref}`, `bytes`, `sha256`, MIME type
  and filename. Source mutation, cancellation and incomplete capture refuse
  publication of a complete manifest.
- `files.export({file, path, version?})` streams to an absent workspace path,
  creating its parents. Complete size and digest verification precede publication.
  Replacing a file of any size requires its exact current version, the sha256
  a read, write or `files.retain` of that file reports; the version is streamed
  before staging and the file must be unchanged at publication.
- `files.read({file, encoding?, offset?, length?})` reads the same captured
  Content as strict UTF-8 (`utf8`, default), `hex` or `base64`, without exporting
  it or running a process. Length defaults to 4096 bytes and clips at EOF.
  UTF-8 and hex reads are capped at 65536 bytes; base64 at 1 MiB. Length 0 returns
  metadata only. Encoded bytes use the single `data` field. A split or invalid
  UTF-8 sequence refuses rather than substituting text.
  The result identifies the actual range, next byte offset and whether the whole
  file was read. `sha256` is the original retained byte digest;
  `range.sha256` is computed from the observed bytes. Neither is the manifest's
  reference address. A bounded range is not full-document inspection, OCR or a
  PDF/media parser. Binary formats need an appropriate separately granted Tool.

A native consumer passes the returned `file` object unchanged. A guessed string
is not a scoped Content edge. Export is not an execution grant; applications
choose their own processors, renderers and provider integrations.

The host API supports authenticated upload and streamed download/ranges through
`Api.retainFile` and `Api.file`. Host SDK integrations use the same `retainFile`,
`readFile` and `fileBytes` functions with their existing Content admission/read
dependencies. Neither path automatically sends large media to a model.

Chunks are 1 MiB canonical base64 values in the existing journal. Failed imports
can leave unlinked chunks; reset, retention and storage capacity retain their
existing owners. There is no resumable upload journal or garbage collector.
Package and directory capture limits remain unchanged. The API is ready for
application use; a particular application's upload/download controls and media
review UI are separate presentation work.

Validation: `tests/retained-files.test.ts`, file cases in `tests/server.test.ts`,
and `node scripts/retained-files-stress.ts` (500 MiB, isolated durable evidence
under `node_modules/.cache`). The optional-package witness preserves an existing
Computer Target, preparation and grant ceiling before explicitly granting the
new operations. No user's machine is reconfigured by these tests.
