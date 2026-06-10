import { createMessageType } from '../../createMessageType'
import { createProtoFetchClient } from '../client'
import { HttpError } from '../errors'
import { protoFetch, protoFetchStream } from '../protoFetch'
import type { FetchLike, FetchRequestInit, FetchResponse, StreamReader } from '../protoFetch'

interface Item {
  id: number
  name: string
}
// Identity codec: the nitro-modules mock round-trips JSON<->ArrayBuffer, so this exercises the
// full encode/decode/typeName plumbing without a native build.
const Item = createMessageType<Item>('test.Item', {
  toJSON: (m) => m,
  fromJSON: (o) => o as Item,
})

const encoder = new TextEncoder()

function jsonResponse(value: unknown): FetchResponse {
  const buf = encoder.encode(JSON.stringify(value)).buffer
  return {
    ok: true,
    status: 200,
    arrayBuffer: async () => buf as ArrayBuffer,
    text: async () => '',
  }
}

function frame(value: unknown): Uint8Array {
  const json = encoder.encode(JSON.stringify(value))
  // varint length prefix (lengths here are < 128, single byte — fine for the test)
  return new Uint8Array([json.length, ...json])
}

function streamResponse(chunks: Uint8Array[]): FetchResponse {
  let i = 0
  const reader: StreamReader = {
    read: async () => (i < chunks.length ? { done: false, value: chunks[i++] } : { done: true }),
  }
  return {
    ok: true,
    status: 200,
    arrayBuffer: async () => new ArrayBuffer(0),
    text: async () => '',
    body: { getReader: () => reader },
  }
}

describe('protoFetch', () => {
  it('GETs and decodes a single message', async () => {
    const calls: Array<{ url: string; init?: FetchRequestInit }> = []
    const fetch: FetchLike = async (url, init) => {
      calls.push({ url, init })
      return jsonResponse({ id: 7, name: 'Ada' })
    }
    const item = await protoFetch('https://api/x', Item, { fetch })
    expect(item).toEqual({ id: 7, name: 'Ada' })
    expect(calls[0]!.init?.method).toBe('GET')
    expect(calls[0]!.init?.headers?.Accept).toBe('application/x-protobuf')
  })

  it('POSTs an encoded protobuf body', async () => {
    let received: FetchRequestInit | undefined
    const fetch: FetchLike = async (_url, init) => {
      received = init
      // echo the request body back as the response
      return { ok: true, status: 200, arrayBuffer: async () => init!.body as ArrayBuffer, text: async () => '' }
    }
    const out = await protoFetch('https://api/x', Item, {
      fetch,
      body: { type: Item as never, value: { id: 1, name: 'Grace' } },
    })
    expect(received?.method).toBe('POST')
    expect(received?.headers?.['Content-Type']).toBe('application/x-protobuf')
    expect(received?.body).toBeInstanceOf(ArrayBuffer)
    expect(out).toEqual({ id: 1, name: 'Grace' })
  })

  it('throws HttpError on non-2xx', async () => {
    const fetch: FetchLike = async () => ({
      ok: false,
      status: 503,
      arrayBuffer: async () => new ArrayBuffer(0),
      text: async () => 'unavailable',
    })
    await expect(protoFetch('https://api/x', Item, { fetch })).rejects.toMatchObject({
      name: 'HttpError',
      status: 503,
    })
    await expect(protoFetch('https://api/x', Item, { fetch })).rejects.toBeInstanceOf(HttpError)
  })

  it('retries idempotent requests on 5xx then succeeds', async () => {
    let n = 0
    const fetch: FetchLike = async () => {
      n += 1
      return n === 1
        ? { ok: false, status: 500, arrayBuffer: async () => new ArrayBuffer(0), text: async () => 'err' }
        : jsonResponse({ id: 9, name: 'retry' })
    }
    const item = await protoFetch('https://api/x', Item, { fetch, retry: { max: 2, baseDelayMs: 1 } })
    expect(item).toEqual({ id: 9, name: 'retry' })
    expect(n).toBe(2)
  })
})

describe('protoFetchStream', () => {
  it('yields each delimited message, even when frames are split across chunks', async () => {
    const a = frame({ id: 1, name: 'one' })
    const b = frame({ id: 2, name: 'two' })
    const c = frame({ id: 3, name: 'three' })
    const joined = new Uint8Array([...a, ...b, ...c])
    // Split the buffer at an awkward boundary (mid-frame) into two chunks.
    const chunks = [joined.subarray(0, a.length + 2), joined.subarray(a.length + 2)]

    const fetch: FetchLike = async () => streamResponse(chunks)
    const out: Item[] = []
    for await (const item of protoFetchStream('https://api/events', Item, { fetch })) out.push(item)

    expect(out).toEqual([
      { id: 1, name: 'one' },
      { id: 2, name: 'two' },
      { id: 3, name: 'three' },
    ])
  })

  it('falls back to buffering when there is no streaming body', async () => {
    const buf = new Uint8Array([...frame({ id: 1, name: 'x' }), ...frame({ id: 2, name: 'y' })])
    const fetch: FetchLike = async () => ({
      ok: true,
      status: 200,
      arrayBuffer: async () => buf.buffer,
      text: async () => '',
    })
    const out: Item[] = []
    for await (const item of protoFetchStream('https://api/events', Item, { fetch })) out.push(item)
    expect(out).toEqual([{ id: 1, name: 'x' }, { id: 2, name: 'y' }])
  })
})

describe('createProtoFetchClient', () => {
  it('joins baseUrl and merges auth + default headers', async () => {
    const calls: Array<{ url: string; init?: FetchRequestInit }> = []
    const fetch: FetchLike = async (url, init) => {
      calls.push({ url, init })
      return jsonResponse({ id: 1, name: 'ok' })
    }
    const client = createProtoFetchClient({
      baseUrl: 'https://api.example.com/',
      headers: { 'X-App': 'demo' },
      auth: async () => ({ Authorization: 'Bearer t0ken' }),
      fetch,
    })
    await client.fetch('/v1/item', Item)
    expect(calls[0]!.url).toBe('https://api.example.com/v1/item')
    expect(calls[0]!.init?.headers).toMatchObject({
      'X-App': 'demo',
      Authorization: 'Bearer t0ken',
      Accept: 'application/x-protobuf',
    })
  })
})
