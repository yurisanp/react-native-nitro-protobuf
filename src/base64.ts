// Minimal, dependency-free base64 -> ArrayBuffer decoder.
//
// React Native does not guarantee a global `atob`/`Buffer`, and binary assets are awkward to
// bundle, so generated descriptor sets are inlined as base64 strings (see `scripts/generate.ts`)
// and decoded here at startup.

const LOOKUP = new Uint8Array(256)
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
for (let i = 0; i < ALPHABET.length; i += 1) {
  LOOKUP[ALPHABET.charCodeAt(i)] = i
}

/** Decode a standard base64 string into a new `ArrayBuffer`. */
export function base64ToArrayBuffer(base64: string): ArrayBuffer {
  let length = base64.length
  if (length % 4 !== 0) {
    throw new Error('base64ToArrayBuffer: input length is not a multiple of 4')
  }

  let padding = 0
  if (length > 0 && base64[length - 1] === '=') padding += 1
  if (length > 1 && base64[length - 2] === '=') padding += 1

  const byteLength = (length / 4) * 3 - padding
  const bytes = new Uint8Array(byteLength)

  let p = 0
  for (let i = 0; i < length; i += 4) {
    const c0 = LOOKUP[base64.charCodeAt(i)]!
    const c1 = LOOKUP[base64.charCodeAt(i + 1)]!
    const c2 = LOOKUP[base64.charCodeAt(i + 2)]!
    const c3 = LOOKUP[base64.charCodeAt(i + 3)]!

    if (p < byteLength) bytes[p++] = (c0 << 2) | (c1 >> 4)
    if (p < byteLength) bytes[p++] = ((c1 & 15) << 4) | (c2 >> 2)
    if (p < byteLength) bytes[p++] = ((c2 & 3) << 6) | c3
  }

  return bytes.buffer
}
