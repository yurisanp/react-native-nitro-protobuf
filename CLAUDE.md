# CLAUDE.md — react-native-nitro-protobuf

Guidance for AI assistants (and humans) working in this repo. Committed to git so it is available on
any machine that clones the project — not tied to one computer's local config.

## What this is

High-performance Protocol Buffers for React Native via **Nitro Modules** + a single **shared-C++**
implementation of Google's `libprotobuf`. All protobuf serialization runs in the native
`HybridProtobufRegistry` (dynamic descriptor engine: `DescriptorPool` + `DynamicMessage`); the
JS↔message boundary is proto3 canonical JSON; wire bytes are zero-copy `ArrayBuffer`. Ships a codegen
bin (`nitro-protobuf-codegen`), a `.proto` builder DSL (`protoFile`), and **Protofetch**
(`protoFetch`/`protoFetchStream`) for HTTP APIs that return protobuf.

## Core principles (follow these in future work)

### 1. Protobuf parsing stays native — never in a JS layer
Encode/decode happens in native code only. Protofetch fetches bytes (NitroFetch, falling back to
global `fetch`) and hands the raw `ArrayBuffer` straight to the native codec; streaming uses the
native length-delimited `decodeDelimited`. `ts-proto` is used ONLY for type generation + the
proto3-JSON `toJSON`/`fromJSON` mapping. `protobuf.js` is ONLY a dev/test cross-check tool — never a
runtime dependency. When adding transport/streaming features, keep JS to plumbing (URLs, headers,
buffer concat, JSON glue) and route raw bytes to the native registry.

### 2. Verify native changes with the `verify/` harness
On-device iOS/Android builds can't run in the usual dev/CI environment, so native C++ codec logic is
validated by a standalone harness that mirrors the algorithm against the system `libprotobuf` and
cross-checks **byte-for-byte against protobuf.js** (`verify/cross_check.mjs` for single messages,
`verify/delimited_check.mjs` for length-delimited framing, incl. truncated/partial frames). Run with
`npm run verify:native`. Whenever you change `cpp/HybridProtobufRegistry.*` or add a native method,
extend the harness + a protobuf.js cross-check and run it before claiming the change works.

### 3. Packaging & codegen conventions
- Build with **react-native-builder-bob** (CJS + ESM + type defs in `lib/`); `main`/`module`/`types`
  + an `exports` map point there; `prepare: bob build`; `lib/` is gitignored.
- The codegen is a **node-runnable `.mjs` bin** (`scripts/generate.mjs`) — NEVER ts-node/tsx (ts-node
  under Node's ESM loader breaks CI with `ERR_UNKNOWN_FILE_EXTENSION`). Plain node `.mjs` keeps the bin
  publishable.
- `ts-proto` is a runtime **dependency** so codegen works out of the box; resolve its protoc plugin
  robustly (local `.bin` shim first, then `ts-proto/package.json`) for Windows + hoisting.
- The codegen `--out` directory is **free/configurable** (not bound to `src/gen`) — the library only
  imports the generated files.
- Use cross-platform scripts (e.g. `node fs.rmSync`, not `rm -rf`).

### 4. CI covers Linux AND Windows
The `test` and `codegen` jobs run on a `[ubuntu-latest, windows-latest]` matrix; `native-verify` is
Linux-only (needs g++/libprotobuf). Keep this matrix when touching CI.

### 5. Bilingual docs
Docs are maintained in `README.md` (English) and `README.pt-BR.md` (Brazilian Portuguese) with a
language switcher. Mirror any documentation change across both. The maintainer often writes in pt-BR —
reply in pt-BR when addressed in Portuguese.

## General coding defaults

- No comments unless the WHY is non-obvious. No backwards-compat shims for removed code.
- Don't introduce abstractions, error handling, or deps beyond what the task needs.
- Prove changes work before declaring done (tests / harness / typecheck).

## Related docs

- Backend contract: [docs/api-sync-laravel.pt-BR.md](docs/api-sync-laravel.pt-BR.md) — how to build a
  Laravel 12 / PHP 8.2 / MSSQL API that serves protobuf to this package for non-delta full syncs
  (~2M rows): length-delimited streaming, constant-memory MSSQL cursor, resumable keyset pagination,
  snapshots, infra. Any change to the streaming wire contract here must stay in sync with that guide.

## State & roadmap

- **v0.1.0** released 2026-06-10 (GitHub release under `yurisanp`). npm publish still pending.
- Roadmap: gRPC/streaming, structured fast-path (skip JSON for hot messages), protobuf conformance
  test runner wired to the native codec.
