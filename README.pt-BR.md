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

## Adicionando a um app React Native existente

**Requisitos:** React Native 0.75+ com a New Architecture habilitada e
[`react-native-nitro-modules`](https://nitro.margelo.com). Para `fetch` nativo (veja
[Protofetch](#protofetch--chame-uma-api-e-receba-o-protobuf-já-decodificado)), opcionalmente
[`react-native-nitro-fetch`](https://github.com/margelo/react-native-nitro-fetch). Para gerar o
schema você também precisa do `protoc` na máquina de desenvolvimento — funciona em macOS, Linux e
Windows (`brew install protobuf` · `apt install -y protobuf-compiler` · `winget install protobuf`).

### 1. Instale

```sh
npm install react-native-nitro-protobuf react-native-nitro-modules
# opcional — Protofetch sobre a stack HTTP nativa:
npm install react-native-nitro-fetch
```

### 2. Configuração nativa

- **iOS** (mínimo iOS 13): `cd ios && pod install`. O autolinking registra o HybridObject
  `ProtobufRegistry` e linka o pod `Protobuf-C++`.
- **Android** (mínimo SDK 24, New Architecture): nada a fazer — o autolinking e o `CMakeLists.txt`
  incluído cuidam de tudo. O primeiro build compila a `libprotobuf` a partir do código-fonte via CMake
  `FetchContent` (lento uma vez, depois fica em cache).

> **Sem mudanças de código nativo no seu app** — o módulo é autolinkado. A `libprotobuf` completa
> (não a `-lite`) é exigida pela engine dinâmica de descritores e adiciona ~1 MB ao binário.

### 3. Gere os tipos a partir dos seus `.proto`

Coloque seus schemas em, por exemplo, `protos/`, e adicione um script (o bin `nitro-protobuf-codegen`
acompanha o pacote; o `ts-proto` já vem como dependência):

```jsonc
// package.json
"scripts": {
  "proto:gen": "nitro-protobuf-codegen --proto_path ./protos --out ./src/gen"
}
```

```sh
npm run proto:gen
```

Isso gera `<out>/<arquivo>.ts` (mensagens tipadas) e `<out>/bundle.ts` (o `FileDescriptorSet`
embutido como base64). Faça commit da saída, ou gere num passo de prebuild e coloque no `.gitignore`.

> **O diretório de saída é totalmente livre — `src/gen` é só um exemplo.** O `--out` aceita qualquer
> caminho (ex.: `--out ./app/proto`, `--out ./generated`, ou até fora de `src`). A biblioteca não
> exige nenhuma pasta: você apenas faz `import` dos arquivos gerados, então coloque-os onde fizer
> sentido no seu projeto. Da mesma forma, `--proto_path` pode apontar para onde estiverem seus `.proto`.

### 4. Carregue o schema uma vez, na inicialização

Registre o descriptor set antes de qualquer encode/decode — por exemplo, no topo do seu arquivo de
entrada. Opcionalmente, configure o NitroFetch como transporte padrão no mesmo lugar:

```ts
// index.js (antes do AppRegistry.registerComponent)
import { loadDescriptorBundle, configureProtoFetch } from 'react-native-nitro-protobuf'
import { fetch } from 'react-native-nitro-fetch' // opcional
import { descriptorSetBase64 } from './src/gen/bundle' // <- seu caminho de --out, onde você gerou

loadDescriptorBundle(descriptorSetBase64)
configureProtoFetch({ fetch }) // opcional; sem isso, o Protofetch usa o fetch global
```

## Uso

Com o schema carregado, crie um codec fortemente tipado por mensagem e codifique/decodifique:

```ts
import { createMessageType } from 'react-native-nitro-protobuf'
import { Person } from './src/gen/person' // mensagem gerada pelo ts-proto

// Mantenha no escopo do módulo (crie uma vez, reutilize em todo lugar).
export const PersonType = createMessageType<Person>('my.pkg.Person', Person)

const bytes = PersonType.encode({ name: 'Ada', id: 42 }) // ArrayBuffer (codificado nativamente)
const person = PersonType.decode(bytes) // Person (decodificado nativamente)

// Fora da thread JS para payloads grandes — mantém a UI responsiva:
const big = await PersonType.encodeAsync(hugeMessage)
```

> Prefira o `bundle.ts` em base64 para carregar o schema (sem configurar assets binários). Para
> carregar os bytes brutos do `bundle.desc` por conta própria, use `loadDescriptorSet(arrayBuffer)`.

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

> **Vai construir o backend?** Veja o
> [guia da API de sincronismo em Laravel 12 / PHP 8.2 / MSSQL](docs/api-sync-laravel.pt-BR.md) — com o
> contrato de fios, streaming de full sync de 2M linhas com memória constante, keyset com retomada,
> snapshots e ajustes de infra.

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

## Sugestões e boas práticas

- **Faça o bootstrap uma vez.** Chame `loadDescriptorBundle` exatamente uma vez, o quanto antes
  (arquivo de entrada), antes de qualquer componente renderizar. É idempotente, mas não há motivo para
  repetir.
- **Crie os `MessageType` no escopo do módulo.** `createMessageType(...)` deve ser criado uma vez e
  reutilizado; não recrie dentro do render. Em componentes, use
  `useMemo(() => createMessageType(...), [])`.
- **Use as variantes assíncronas para payloads grandes.** `encodeAsync` / `decodeAsync` (e
  `protoFetchStream`) mantêm a serialização fora da thread JS, então a UI continua a 60fps mesmo com
  mensagens grandes.
- **Concentre sua API em um módulo tipado.** Crie um único cliente e exporte funções tipadas — seu app
  nunca lida com URLs ou codecs diretamente:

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

- **Trate `HttpError`.** Respostas não-2xx lançam `HttpError` (com `.status`); falhas de rede lançam o
  erro subjacente. Capture em volta das chamadas e ramifique com `err instanceof HttpError`.
- **O `.proto` é a fonte da verdade.** Rode `npm run proto:gen` sempre que um schema mudar; compartilhe
  o mesmo `.proto` com seu backend para que os tipos de cliente e servidor nunca divirjam.
- **Reaproveite `toJSON` para logs/debug.** `MessageType.toJSON(value)` devolve o JSON canônico do
  proto3 sem round-trip nativo — útil para logs e snapshots.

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
