import type { MessageType } from '../createMessageType'
import { getRegistry } from '../registry'
import { HttpError } from './errors'

const PROTO_CONTENT_TYPE = 'application/x-protobuf'

/** A minimal fetch-shaped response (a subset of the WHATWG `Response`). */
export interface FetchResponse {
  ok: boolean
  status: number
  arrayBuffer(): Promise<ArrayBuffer>
  text(): Promise<string>
  body?: { getReader(): StreamReader } | null
}

/** A minimal reader (a subset of `ReadableStreamDefaultReader<Uint8Array>`). */
export interface StreamReader {
  read(): Promise<{ done: boolean; value?: Uint8Array }>
}

/** The init bag passed to the underlying fetch. Extra keys (e.g. NitroFetch's `stream`) pass through. */
export interface FetchRequestInit {
  method?: string
  headers?: Record<string, string>
  body?: ArrayBuffer | Uint8Array
  signal?: unknown
  [key: string]: unknown
}

/** A fetch implementation: NitroFetch's `fetch`, the global `fetch`, or a test double. */
export type FetchLike = (input: string, init?: FetchRequestInit) => Promise<FetchResponse>

export interface ProtoFetchOptions {
  method?: string
  headers?: Record<string, string>
  signal?: AbortSignal
  /** Fetch implementation override (defaults to the configured one, then global `fetch`). */
  fetch?: FetchLike
  /** Optional protobuf request body. A `{ type, value }` pair is encoded natively before sending. */
  body?: ArrayBuffer | { type: MessageType<unknown>; value: unknown }
  /** Abort the request after this many milliseconds. */
  timeoutMs?: number
  /** Retry transient failures (network errors, 429, 5xx). Only applied to requests without a body. */
  retry?: { max: number; baseDelayMs?: number }
}

let configuredFetch: FetchLike | undefined

/**
 * Wire a default fetch implementation once at startup. Pass NitroFetch's `fetch` here:
 * ```ts
 * import { fetch } from 'react-native-nitro-fetch'
 * configureProtoFetch({ fetch })
 * ```
 */
export function configureProtoFetch(config: { fetch: FetchLike }): void {
  configuredFetch = config.fetch
}

function resolveFetch(opts?: ProtoFetchOptions): FetchLike {
  const impl =
    opts?.fetch ??
    configuredFetch ??
    (globalThis as { fetch?: unknown }).fetch as FetchLike | undefined
  if (impl == null) {
    throw new Error(
      'protoFetch: no fetch available. Call configureProtoFetch({ fetch }) with NitroFetch, ' +
        'pass opts.fetch, or run where global fetch exists.'
    )
  }
  return impl
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length)
  out.set(a, 0)
  out.set(b, a.length)
  return out
}

function isMessageBody(
  body: ProtoFetchOptions['body']
): body is { type: MessageType<unknown>; value: unknown } {
  return body != null && typeof body === 'object' && 'type' in body && 'value' in body
}

/** Build the fetch init, encoding a protobuf body natively when provided. */
function buildInit(opts: ProtoFetchOptions, accept: string): FetchRequestInit {
  const headers: Record<string, string> = { Accept: accept, ...opts.headers }
  const init: FetchRequestInit = { headers, signal: opts.signal }

  if (opts.body != null) {
    headers['Content-Type'] = headers['Content-Type'] ?? PROTO_CONTENT_TYPE
    init.method = opts.method ?? 'POST'
    init.body = isMessageBody(opts.body) ? opts.body.type.encode(opts.body.value) : opts.body
  } else {
    init.method = opts.method ?? 'GET'
  }
  return init
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** Run `fetch`, applying timeout + retry, and return the response (or throw `HttpError`). */
async function fetchResponse(url: string, opts: ProtoFetchOptions, accept: string): Promise<FetchResponse> {
  const fetchImpl = resolveFetch(opts)
  const init = buildInit(opts, accept)
  const idempotent = init.body == null
  const max = idempotent ? opts.retry?.max ?? 0 : 0
  const baseDelay = opts.retry?.baseDelayMs ?? 200

  for (let attempt = 0; ; attempt += 1) {
    let timer: ReturnType<typeof setTimeout> | undefined
    let requestInit = init
    if (opts.timeoutMs != null && opts.signal == null) {
      const controller = new AbortController()
      timer = setTimeout(() => controller.abort(), opts.timeoutMs)
      requestInit = { ...init, signal: controller.signal }
    }
    try {
      const res = await fetchImpl(url, requestInit)
      if (res.ok) return res
      if (attempt < max && (res.status === 429 || res.status >= 500)) {
        await delay(baseDelay * 2 ** attempt)
        continue
      }
      let text: string | undefined
      try {
        text = await res.text()
      } catch {
        text = undefined
      }
      throw new HttpError(res.status, url, text)
    } catch (err) {
      if (err instanceof HttpError) throw err
      if (attempt < max) {
        await delay(baseDelay * 2 ** attempt)
        continue
      }
      throw err
    } finally {
      if (timer != null) clearTimeout(timer)
    }
  }
}

/**
 * Call an endpoint that returns a single protobuf message and decode it natively.
 *
 * @param url          The request URL.
 * @param responseType The message type to decode the response into.
 * @param opts         Method/headers/body, timeout, retry, abort signal, fetch override.
 */
export async function protoFetch<Resp>(
  url: string,
  responseType: MessageType<Resp>,
  opts: ProtoFetchOptions = {}
): Promise<Resp> {
  const res = await fetchResponse(url, opts, PROTO_CONTENT_TYPE)
  return responseType.decode(await res.arrayBuffer())
}

/**
 * Call an endpoint that returns a length-delimited protobuf stream (`[varint length][message]…`)
 * and yield each message decoded natively. Frame splitting happens in native code; this only
 * carries the unconsumed tail across chunks.
 */
export async function* protoFetchStream<Resp>(
  url: string,
  responseType: MessageType<Resp>,
  opts: ProtoFetchOptions = {}
): AsyncGenerator<Resp> {
  const res = await fetchResponse(url, { ...opts }, PROTO_CONTENT_TYPE)
  const registry = getRegistry()

  const reader = res.body?.getReader?.()
  if (reader == null) {
    // No streaming body — buffer the whole response, then split delimited frames once.
    const all = new Uint8Array(await res.arrayBuffer())
    const result = registry.decodeDelimited(responseType.typeName, all.slice().buffer as ArrayBuffer)
    for (const json of result.messages) yield responseType.fromJSON(json)
    return
  }

  let tail: Uint8Array = new Uint8Array(0)
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    if (value != null && value.length > 0) {
      tail = concat(tail, value)
      const result = registry.decodeDelimited(responseType.typeName, tail.buffer as ArrayBuffer)
      for (const json of result.messages) yield responseType.fromJSON(json)
      tail = tail.slice(result.bytesConsumed) // compact: tail.buffer stays exact for the next call
    }
  }
}
