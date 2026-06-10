///
/// HybridProtobufRegistry.cpp
///

#include "HybridProtobufRegistry.hpp"

#include <stdexcept>
#include <utility>

#include <google/protobuf/descriptor.pb.h>
#include <google/protobuf/io/coded_stream.h>
#include <google/protobuf/message.h>
#include <google/protobuf/util/json_util.h>

namespace margelo::nitro::protobuf {

namespace pb = google::protobuf;

HybridProtobufRegistry::HybridProtobufRegistry()
    : HybridObject(TAG),
      // A pool backed by a fallback database reports build errors to its (default) error
      // collector and returns nullptr from lookups rather than aborting the process.
      _pool(std::make_unique<pb::DescriptorPool>(&_database)) {}

std::shared_ptr<HybridProtobufRegistry> HybridProtobufRegistry::sharedThis() {
  return std::static_pointer_cast<HybridProtobufRegistry>(shared_from_this());
}

void HybridProtobufRegistry::loadDescriptorSet(const std::shared_ptr<ArrayBuffer>& descriptor) {
  if (descriptor == nullptr || descriptor->data() == nullptr) {
    throw std::runtime_error("loadDescriptorSet: descriptor buffer is null");
  }

  pb::FileDescriptorSet set;
  if (!set.ParseFromArray(descriptor->data(), static_cast<int>(descriptor->size()))) {
    throw std::runtime_error("loadDescriptorSet: bytes are not a valid FileDescriptorSet");
  }

  std::lock_guard<std::mutex> lock(_mutex);
  for (const pb::FileDescriptorProto& file : set.file()) {
    // Dedupe by file name so the same .proto can appear in several descriptor sets.
    if (!_loadedFiles.insert(file.name()).second) {
      continue;
    }
    if (!_database.Add(file)) {
      _loadedFiles.erase(file.name());
      throw std::runtime_error("loadDescriptorSet: failed to register file \"" + file.name() + "\"");
    }
  }
}

bool HybridProtobufRegistry::hasMessageType(const std::string& typeName) {
  std::lock_guard<std::mutex> lock(_mutex);
  return _pool->FindMessageTypeByName(typeName) != nullptr;
}

const pb::Descriptor* HybridProtobufRegistry::findMessageOrThrow(const std::string& typeName) {
  std::lock_guard<std::mutex> lock(_mutex);
  const pb::Descriptor* descriptor = _pool->FindMessageTypeByName(typeName);
  if (descriptor == nullptr) {
    throw std::runtime_error("Unknown protobuf message type: \"" + typeName +
                             "\". Did you load its descriptor set?");
  }
  return descriptor;
}

std::vector<uint8_t> HybridProtobufRegistry::encodeToBytes(const std::string& typeName,
                                                           const std::string& json) {
  const pb::Descriptor* descriptor = findMessageOrThrow(typeName);
  std::unique_ptr<pb::Message> message(_factory.GetPrototype(descriptor)->New());

  pb::util::JsonParseOptions parseOptions;
  parseOptions.ignore_unknown_fields = false;
  const absl::Status status = pb::util::JsonStringToMessage(json, message.get(), parseOptions);
  if (!status.ok()) {
    throw std::runtime_error("encode(" + typeName + "): invalid JSON for message: " +
                             std::string(status.message()));
  }

  std::vector<uint8_t> out(message->ByteSizeLong());
  if (!message->SerializeToArray(out.data(), static_cast<int>(out.size()))) {
    throw std::runtime_error("encode(" + typeName + "): serialization failed");
  }
  return out;
}

std::string HybridProtobufRegistry::decodeFromBytes(const std::string& typeName,
                                                    const uint8_t* data, size_t size) {
  const pb::Descriptor* descriptor = findMessageOrThrow(typeName);
  std::unique_ptr<pb::Message> message(_factory.GetPrototype(descriptor)->New());

  if (!message->ParseFromArray(data, static_cast<int>(size))) {
    throw std::runtime_error("decode(" + typeName + "): bytes are not a valid encoding of this message");
  }

  std::string json;
  pb::util::JsonPrintOptions printOptions;
  const absl::Status status = pb::util::MessageToJsonString(*message, &json, printOptions);
  if (!status.ok()) {
    throw std::runtime_error("decode(" + typeName + "): could not render JSON: " +
                             std::string(status.message()));
  }
  return json;
}

std::shared_ptr<ArrayBuffer> HybridProtobufRegistry::encode(const std::string& typeName,
                                                            const std::string& json) {
  return ArrayBuffer::move(encodeToBytes(typeName, json));
}

std::string HybridProtobufRegistry::decode(const std::string& typeName,
                                           const std::shared_ptr<ArrayBuffer>& bytes) {
  if (bytes == nullptr || bytes->data() == nullptr) {
    throw std::runtime_error("decode(" + typeName + "): input buffer is null");
  }
  return decodeFromBytes(typeName, bytes->data(), bytes->size());
}

std::shared_ptr<Promise<std::shared_ptr<ArrayBuffer>>> HybridProtobufRegistry::encodeAsync(
    const std::string& typeName, const std::string& json) {
  auto self = sharedThis();
  return Promise<std::shared_ptr<ArrayBuffer>>::async(
      [self, typeName, json]() -> std::shared_ptr<ArrayBuffer> {
        return ArrayBuffer::move(self->encodeToBytes(typeName, json));
      });
}

DelimitedDecodeResult HybridProtobufRegistry::decodeDelimited(const std::string& typeName,
                                                              const std::shared_ptr<ArrayBuffer>& bytes) {
  if (bytes == nullptr || bytes->data() == nullptr || bytes->size() == 0) {
    return DelimitedDecodeResult({}, 0);
  }

  const uint8_t* data = bytes->data();
  const size_t size = bytes->size();

  std::vector<std::string> messages;
  size_t offset = 0;
  while (offset < size) {
    // Read the varint length prefix of the next frame.
    gpb::io::CodedInputStream coded(data + offset, static_cast<int>(size - offset));
    uint32_t length = 0;
    if (!coded.ReadVarint32(&length)) {
      break; // varint split across the chunk boundary — keep the tail and wait for more.
    }
    const size_t prefixSize = static_cast<size_t>(coded.CurrentPosition());
    if (size - offset - prefixSize < length) {
      break; // message body not fully arrived yet.
    }
    messages.push_back(decodeFromBytes(typeName, data + offset + prefixSize, length));
    offset += prefixSize + length;
  }

  return DelimitedDecodeResult(std::move(messages), static_cast<double>(offset));
}

std::shared_ptr<Promise<std::string>> HybridProtobufRegistry::decodeAsync(
    const std::string& typeName, const std::shared_ptr<ArrayBuffer>& bytes) {
  if (bytes == nullptr || bytes->data() == nullptr) {
    throw std::runtime_error("decodeAsync(" + typeName + "): input buffer is null");
  }
  // `bytes` may be a JSArrayBuffer whose data is only valid on the JS thread, so copy it
  // here (synchronously) before handing the work off to a background thread.
  std::vector<uint8_t> owned(bytes->data(), bytes->data() + bytes->size());
  auto self = sharedThis();
  return Promise<std::string>::async(
      [self, typeName, owned = std::move(owned)]() -> std::string {
        return self->decodeFromBytes(typeName, owned.data(), owned.size());
      });
}

} // namespace margelo::nitro::protobuf
