// Test double for the native module. The fake registry faithfully round-trips the
// proto3-JSON string through an ArrayBuffer, so tests can assert that the JS wrapper
// applies the codec and the ArrayBuffer boundary correctly (without a native build).
const encoder = new TextEncoder()
const decoder = new TextDecoder()

const fakeRegistry = {
  loadDescriptorSet: (_descriptor: ArrayBuffer): void => {},
  hasMessageType: (_typeName: string): boolean => true,
  encode: (_typeName: string, json: string): ArrayBuffer =>
    encoder.encode(json).buffer as ArrayBuffer,
  decode: (_typeName: string, bytes: ArrayBuffer): string =>
    decoder.decode(bytes),
  encodeAsync: async (_typeName: string, json: string): Promise<ArrayBuffer> =>
    encoder.encode(json).buffer as ArrayBuffer,
  decodeAsync: async (_typeName: string, bytes: ArrayBuffer): Promise<string> =>
    decoder.decode(bytes),
  // Mirrors the native length-delimited decoder over the mock's UTF-8-JSON encoding:
  // reads [varint length][json] frames, returns the JSON strings + bytes consumed.
  decodeDelimited: (
    _typeName: string,
    bytes: ArrayBuffer
  ): { messages: string[]; bytesConsumed: number } => {
    const u8 = new Uint8Array(bytes)
    const messages: string[] = []
    let offset = 0
    while (offset < u8.length) {
      let shift = 0
      let length = 0
      let pos = offset
      let byte = 0
      do {
        if (pos >= u8.length) return { messages, bytesConsumed: offset } // partial varint
        byte = u8[pos++]!
        length |= (byte & 0x7f) << shift
        shift += 7
      } while ((byte & 0x80) !== 0)
      length >>>= 0
      if (u8.length - pos < length) break // partial message
      messages.push(decoder.decode(u8.subarray(pos, pos + length)))
      offset = pos + length
    }
    return { messages, bytesConsumed: offset }
  },
}

export const NitroModules = {
  createHybridObject: <T>(_name: string): T => fakeRegistry as unknown as T,
}
