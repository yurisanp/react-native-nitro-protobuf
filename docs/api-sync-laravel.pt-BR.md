# Guia da API de Sincronismo — Laravel 12 / PHP 8.2 / MSSQL

Guia para implementar a API **backend** consumida pelo `react-native-nitro-protobuf`, no cenário de
**sincronismo de dados sem delta (full sync)** a partir de um banco **SQL Server (MSSQL)**, podendo
gerar **~2 milhões de linhas** por sincronização.

> Documento em pt-BR (versão em inglês sob demanda). Os exemplos usam Laravel 12 / PHP 8.2.

---

## 0. TL;DR

- Para 2M linhas, **NÃO** retorne uma única mensagem gigante. Use um **stream length-delimited**
  (`[varint length][message]…`), que é exatamente o formato que o app decodifica com
  `protoFetchStream` + o `decodeDelimited` nativo.
- No servidor, mantenha a **memória constante**: leia o MSSQL com **cursor (forward-only)** e
  **escreva/flush** cada mensagem; nunca acumule o resultado inteiro em memória.
- Os dados são **por usuário/tenant**: aplique um `WHERE` obrigatório derivado do **token** (nunca do
  cliente) — sem ele algumas tabelas teriam ~20M linhas. Exige **índice composto `(escopo, id)`** (Seção 5).
- Use **keyset pagination** (`?after=<id>`) para permitir **retomada (resume)** alinhada a frames
  quando a conexão móvel cair.
- Forneça um **manifest** (`total`, `schema_version`, `generated_at`) para o cliente validar
  integridade (recebido == total).
- Opcional, mas recomendado para desacoplar carga do banco: gerar um **snapshot pré-computado**
  (arquivo `.pb` length-delimited) em horário off-peak e fazer o stream do arquivo com cache HTTP.

---

## 1. Contrato de fios (precisa casar com o pacote)

O pacote tem dois modos de consumo. **O endpoint deve seguir exatamente o modo que o app vai chamar.**

| App chama | Corpo HTTP esperado | `Content-Type` |
| --- | --- | --- |
| `protoFetch(url, T)` | **uma** mensagem protobuf binária crua | `application/x-protobuf` |
| `protoFetchStream(url, T)` | **stream length-delimited**: `[varint len][msg][varint len][msg]…` | `application/x-protobuf` |

### Framing length-delimited (o formato do stream)

É o mesmo do `writeDelimitedTo`/`parseDelimitedFrom` do protobuf: cada mensagem é precedida por um
**varint** (uint32, base-128 LEB128 — o varint padrão do protobuf) com o tamanho em bytes da mensagem.

```
┌──────────┬───────────────┬──────────┬───────────────┬─────
│ varint N │  message (N b) │ varint M │  message (M b) │ ...
└──────────┴───────────────┴──────────┴───────────────┴─────
```

O `decodeDelimited` nativo lê o varint, fatia a mensagem e decodifica — sem nenhum parser de protobuf
em JavaScript. Por isso o prefixo **tem que ser um varint do protobuf** (não um inteiro de 4 bytes,
não newline, etc.).

Helper de varint em PHP (use este — é o que o cliente espera):

```php
/** Escreve o tamanho como varint do protobuf (uint32, LEB128). */
function nitro_write_varint(int $value): string
{
    $out = '';
    while ($value > 0x7F) {
        $out .= chr(($value & 0x7F) | 0x80);
        $value >>= 7;
    }
    return $out . chr($value & 0x7F);
}

/** Um frame length-delimited a partir dos bytes serializados de uma mensagem. */
function nitro_frame(string $serialized): string
{
    return nitro_write_varint(strlen($serialized)) . $serialized;
}
```

---

## 2. O `.proto` é a fonte da verdade

Use o **mesmo `.proto`** que o app usa (gere as classes PHP a partir dele). Regras:

- **Nunca** reutilize números de campo; mudanças são **aditivas**; campos removidos viram `reserved`.
- Use `google.protobuf.Timestamp` para datas/hora; mantenha um `schema_version`.

```proto
// proto/sync.proto
syntax = "proto3";
package sync.v1;

import "google/protobuf/timestamp.proto";

message Customer {
  int64  id           = 1;
  string name         = 2;
  string document     = 3;
  bool   active       = 4;
  string balance      = 5; // money/decimal como string decimal (evita perda de precisão)
  google.protobuf.Timestamp updated_at = 6;
}

// Metadados da sincronização (endpoint de manifest).
message SyncManifest {
  string resource       = 1;
  string schema_version = 2;
  int64  total          = 3; // nº de registros que o stream vai conter
  google.protobuf.Timestamp generated_at = 4;
  string snapshot_id    = 5; // opcional: id do snapshot (para cache/retomada)
}
```

### Mapeamento de tipos MSSQL → protobuf

| MSSQL | protobuf | Observação |
| --- | --- | --- |
| `bigint` / `int` | `int64` / `int32` | no app, `int64` chega como **string** (regra do proto3 JSON) |
| `bit` | `bool` | |
| `nvarchar`/`varchar`/`text` | `string` | |
| `datetime2`/`datetimeoffset` | `google.protobuf.Timestamp` | converta para UTC |
| `decimal`/`numeric`/`money` | `string` (decimal) | **não** use `double` p/ dinheiro |
| `uniqueidentifier` | `string` | |
| `varbinary` | `bytes` | |

---

## 3. Geração das classes PHP

```bash
composer require google/protobuf
# Recomendado p/ performance em 2M linhas: a extensão C (muito mais rápida que o runtime puro-PHP)
pecl install protobuf   # habilita ext-protobuf

# Gerar as classes PHP a partir do mesmo .proto do app:
protoc --php_out=app/Proto proto/sync.proto
```

Uso básico de uma mensagem gerada:

```php
use Sync\V1\Customer;
use Google\Protobuf\Timestamp;

$msg = new Customer();
$msg->setId($row->id);
$msg->setName($row->name);
$msg->setActive((bool) $row->active);
$msg->setBalance((string) $row->balance);
$msg->setUpdatedAt((new Timestamp())->setSeconds(strtotime($row->updated_at)));

$bytes = $msg->serializeToString(); // bytes da mensagem (sem prefixo)
```

---

## 4. Endpoint de manifest (integridade)

Antes (ou junto) do stream, exponha um manifest pequeno para o cliente validar que recebeu tudo.

```php
// routes/api.php
Route::get('/v1/sync/{resource}/manifest', [SyncController::class, 'manifest']);

// SyncController::manifest()
public function manifest(Request $request, string $resource)
{
    // MESMO escopo do stream (Seção 5) — senão o total não bate com os frames.
    $total = ScopedQuery::for($resource, $request->user())->count();

    $m = (new \Sync\V1\SyncManifest())
        ->setResource($resource)
        ->setSchemaVersion('1')
        ->setTotal($total)
        ->setGeneratedAt((new \Google\Protobuf\Timestamp())->setSeconds(time()));

    return response($m->serializeToString(), 200, [
        'Content-Type'    => 'application/x-protobuf',
        'X-Schema-Version'=> '1',
    ]);
}
```

No app: `const manifest = await protoFetch('/v1/sync/customers/manifest', SyncManifest)`.

---

## 5. Escopo por usuário/tenant (o `WHERE` obrigatório)

Os dados variam conforme o **usuário logado**. Sem o filtro, algumas tabelas teriam **~20 milhões de
linhas**; com o escopo do usuário, cai para o volume real daquele usuário (ex.: ~2M). Esse `WHERE` é,
ao mesmo tempo, requisito de **segurança** e de **performance**.

### Regras

- **O escopo vem SEMPRE do token autenticado, no servidor — NUNCA de um parâmetro do cliente.** Aceitar
  algo como `?tenant_id=` vindo do app é vazamento de dados entre usuários. Derive de `$request->user()`.
- **Um único ponto de verdade do filtro.** Manifest, stream e snapshot precisam usar exatamente o mesmo
  `WHERE`; senão o `total` do manifest não bate com o nº de frames do stream.
- **Índice composto `(<coluna de escopo>, id)`.** Sem ele, `WHERE tenant_id = ? AND id > ? ORDER BY id`
  vira varredura de milhões de linhas. Com ele, é um *index seek* + range, e o keyset continua barato.

### Query com escopo (ponto único reutilizável)

```php
// App\Sync\ScopedQuery
use Illuminate\Contracts\Auth\Authenticatable;
use Illuminate\Database\Query\Builder;

final class ScopedQuery
{
    /** Query base JÁ filtrada pelo usuário autenticado. Use uma allowlist de recursos. */
    public static function for(string $resource, Authenticatable $user): Builder
    {
        return match ($resource) {
            'customers' => DB::connection('sqlsrv')->table('customers')
                ->where('tenant_id', $user->tenant_id)      // escopo do token (server-side)
                ->select(['id', 'name', 'document', 'active', 'balance', 'updated_at']),
            // outros recursos...
            default => abort(404),
        };
    }
}
```

Manifest, stream e snapshot passam a derivar tudo desse ponto único:

```php
$total  = ScopedQuery::for($resource, $request->user())->count();          // manifest

$cursor = ScopedQuery::for($resource, $request->user())                    // stream (keyset)
    ->when($after > 0, fn ($q) => $q->where('id', '>', $after))
    ->orderBy('id')
    ->cursor();
```

Índice recomendado (covering, para não fazer lookup na tabela base a 2M linhas):

```sql
CREATE INDEX IX_customers_tenant_id ON customers (tenant_id, id)
  INCLUDE (name, document, active, balance, updated_at);
```

### Escopo por conjunto (usuário → várias contas/filiais)

Quando o acesso é N:N, filtre por **join** na tabela de permissão (melhor que um `IN (...)` gigante) e
indexe `(account_id, id)`:

```php
DB::connection('sqlsrv')->table('customers as c')
    ->join('user_accounts as ua', 'ua.account_id', '=', 'c.account_id')
    ->where('ua.user_id', $user->id)
    ->select(['c.id', 'c.name', 'c.document', 'c.active', 'c.balance', 'c.updated_at'])
    ->orderBy('c.id');
```

Para conjuntos de permissão muito grandes, materialize as contas do usuário numa **tabela temporária**
e faça o join com ela (evita `IN` com milhares de itens).

### Impacto no snapshot (Seção 7)

Um snapshot **global** único não serve quando os dados são por usuário. Opções:

- **Snapshot por tenant** (quando o nº de tenants é gerenciável): um arquivo `.pb` por escopo
  (`customers.{tenant}.v1.pb`), regenerado por job; **chave de arquivo/cache e manifest por tenant**.
- **Streaming ao vivo** (Seção 6) com a query escopada — mais simples quando há muitos usuários ou alta
  sobreposição; aceite o custo no banco, mitigado pelo índice composto acima.
- **Nunca** sirva o snapshot de um tenant para outro.

> **Defesa em profundidade (opcional):** o MSSQL tem **Row-Level Security (RLS)** — uma policy que
> filtra por sessão. Boa como rede de segurança, mas mantenha o `WHERE` na aplicação como contrato
> primário (explícito e portável).

---

## 6. Streaming "ao vivo" do MSSQL (recomendado p/ dados sempre frescos)

Princípios: `StreamedResponse` + **cursor forward-only** do MSSQL + **flush** periódico +
**keyset pagination** para retomada. Memória fica **constante** (não acumula linhas).

```php
// routes/api.php
Route::get('/v1/sync/{resource}', [SyncController::class, 'stream']);

// SyncController::stream()
public function stream(Request $request, string $resource): StreamedResponse
{
    $user   = $request->user();                  // escopo SEMPRE do token (Seção 5)
    $after  = (int) $request->query('after', 0); // resume token (último id recebido)
    $schema = '1';

    return response()->stream(function () use ($resource, $user, $after) {
        // Stream longo: sem limite de tempo e sem buffering do PHP/servidor.
        @set_time_limit(0);
        while (ob_get_level() > 0) { ob_end_flush(); }

        DB::disableQueryLog(); // não acumular queries em memória

        // Query já filtrada pelo usuário (Seção 5) + keyset. Cursor forward-only/unbuffered:
        // o sqlsrv entrega linha a linha do servidor, então a memória do PHP fica constante.
        $cursor = ScopedQuery::for($resource, $user)
            ->when($after > 0, fn ($q) => $q->where('id', '>', $after))
            ->orderBy('id') // ordem estável por chave => keyset pagination funciona
            ->cursor();

        $batch = 0;
        foreach ($cursor as $row) {
            $msg = (new \Sync\V1\Customer())
                ->setId($row->id)
                ->setName((string) $row->name)
                ->setDocument((string) $row->document)
                ->setActive((bool) $row->active)
                ->setBalance((string) $row->balance)
                ->setUpdatedAt(
                    (new \Google\Protobuf\Timestamp())->setSeconds(strtotime($row->updated_at))
                );

            echo nitro_frame($msg->serializeToString());

            // Flush em lotes equilibra throughput x syscalls.
            if ((++$batch % 1000) === 0) {
                flush();
            }
        }
        flush();
    }, 200, [
        'Content-Type'      => 'application/x-protobuf',
        'X-Schema-Version'  => $schema,
        'Cache-Control'     => 'no-store',
        // Desliga o buffering do proxy (nginx) para o stream sair de verdade:
        'X-Accel-Buffering' => 'no',
    ]);
}
```

**Notas importantes**

- **`cursor()` (forward-only)**: o driver `pdo_sqlsrv` entrega as linhas do servidor sob demanda; a
  memória do PHP não cresce com o nº de linhas. Não use cursores "client-buffered" (scrollable).
- **Sem Eloquent**: use o **query builder**/PDO cru. Hidratar 2M models é caríssimo em CPU/memória.
- **Selecione só as colunas necessárias** e tenha **índice composto** `(escopo, id)` (Seção 5) — com
  filtro por usuário, sem ele o keyset varre milhões de linhas.
- Uma única statement ativa por conexão: não rode outra query enquanto itera o cursor.

---

## 7. Snapshot pré-computado (recomendado p/ desacoplar carga do banco)

Rodar um full sync de 2M linhas **a cada request** é caro para o MSSQL. Gere um **arquivo `.pb`
length-delimited** em horário off-peak e faça o stream do arquivo (barato; com cache HTTP).

> **Dados por usuário?** Gere um snapshot **por tenant** (arquivo e chave de cache por escopo, ver
> Seção 5). O exemplo abaixo é global e só vale quando o recurso é idêntico para todos os usuários.

```php
// app/Jobs/BuildCustomerSnapshot.php  (agende via scheduler)
public function handle(): void
{
    $tmp = storage_path('app/sync/customers.v1.pb.tmp');
    $fin = storage_path('app/sync/customers.v1.pb');
    @mkdir(dirname($tmp), 0775, true);

    $fh = fopen($tmp, 'wb');
    DB::disableQueryLog();

    $total = 0;
    foreach (
        DB::connection('sqlsrv')->table('customers')
            ->select(['id', 'name', 'document', 'active', 'balance', 'updated_at'])
            ->orderBy('id')->cursor() as $row
    ) {
        $msg = /* ...monta o Customer... */;
        fwrite($fh, nitro_frame($msg->serializeToString()));
        $total++;
    }
    fclose($fh);
    rename($tmp, $fin); // troca atômica

    // Persista o manifest (total/versão/generated_at) p/ o endpoint de manifest.
    cache()->forever('sync:customers:manifest', [
        'total' => $total, 'schema_version' => '1', 'generated_at' => now()->timestamp,
    ]);
}
```

Endpoint que faz o stream do arquivo (ganha **ETag/Last-Modified/Range** de graça via
`BinaryFileResponse`, então o cliente reaproveita cache e o stack nativo pode retomar por bytes):

```php
public function streamSnapshot(string $resource): BinaryFileResponse
{
    $path = storage_path("app/sync/{$resource}.v1.pb");
    abort_unless(is_file($path), 404);

    return response()->file($path, [
        'Content-Type'     => 'application/x-protobuf',
        'X-Schema-Version' => '1',
    ]); // suporta If-None-Match (304) e Range automaticamente
}
```

> **Atenção à retomada por `Range`** em arquivo length-delimited: um offset de byte arbitrário pode
> cair **no meio de um frame** e quebrar o parsing. Para retomada **alinhada a frame**, prefira o
> keyset (`?after=`) da Seção 6, ou gere **snapshots em pedaços** (ex.: um arquivo por faixa de id,
> `customers.v1.000001.pb`) que o cliente busca em sequência e retoma na granularidade do pedaço.

### Quando usar cada abordagem

| | Streaming ao vivo (Seção 6) | Snapshot (Seção 7) |
| --- | --- | --- |
| Frescor dos dados | sempre atual | da última geração |
| Carga no MSSQL | por request | uma vez por geração |
| Cache HTTP / 304 | não | sim (ETag/Last-Modified) |
| Retomada | keyset `?after=` (alinhado a frame) | Range (cuidado) ou pedaços |
| Indicado quando | dados precisam ser "ao vivo" | full sync pesado e repetido |

---

## 8. Resiliência e retomada (rede móvel)

- **Resume token**: o cliente guarda o último `id` recebido e, ao reconectar, chama
  `…/sync/customers?after=<id>`. Como o stream é ordenado por `id` e cada frame é completo, a retomada
  é **alinhada a frame** (sem corromper o parsing).
- **Validação de integridade**: compare a contagem recebida com `manifest.total`. Se for menor, trate
  como sync incompleto e retome.
- **Idempotência**: o upsert no app deve ser idempotente (chave primária estável), pois um registro
  pode chegar de novo após uma retomada.
- O `protoFetch`/`createProtoFetchClient` já têm `retry`/`timeout`; alinhe os timeouts do servidor
  (Seção 10) para não cortar streams longos.

---

## 9. Performance

- **Use `ext-protobuf` (C)** — serializar 2M mensagens em PHP puro é lento.
- **Flush em lotes** (ex.: a cada 1.000 frames) — equilibra throughput e syscalls.
- **Compressão**: protobuf já é compacto, mas dados repetidos comprimem bem. Habilite **gzip/brotli no
  proxy** (nginx) — o stack HTTP nativo do app (Cronet/URLSession) negocia `Accept-Encoding`
  automaticamente. Atenção: compressão + flush aumenta um pouco a latência por chunk; teste.
- **Não** use `->get()`/Eloquent/coleções para o dataset inteiro. Só cursor + query builder.
- Índice na coluna de ordenação; evite `ORDER BY` em coluna sem índice (custa um sort de 2M linhas).

---

## 10. Infraestrutura (timeouts e buffering)

Streams longos exigem ajuste de timeouts e desligar buffering intermediário:

- **PHP-FPM**: `request_terminate_timeout = 0` (ou alto) para o endpoint de sync.
- **nginx**: `fastcgi_read_timeout` alto; header `X-Accel-Buffering: no` (já enviado no controller)
  para o proxy não segurar o stream; considere `gzip on` / brotli.
- **PHP**: `max_execution_time = 0` (CLI/stream), `memory_limit` modesto (ex.: `256M`) — como não
  acumulamos linhas, a memória fica baixa; `opcache` ligado.
- **MSSQL**: `PDO::SQLSRV_ATTR_QUERY_TIMEOUT` adequado; conexão dedicada de leitura se possível.

---

## 11. Segurança

- **Bearer token** nas rotas de sync — casa com o hook `auth` do `createProtoFetchClient`
  (`Authorization: Bearer …`).
- **Escopo do usuário/tenant SEMPRE derivado do token** (Seção 5), nunca de parâmetro do cliente —
  caso contrário há vazamento de dados entre usuários (bug crítico).
- **Allowlist** de `{resource}` → tabela/colunas (nunca interpole o nome da tabela direto).
- Autorização por recurso/tenant; **rate limit** (full sync de 2M linhas é caro); **TLS** sempre.

---

## 12. Tratamento de erros

- **Antes do stream começar** (auth inválida, recurso inexistente, manifest): responda com status HTTP
  normal (`401`/`404`/`500`). No app isso vira `HttpError` (com `.status`).
- **Depois que o stream começou**: o status HTTP **já foi 200** e não pode mudar. Estratégia:
  - o cliente valida `recebidos == manifest.total`; se não bater, trata como falha e **retoma**;
  - logue o erro no servidor e **encerre a conexão** — o app detecta o stream incompleto.
- Garanta `set_time_limit(0)` e trate exceções dentro do callback do stream para fechar o cursor.

---

## 13. Lado do cliente (React Native) — como consome

```ts
import { createProtoFetchClient } from 'react-native-nitro-protobuf'
import { Customer, SyncManifest } from './gen/sync'

const api = createProtoFetchClient({
  baseUrl: 'https://api.example.com',
  auth: async () => ({ Authorization: `Bearer ${await getToken()}` }),
  timeoutMs: 0, // sync longo: sem timeout (ou um valor alto)
})

async function fullSyncCustomers(lastId = 0) {
  const manifest = await api.fetch(`/v1/sync/customers/manifest`, SyncManifest)

  let received = 0
  let cursor = lastId
  // protoFetchStream decodifica cada frame nativamente -> Customer tipado
  for await (const c of api.fetchStream(`/v1/sync/customers?after=${lastId}`, Customer)) {
    await upsertCustomer(c) // idempotente
    received++
    cursor = Number(c.id)   // guarde p/ retomar se cair
  }

  if (received < Number(manifest.total)) {
    // conexão caiu no meio -> retoma a partir do último id
    return fullSyncCustomers(cursor)
  }
}
```

---

## 14. Checklist de validação

- [ ] O endpoint de stream produz `[varint len][message]…` (use o `nitro_frame()` deste guia).
- [ ] `protoc` PHP gerado do **mesmo `.proto`** do app; números de campo idênticos.
- [ ] **Escopo por usuário derivado do token** (não do cliente); manifest, stream e snapshot usam o
      **mesmo `WHERE`**; existe **índice composto `(escopo, id)`**. Teste com 2 usuários: nenhum vê o
      dado do outro.
- [ ] Cursor forward-only do MSSQL; memória do PHP fica constante em 2M linhas (monitore).
- [ ] `manifest.total` bate com o nº de frames do stream (com o mesmo escopo).
- [ ] Retomada `?after=` reinicia em **fronteira de frame** e o upsert é idempotente.
- [ ] Cross-check: pegue alguns frames gerados pelo PHP e confirme que decodificam no app **e** com o
      `protobuf.js` (mesma técnica do `verify/` deste pacote) antes de ir pra produção.
- [ ] Infra: timeouts altos, `X-Accel-Buffering: no`, gzip/brotli avaliados.

---

## Referências

- Este pacote — [README.md](../README.md) / [README.pt-BR.md](../README.pt-BR.md) (seção Protofetch).
- proto3 + JSON canônico: https://protobuf.dev/programming-guides/proto3/
- PHP protobuf: https://protobuf.dev/reference/php/php-generated/
- Laravel responses (stream/file): https://laravel.com/docs/12.x/responses
