import type { MessageType } from '../createMessageType'
import { protoFetch, protoFetchStream } from './protoFetch'
import type { FetchLike, ProtoFetchOptions } from './protoFetch'

export interface ProtoFetchClientConfig {
  /** Prepended to each call's path. */
  baseUrl?: string
  /** Default headers merged into every request. */
  headers?: Record<string, string>
  /** Default fetch implementation for this client. */
  fetch?: FetchLike
  /** Async hook returning headers to merge per request, e.g. a bearer token. */
  auth?: () => Promise<Record<string, string>> | Record<string, string>
  /** Default retry policy. */
  retry?: { max: number; baseDelayMs?: number }
  /** Default per-request timeout. */
  timeoutMs?: number
}

/** A small client that binds a base URL, default headers, and an auth hook to the protoFetch helpers. */
export interface ProtoFetchClient {
  fetch<Resp>(path: string, responseType: MessageType<Resp>, opts?: ProtoFetchOptions): Promise<Resp>
  fetchStream<Resp>(
    path: string,
    responseType: MessageType<Resp>,
    opts?: ProtoFetchOptions
  ): AsyncIterable<Resp>
}

function joinUrl(baseUrl: string | undefined, path: string): string {
  if (!baseUrl) return path
  if (/^https?:\/\//.test(path)) return path
  return baseUrl.replace(/\/$/, '') + (path.startsWith('/') ? path : `/${path}`)
}

/** Create a {@link ProtoFetchClient}. */
export function createProtoFetchClient(config: ProtoFetchClientConfig = {}): ProtoFetchClient {
  async function mergeOptions(opts?: ProtoFetchOptions): Promise<ProtoFetchOptions> {
    const authHeaders = config.auth != null ? await config.auth() : undefined
    return {
      ...opts,
      fetch: opts?.fetch ?? config.fetch,
      retry: opts?.retry ?? config.retry,
      timeoutMs: opts?.timeoutMs ?? config.timeoutMs,
      headers: { ...config.headers, ...authHeaders, ...opts?.headers },
    }
  }

  return {
    async fetch(path, responseType, opts) {
      return protoFetch(joinUrl(config.baseUrl, path), responseType, await mergeOptions(opts))
    },
    async *fetchStream(path, responseType, opts) {
      yield* protoFetchStream(joinUrl(config.baseUrl, path), responseType, await mergeOptions(opts))
    },
  }
}
