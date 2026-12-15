# TypeID specification test vectors

`valid.json` and `invalid.json` are copied unchanged (re-indented only) from the official TypeID
specification, version 0.3.0:

- Source: https://github.com/jetify-com/typeid/tree/23d60e701166f783b9f7175a9114ebfd4bcc22e3/spec
- Copyright Jetify, Inc., licensed under the Apache License 2.0
  (https://github.com/jetify-com/typeid/blob/main/LICENSE)

`src/ids/typeid.test.ts` checks that our implementation encodes and decodes every valid vector
exactly and rejects every invalid one, as the specification asks of implementations.
