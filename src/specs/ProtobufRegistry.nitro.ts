import type { HybridObject } from 'react-native-nitro-modules'

/**
 * The native Protocol Buffers codec.
 *
 * Backed by a single shared-C++ implementation (`HybridProtobufRegistry`) that wraps
 * Google's `libprotobuf` reflection runtime (`DescriptorPool` + `DynamicMessageFactory`).
 * One instance acts as a process-wide registry: load your compiled schema(s) once via
 * {@link loadDescriptorSet}, then encode/decode any message type they contain.
 *
 * The object boundary between JS and native is the **proto3 canonical JSON mapping**
 * (an official protobuf standard); wire bytes always travel as zero-copy `ArrayBuffer`s.
 * Prefer the `*Async` variants for large payloads so the work runs off the JS thread.
 *
 * @see https://protobuf.dev/programming-guides/proto3/#json
 */
export interface ProtobufRegistry
  extends HybridObject<{ ios: 'c++'; android: 'c++' }> {
  /**
   * Load a compiled `FileDescriptorSet` into the registry's descriptor pool.
   *
   * Produce the input with `protoc --descriptor_set_out=schema.bin --include_imports your.proto`
   * and ship the resulting bytes with your app (see `scripts/generate.ts`). Calling this more
   * than once is safe: files already present in the pool (matched by name) are skipped, so you
   * may split a schema across several descriptor sets.
   *
   * @param descriptor The binary `google.protobuf.FileDescriptorSet`.
   * @throws If the bytes are not a valid `FileDescriptorSet` or reference an unresolved import.
   */
  loadDescriptorSet(descriptor: ArrayBuffer): void

  /**
   * Whether a message type has been registered.
   * @param typeName Fully-qualified message name, e.g. `"my.pkg.Person"`.
   */
  hasMessageType(typeName: string): boolean

  /**
   * Encode a message to protobuf wire bytes.
   * @param typeName Fully-qualified message name, e.g. `"my.pkg.Person"`.
   * @param json     The message as a proto3-canonical-JSON string.
   * @returns Newly allocated, owning `ArrayBuffer` holding the serialized message.
   * @throws If `typeName` is unknown or `json` does not match the message shape.
   */
  encode(typeName: string, json: string): ArrayBuffer

  /**
   * Decode protobuf wire bytes to a proto3-canonical-JSON string.
   * @param typeName Fully-qualified message name, e.g. `"my.pkg.Person"`.
   * @param bytes    The serialized message.
   * @throws If `typeName` is unknown or `bytes` are not a valid encoding of it.
   */
  decode(typeName: string, bytes: ArrayBuffer): string

  /** Off-JS-thread variant of {@link encode} for large payloads. */
  encodeAsync(typeName: string, json: string): Promise<ArrayBuffer>

  /** Off-JS-thread variant of {@link decode} for large payloads. */
  decodeAsync(typeName: string, bytes: ArrayBuffer): Promise<string>
}
