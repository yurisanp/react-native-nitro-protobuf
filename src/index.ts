export {
  getRegistry,
  loadDescriptorSet,
  loadDescriptorBundle,
  hasMessageType,
} from './registry'
export { createMessageType } from './createMessageType'
export type { MessageType, ProtoJsonCodec } from './createMessageType'
export { base64ToArrayBuffer } from './base64'
export { protoFile } from './proto/builder'
export type {
  ProtoFileBuilder,
  MessageBuilder,
  EnumBuilder,
  OneofBuilder,
  ScalarType,
} from './proto/builder'
export type { ProtobufRegistry } from './specs/ProtobufRegistry.nitro'
