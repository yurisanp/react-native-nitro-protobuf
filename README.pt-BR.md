# react-native-nitro-protobuf

[English](README.md) · **Português (Brasil)**

[Protocol Buffers](https://protobuf.dev) de alto desempenho para React Native, com tecnologia
[Nitro Modules](https://nitro.margelo.com) e uma **única implementação compartilhada em C++** da
`libprotobuf` do Google.

A serialização roda nativamente (não na thread JS, nem em um runtime de protobuf em JS), os bytes
trafegam pela ponte como `ArrayBuffer`s sem cópia (zero-copy) e os tipos de mensagem permanecem
fortemente tipados de ponta a ponta.

## Por quê

Uma stack de protobuf só em JS (`protobuf.js`, runtime do `ts-proto`) codifica/decodifica na thread
JS e aloca um grafo de objetos a cada chamada. Mover o codec para um único HybridObject do Nitro em
C++ compartilhado oferece:

- **Velocidade nativa** — encode/decode na `libprotobuf`, com variantes `*Async` que rodam fora da
  thread JS.
- **Estabilidade** — um único caminho de código C++ no iOS e no Android (sem divergência de protobuf
  entre plataformas).
- **Tráfego de dados robusto** — `ArrayBuffer` binário na entrada/saída (mapeia para
  `std::shared_ptr<ArrayBuffer>`), nunca strings base64.
- **Tipagem forte** — interfaces TypeScript geradas; cada chamada documentada.

## Arquitetura

```
.proto ──protoc──▶ bundle.desc (FileDescriptorSet)  ──┐
       └─ts-proto▶ *.ts (codec proto3-JSON tipado)    │ loadDescriptorSet()
                                                        ▼
   createMessageType<T>()  ◀── string proto3-JSON ──▶  HybridProtobufRegistry (C++ compartilhado)
   .encode/.decode (ArrayBuffer)                         DescriptorPool + DynamicMessage
                                                         google::protobuf::util::Json*  ⇄  wire
```

- **Modelo de codec:** *engine dinâmica de descritores*. O pool nativo carrega um `FileDescriptorSet`
  compilado e codifica/decodifica qualquer mensagem nele via `DynamicMessage` + reflection.
- **Fronteira de objetos:** o [mapeamento JSON canônico do proto3](https://protobuf.dev/programming-guides/proto3/#json)
  (um padrão oficial do protobuf). Os `toJSON`/`fromJSON` gerados pelo ts-proto cuidam dos casos
  especiais da spec (int64→string, bytes→base64, enums por nome, well-known types); o nativo cuida do
  binário.
- **Escopo:** proto3 + well-known types (Timestamp, Duration, Any, wrappers, …). gRPC/streaming é o
  próximo marco (veja o [Roadmap](#roadmap)).

## Instalação

```sh
npm install react-native-nitro-protobuf react-native-nitro-modules
cd ios && pod install
```

O build do Android compila a `libprotobuf` a partir do código-fonte via CMake `FetchContent` (versão
fixada, veja [`android/CMakeLists.txt`](android/CMakeLists.txt)); o iOS linka o pod `Protobuf-C++`. A
`libprotobuf` completa (não a `-lite`) é necessária porque a engine dinâmica precisa de
descritores/reflection; ela adiciona ~1 MB ao binário.

## Uso

**1. Defina e gere** a partir dos seus arquivos `.proto`:

```sh
tsx scripts/generate.ts --proto_path ./protos --out ./src/gen
# disponível como `npm run codegen` neste repositório
```

Isso emite o `bundle.desc` (para o registro nativo) e objetos de mensagem `*.ts` fortemente tipados.

**2. Carregue o schema uma vez, depois codifique/decodifique:**

```ts
import { loadDescriptorBundle, createMessageType } from 'react-native-nitro-protobuf'
import { Person } from './gen/person' // gerado pelo ts-proto
import { descriptorSetBase64 } from './gen/bundle' // emitido pelo codegen

loadDescriptorBundle(descriptorSetBase64) // descritor base64 embutido no bundle JS

const PersonType = createMessageType<Person>('my.pkg.Person', Person)

const bytes = PersonType.encode({ name: 'Ada', id: 42 }) // ArrayBuffer
const person = PersonType.decode(bytes) // Person

// Fora da thread JS para payloads grandes:
const big = await PersonType.encodeAsync(hugeMessage)
```

> O codegen emite `bundle.ts` com o `FileDescriptorSet` embutido como base64, de modo que ele já vai
> no bundle JS sem precisar configurar assets binários. Se preferir carregar os bytes brutos do
> `bundle.desc` por conta própria, use `loadDescriptorSet(arrayBuffer)`.

### Criando schemas a partir do TypeScript

Há um builder fluente e validado para gerar texto `.proto` (números de campo duplicados, valor 0
ausente em enum, ranges reservados etc. são detectados cedo):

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
  .toString() // -> fonte proto3; salve, faça commit e rode o codegen
```

## Protofetch — chame uma API e receba o protobuf já decodificado

Faça requisições a endpoints que retornam protobuf e receba o resultado **decodificado e tipado** — o
parsing do protobuf continua nativo (sem `protobuf.js`). Usa o
[react-native-nitro-fetch](https://github.com/margelo/react-native-nitro-fetch) quando configurado, e
cai para o `fetch` global como fallback.

```ts
import { protoFetch, protoFetchStream, configureProtoFetch } from 'react-native-nitro-protobuf'
import { fetch } from 'react-native-nitro-fetch'
import { User, Event } from './gen/api'

configureProtoFetch({ fetch }) // uma vez na inicialização; opcional — usa o fetch global por padrão

// Unária: GET -> decode nativo -> objeto tipado
const user = await protoFetch('https://api.example.com/v1/user?id=7', User)

// Envie um corpo protobuf (POST) e receba outro de volta
const saved = await protoFetch('https://api.example.com/v1/user', User, {
  body: { type: User, value: draft },
  timeoutMs: 5000,
  retry: { max: 2 },
})

// Stream do servidor com mensagens length-delimited -> decodificadas uma a uma (frames separados nativamente)
for await (const ev of protoFetchStream('https://api.example.com/v1/events', Event)) {
  handle(ev)
}
```

Um cliente enxuto vincula uma URL base, headers padrão e um hook de autenticação assíncrono:

```ts
import { createProtoFetchClient } from 'react-native-nitro-protobuf'

const api = createProtoFetchClient({
  baseUrl: 'https://api.example.com',
  auth: async () => ({ Authorization: `Bearer ${await getToken()}` }),
})
const user = await api.fetch('/v1/user?id=7', User)
```

O `protoFetchStream` espera um stream **length-delimited** (`[varint length][message]…`, ou seja, o
`writeDelimitedTo` do Google); o `decodeDelimited` nativo do registro separa os frames e decodifica
cada mensagem.

## API

| Export | Finalidade |
| --- | --- |
| `loadDescriptorSet(buf: ArrayBuffer)` | Registra um `FileDescriptorSet` compilado. Idempotente. |
| `loadDescriptorBundle(base64: string)` | O mesmo, a partir de um descritor base64 (o `bundle.ts` do codegen). |
| `hasMessageType(typeName: string)` | Se um tipo de mensagem está registrado. |
| `createMessageType<T>(typeName, codec)` | `encode`/`decode`/`*Async`/`toJSON`/`fromJSON` fortemente tipados para uma mensagem. |
| `protoFile(package?)` | Builder fluente que renderiza fonte `.proto` proto3. |
| `base64ToArrayBuffer(b64)` | Decodificador base64 sem dependências. |
| `protoFetch(url, RespType, opts?)` | Busca uma mensagem protobuf, decodificada nativamente. |
| `protoFetchStream(url, RespType, opts?)` | Itera de forma assíncrona um stream protobuf length-delimited. |
| `configureProtoFetch({ fetch })` | Define a implementação padrão de fetch (ex.: NitroFetch). |
| `createProtoFetchClient(config)` | Cliente com URL base, headers padrão e hook de auth assíncrono. |
| `getRegistry()` | O HybridObject `ProtobufRegistry` nativo subjacente (uso avançado). |

## Verificação

- **`npm test`** — contrato JS do `createMessageType` (roteamento do codec + fronteira de ArrayBuffer).
- **`npm run verify:native`** — compila um harness independente que espelha o codec nativo usando a
  `libprotobuf` do sistema e, em seguida, **valida os bytes de wire contra o `protobuf.js`** para um
  schema que cobre escalares, int64, bytes, enums, repeated, mensagens aninhadas e o well-known type
  `Timestamp`. Verifica igualdade byte a byte e round-trips completos.
- Planejado: o **conformance test runner** oficial do protobuf do Google ligado ao codec nativo.

## Roadmap

- **gRPC / streaming** — primitivas de framing com prefixo de tamanho sobre chunks de `ArrayBuffer`,
  depois um `GrpcChannel` gerenciado sobre HTTP/2 nativo (URLSession / OkHttp), com streaming via
  callbacks do Nitro.
- **Caminho rápido estruturado** — marshaling opcional ciente do schema para pular o JSON em mensagens
  quentes, sem mudar a API pública.

## Licença

MIT
