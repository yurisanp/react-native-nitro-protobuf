# Changelog

All notable changes to this project are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-06-10

Initial release.

### Added

- **Native protobuf codec** — a single shared-C++ `HybridProtobufRegistry` (Nitro HybridObject)
  wrapping Google's `libprotobuf` with a dynamic descriptor engine (`DescriptorPool` +
  `DynamicMessage`). Encode/decode via the proto3 canonical JSON boundary, zero-copy `ArrayBuffer`
  wire bytes, and off-JS-thread `encodeAsync`/`decodeAsync`.
- **Typed JS API** — `createMessageType`, `loadDescriptorSet`, `loadDescriptorBundle`,
  `hasMessageType`, `getRegistry`, and `base64ToArrayBuffer`.
- **Codegen** — the `nitro-protobuf-codegen` bin (protoc + ts-proto) emitting strongly-typed message
  objects and a base64-inlined descriptor set (`bundle.ts`); the output directory is configurable.
- **`.proto` authoring DSL** — `protoFile(...)` fluent builder with early validation.
- **Protofetch** — `protoFetch` / `protoFetchStream` call HTTP endpoints that return protobuf and
  decode them natively (no protobuf.js), with optional NitroFetch transport and a global-fetch
  fallback; `createProtoFetchClient` adds base URL, default headers, retry/backoff, timeout, and an
  async auth hook. Streaming uses length-delimited framing split natively (`decodeDelimited`).
- **Packaging** — published via react-native-builder-bob (CommonJS + ESM + type defs); ships native
  sources, Nitro autolinking, podspec, and CMake build.
- **Docs** — English and Brazilian Portuguese READMEs, including a guide for adding to an existing
  React Native app.
- **Verification & CI** — Jest suite plus a standalone C++ harness that cross-checks the native codec
  (single-message and length-delimited) against protobuf.js byte-for-byte. CI runs typecheck, tests,
  build, and the codegen pipeline on Linux and Windows.

[0.1.0]: https://github.com/yurisanp/react-native-nitro-protobuf/releases/tag/v0.1.0
