# Berry Memory interoperability contract

This directory pins the byte identity shared by independent Berry
implementations. Runtime behavior is governed by `ARCHITECTURE.md`; this
contract covers only values that cross an implementation boundary.

## Address

An address is the lowercase string `sha256:` followed by 64 hexadecimal
digits. Identity is SHA-256 over a one-byte domain followed by payload:

- Block domain: `0x01`
- Blob domain: `0x00`

## Canonical JSON

Block bytes are UTF-8 JSON with object keys sorted by Unicode code point,
no insignificant whitespace, Unicode scalar strings, and no alternate input
spelling. The numeric domain is finite IEEE-754 binary64; a number is written
as its exact decimal value without an exponent, trailing fractional zeroes,
or negative zero. Decoders re-encode and require byte equality.

## Block envelope

```json
{
  "body": { "...": "one validated Body variant" },
  "parents": ["sha256:..."],
  "provenance": "model | processor | monitor | world | process"
}
```

Identity is derived from the complete canonical envelope. Every address
named by Body also occurs in `parents`; lead parents precede derived
references and duplicates keep their first occurrence.

Run the independent witness with:

```sh
python3 spec/berry.py check spec/kit
```
