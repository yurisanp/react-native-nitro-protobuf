import { base64ToArrayBuffer } from '../base64'

describe('base64ToArrayBuffer', () => {
  it.each([0, 1, 2, 3, 4, 5, 16, 255, 1024])(
    'round-trips %i random bytes against Buffer',
    (n) => {
      const bytes = new Uint8Array(n)
      for (let i = 0; i < n; i += 1) bytes[i] = (i * 37 + 11) & 0xff
      const base64 = Buffer.from(bytes).toString('base64')
      const decoded = new Uint8Array(base64ToArrayBuffer(base64))
      expect(Array.from(decoded)).toEqual(Array.from(bytes))
    }
  )

  it('decodes a known vector', () => {
    expect(Array.from(new Uint8Array(base64ToArrayBuffer('AAECAw==')))).toEqual([0, 1, 2, 3])
  })

  it('rejects malformed input', () => {
    expect(() => base64ToArrayBuffer('abc')).toThrow(/multiple of 4/)
  })
})
