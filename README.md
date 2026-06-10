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

## Install

```sh
npm install react-native-nitro-protobuf react-native-nitro-modules
cd ios && pod install
```

The Android build compiles `libprotobuf` from source via CMake `FetchContent` (pinned version,
see [`android/CMakeLists.txt`](android/CMakeLists.txt)); iOS links the `Protobuf-C++` pod. Full
`libprotobuf` (not `-lite`) is required because the dynamic engine needs descriptors/reflection;
it adds ~1 MB to the binary.

## Usage

**1. Define and generate** from your `.proto` files:

```sh
tsx scripts/generate.ts --proto_path ./protos --out ./src/gen
# wired as `npm run codegen` in this repo
```

This emits `bundle.desc` (for the native registry) and strongly-typed `*.ts` message objects.

**2. Load the schema once, then encode/decode:**

```ts
import { loadDescriptorBundle, createMessageType } from 'react-native-nitro-protobuf'
import { Person } from './gen/person' // ts-proto generated message
import { descriptorSetBase64 } from './gen/bundle' // emitted by the codegen

loadDescriptorBundle(descriptorSetBase64) // base64 descriptor inlined in the JS bundle

const PersonType = createMessageType<Person>('my.pkg.Person', Person)

const bytes = PersonType.encode({ name: 'Ada', id: 42 }) // ArrayBuffer
const person = PersonType.decode(bytes) // Person

// Off the JS thread for large payloads:
const big = await PersonType.encodeAsync(hugeMessage)
```

> The codegen emits `bundle.ts` with the `FileDescriptorSet` inlined as base64, so it ships in
> the JS bundle with no binary-asset wiring. If you'd rather load the raw `bundle.desc` bytes
> yourself, use `loadDescriptorSet(arrayBuffer)` instead.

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
