/** Thrown when an HTTP response has a non-2xx status. */
export class HttpError extends Error {
  readonly status: number
  readonly url: string
  /** The response body as text, when it was small enough to read for diagnostics. */
  readonly responseText?: string

  constructor(status: number, url: string, responseText?: string) {
    super(`protoFetch: HTTP ${status} for ${url}`)
    this.name = 'HttpError'
    this.status = status
    this.url = url
    this.responseText = responseText
  }
}
