# react-native-nitro-protobuf

**English** · [Português (Brasil)](README.pt-BR.md)

High-performance [Protocol Buffers](https://protobuf.dev) for React Native, powered by
[Nitro Modules](https://nitro.margelo.com) and a **single shared-C++ implementation** of
Google's `libprotobuf`.

Serialization runs natively (not on the JS thread, not in a JS protobuf runtime), wire bytes
cross the bridge as zero-copy `ArrayBuffer`s, and message types stay strongly typed end-to-end.

## Why

A JS-only protobuf stack (`protobuf.js`, `ts-proto`'s runtime) encodes/decodes on the JS thread
and allocates an object graph per call. Moving the codec into one shared-C++ Nitro HybridObject
gives:

- **Native speed** — encode/decode in `libprotobuf`, with `*Async` variants that run off the JS thread.
- **Stability** — one C++ code path on both iOS and Android (no per-platform protobuf drift).
- **Robust data traffic** — binary `ArrayBuffer` in/out (maps to `std::shared_ptr<ArrayBuffer>`),
  never base64 strings.
- **Strong typing** — generated TypeScript interfaces; every call documented.

## Architecture

```
.proto ──protoc──▶ bundle.desc (FileDescriptorSet)  ──┐
       └─ts-proto▶ *.ts (typed proto3-JSON codec)      │ loadDescriptorSet()
                                                        ▼
   createMessageType<T>()  ◀── proto3-JSON string ──▶  HybridProtobufRegistry (shared C++)
   .encode/.decode (ArrayBuffer)                         DescriptorPool + DynamicMessage
                                                         google::protobuf::util::Json*  ⇄  wire
```

- **Codec model:** *dynamic descriptor engine*. The native pool loads a compiled
  `FileDescriptorSet` and encodes/decodes any message in it via `DynamicMessage` + reflection.
- **Object boundary:** the [proto3 canonical JSON mapping](https://protobuf.dev/programming-guides/proto3/#json)
  (an official protobuf standard). ts-proto's generated `toJSON`/`fromJSON` handle the spec edge
  cases (int64→string, bytes→base64, enums by name, well-known types); native handles the binary.
- **Scope:** proto3 + well-known types (Timestamp, Duration, Any, wrappers, …). gRPC/streaming is
  the next milestone (see [Roadmap](#roadmap)).

## Add to an existing React Native app

**Requirements:** React Native 0.75+ with the New Architecture enabled, and
[`react-native-nitro-modules`](https://nitro.margelo.com). For native `fetch` (see
[Protofetch](#protofetch--call-an-api-get-decoded-protobuf-back)), optionally
[`react-native-nitro-fetch`](https://github.com/margelo/react-native-nitro-fetch). Building the
schema also needs `protoc` on your dev machine — works on macOS, Linux and Windows
(`brew install protobuf` · `apt install -y protobuf-compiler` · `winget install protobuf`).

### 1. Install

```sh
npm install react-native-nitro-protobuf react-native-nitro-modules
# optional — Protofetch over the native HTTP stack:
npm install react-native-nitro-fetch
```

### 2. Native setup

- **iOS** (min iOS 13): `cd ios && pod install`. Autolinking registers the `ProtobufRegistry`
  HybridObject and links the `Protobuf-C++` pod.
- **Android** (min SDK 24, New Architecture): nothing to do — autolinking and the bundled
  `CMakeLists.txt` build it. The first build compiles `libprotobuf` from source via CMake
  `FetchContent` (slow once, cached afterwards).

> **No native code changes in your app** — the module autolinks. The full `libprotobuf` (not
> `-lite`) is required by the dynamic descriptor engine and adds ~1 MB to the binary.

### 3. Generate types from your `.proto` files

Put your schemas under e.g. `protos/`, then add a script (a `nitro-protobuf-codegen` bin ships with
the package; `ts-proto` is bundled as a dependency):

```jsonc
// package.json
"scripts": {
  "proto:gen": "nitro-protobuf-codegen --proto_path ./protos --out ./src/gen"
}
```

```sh
npm run proto:gen
```

This writes `<out>/<file>.ts` (typed messages) and `<out>/bundle.ts` (the `FileDescriptorSet`
inlined as base64). Commit the output, or regenerate it in a prebuild step and `.gitignore` it.

> **The output directory is entirely up to you — `src/gen` is just an example.** `--out` accepts any
> path (e.g. `--out ./app/proto`, `--out ./generated`, or even outside `src`). The library has no
> required folder: you only ever `import` the generated files, so put them wherever fits your project.
> Likewise `--proto_path` can point anywhere your `.proto` files live.

### 4. Load the schema once, at startup

Register the descriptor set before any encode/decode — e.g. at the very top of your entry file.
Optionally wire NitroFetch as the default transport in the same place:

```ts
// index.js (before AppRegistry.registerComponent)
import { loadDescriptorBundle, configureProtoFetch } from 'react-native-nitro-protobuf'
import { fetch } from 'react-native-nitro-fetch' // optional
import { descriptorSetBase64 } from './src/gen/bundle' // <- your --out path, wherever you generated

loadDescriptorBundle(descriptorSetBase64)
configureProtoFetch({ fetch }) // optional; without it, Protofetch uses the global fetch
```

## Usage

Once the schema is loaded, create a strongly-typed codec per message and encode/decode:

```ts
import { createMessageType } from 'react-native-nitro-protobuf'
import { Person } from './src/gen/person' // ts-proto generated message

// Keep these at module scope (create once, reuse everywhere).
export const PersonType = createMessageType<Person>('my.pkg.Person', Person)

const bytes = PersonType.encode({ name: 'Ada', id: 42 }) // ArrayBuffer (encoded natively)
const person = PersonType.decode(bytes) // Person (decoded natively)

// Off the JS thread for large payloads — keeps the UI responsive:
const big = await PersonType.encodeAsync(hugeMessage)
```

> Prefer the base64 `bundle.ts` for loading the schema (no binary-asset wiring). To load raw
> `bundle.desc` bytes yourself instead, use `loadDescriptorSet(arrayBuffer)`.

### Authoring schemas from TypeScript

A fluent, validated builder is included for generating `.proto` text (duplicate field numbers,
missing zero enum value, reserved ranges, etc. are caught early):

```ts
import { protoFile } from 'react-native-nitro-protobuf'

const proto = protoFile('chat')
  .import('google/protobuf/timestamp.proto')
  .enum('Status', (e) => e.value('STATUS_UNKNOWN', 0).value('ONLINE', 1))
  .message('Message', (m) =>
    m
      .field('string', 'id', 1)
      .field('string', 'text', 2)
      .map('string', 'string', 'metadata', 3)
      .field('google.protobuf.Timestamp', 'sent_at', 4)
  )
  .toString() // -> proto3 source; write it, commit it, then run the codegen
```

## Protofetch — call an API, get decoded protobuf back

Fetch endpoints that return protobuf and get the **decoded, typed** result — the protobuf parsing
stays native (no `protobuf.js`). Uses [react-native-nitro-fetch](https://github.com/margelo/react-native-nitro-fetch)
when wired, and falls back to the global `fetch`.

```ts
import { protoFetch, protoFetchStream, configureProtoFetch } from 'react-native-nitro-protobuf'
import { fetch } from 'react-native-nitro-fetch'
import { User, Event } from './gen/api'

configureProtoFetch({ fetch }) // once at startup; optional — defaults to global fetch

// Unary: GET -> native decode -> typed object
const user = await protoFetch('https://api.example.com/v1/user?id=7', User)

// Send a protobuf body (POST), receive one back
const saved = await protoFetch('https://api.example.com/v1/user', User, {
  body: { type: User, value: draft },
  timeoutMs: 5000,
  retry: { max: 2 },
})

// Server stream of length-delimited messages -> decoded one by one (framing split natively)
for await (const ev of protoFetchStream('https://api.example.com/v1/events', Event)) {
  handle(ev)
}
```

A small client binds a base URL, default headers, and an async auth hook:

```ts
import { createProtoFetchClient } from 'react-native-nitro-protobuf'

const api = createProtoFetchClient({
  baseUrl: 'https://api.example.com',
  auth: async () => ({ Authorization: `Bearer ${await getToken()}` }),
})
const user = await api.fetch('/v1/user?id=7', User)
```

`protoFetchStream` expects a **length-delimited** stream (`[varint length][message]…`, i.e. Google's
`writeDelimitedTo`); the registry's native `decodeDelimited` splits frames and decodes each message.

> **Building the backend?** See the
> [Laravel 12 / PHP 8.2 / MSSQL sync API guide](docs/api-sync-laravel.pt-BR.md) (pt-BR) for the
> wire contract, streaming 2M-row full syncs with constant memory, resumable keyset pagination,
> snapshots, and infra tuning.

## API

| Export | Purpose |
| --- | --- |
| `loadDescriptorSet(buf: ArrayBuffer)` | Register a compiled `FileDescriptorSet`. Idempotent. |
| `loadDescriptorBundle(base64: string)` | Same, from a base64 descriptor (the codegen's `bundle.ts`). |
| `hasMessageType(typeName: string)` | Whether a message type is registered. |
| `createMessageType<T>(typeName, codec)` | Strongly-typed `encode`/`decode`/`*Async`/`toJSON`/`fromJSON` for one message. |
| `protoFile(package?)` | Fluent builder that renders proto3 `.proto` source. |
| `base64ToArrayBuffer(b64)` | Dependency-free base64 decoder. |
| `protoFetch(url, RespType, opts?)` | Fetch one protobuf message, decoded natively. |
| `protoFetchStream(url, RespType, opts?)` | Async-iterate a length-delimited protobuf stream. |
| `configureProtoFetch({ fetch })` | Set the default fetch impl (e.g. NitroFetch). |
| `createProtoFetchClient(config)` | Client with base URL, default headers, async auth hook. |
| `getRegistry()` | The underlying native `ProtobufRegistry` HybridObject (advanced use). |

## Suggestions & best practices

- **Bootstrap once.** Call `loadDescriptorBundle` exactly once, as early as possible (entry file),
  before any component renders. It is idempotent and cheap to guard, but there's no reason to repeat it.
- **Create `MessageType`s at module scope.** `createMessageType(...)` is meant to be created once and
  reused; don't recreate it inside render. In components, `useMemo(() => createMessageType(...), [])`.
- **Use the async variants for big payloads.** `encodeAsync` / `decodeAsync` (and `protoFetchStream`)
  keep serialization off the JS thread, so the UI stays at 60fps even for large messages.
- **Wrap your API in one typed module.** Build a single client and export typed functions — your app
  never touches URLs or codecs directly:

  ```ts
  // src/api.ts
  import { createProtoFetchClient } from 'react-native-nitro-protobuf'
  import { User, Conversation } from './gen/chat'

  const client = createProtoFetchClient({
    baseUrl: 'https://api.example.com',
    auth: async () => ({ Authorization: `Bearer ${await getToken()}` }),
    retry: { max: 2 },
    timeoutMs: 10_000,
  })

  export const api = {
    getUser: (id: string) => client.fetch(`/v1/users/${id}`, User),
    streamConversation: (id: string) => client.fetchStream(`/v1/conversations/${id}`, Conversation),
  }
  ```

- **Handle `HttpError`.** Non-2xx responses throw `HttpError` (with `.status`); network failures throw
  the underlying error. Catch around calls and branch on `err instanceof HttpError`.
- **`.proto` is the source of truth.** Re-run `npm run proto:gen` whenever a schema changes; share the
  same `.proto` with your backend so client and server types never drift.
- **Reuse `toJSON` for logging/debugging.** `MessageType.toJSON(value)` gives canonical proto3 JSON
  without a native round-trip — handy for logs and snapshots.

## Verification

- **`npm test`** — JS contract for `createMessageType` (codec routing + ArrayBuffer boundary).
- **`npm run verify:native`** — compiles a standalone harness that mirrors the native codec against
  the system `libprotobuf`, then **cross-validates its wire bytes against `protobuf.js`** for a
  schema covering scalars, int64, bytes, enums, repeated, nested messages, and the `Timestamp`
  well-known type. Asserts byte-for-byte equality and full round-trips.
- Planned: Google's official protobuf **conformance test runner** wired to the native codec.

## Roadmap

- **gRPC / streaming** — length-prefixed framing primitives over `ArrayBuffer` chunks, then a managed
  `GrpcChannel` over native HTTP/2 (URLSession / OkHttp), streaming via Nitro callbacks.
- **Structured fast-path** — optional schema-aware marshaling to skip JSON for hot messages, without
  changing the public API.

## License

MIT
