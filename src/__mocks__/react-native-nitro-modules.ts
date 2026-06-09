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
}

export const NitroModules = {
  createHybridObject: <T>(_name: string): T => fakeRegistry as unknown as T,
}
