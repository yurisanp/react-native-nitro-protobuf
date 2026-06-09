import { NitroModules } from 'react-native-nitro-modules'
import { base64ToArrayBuffer } from './base64'
import type { ProtobufRegistry } from './specs/ProtobufRegistry.nitro'

let registry: ProtobufRegistry | undefined

/**
 * The process-wide native protobuf registry (lazily created on first use).
 *
 * You normally don't need this directly — load your schema with {@link loadDescriptorSet}
 * and work through {@link createMessageType}. It is exposed for advanced use such as
 * `hasMessageType` checks or calling the codec dynamically.
 */
export function getRegistry(): ProtobufRegistry {
  if (registry == null) {
    registry = NitroModules.createHybridObject<ProtobufRegistry>('ProtobufRegistry')
  }
  return registry
}

/**
 * Load a compiled `FileDescriptorSet` (from `protoc --descriptor_set_out --include_imports`)
 * into the registry. Call this once at startup before encoding/decoding. Safe to call
 * multiple times with different sets — files already present are skipped.
 */
export function loadDescriptorSet(descriptor: ArrayBuffer): void {
  getRegistry().loadDescriptorSet(descriptor)
}

/**
 * Load a base64-encoded `FileDescriptorSet` (as emitted by `scripts/generate.ts` into
 * `bundle.ts`). Convenience over {@link loadDescriptorSet} for descriptors inlined in the
 * JS bundle.
 */
export function loadDescriptorBundle(base64: string): void {
  getRegistry().loadDescriptorSet(base64ToArrayBuffer(base64))
}

/** Whether a fully-qualified message type (e.g. `"my.pkg.Person"`) has been registered. */
export function hasMessageType(typeName: string): boolean {
  return getRegistry().hasMessageType(typeName)
}
