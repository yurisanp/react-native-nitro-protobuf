///
/// HybridProtobufRegistry.hpp
/// Shared-C++ implementation of the `ProtobufRegistry` Nitro HybridObject.
///

#pragma once

#include "HybridProtobufRegistrySpec.hpp"

#include <cstdint>
#include <memory>
#include <mutex>
#include <string>
#include <unordered_set>
#include <vector>

#include <google/protobuf/descriptor.h>
#include <google/protobuf/descriptor_database.h>
#include <google/protobuf/dynamic_message.h>

namespace margelo::nitro::protobuf {

/**
 * Concrete protobuf codec backed by Google's `libprotobuf` reflection runtime.
 *
 * A `SimpleDescriptorDatabase` accumulates every `FileDescriptorProto` that is loaded,
 * and a single `DescriptorPool` (with that database as its fallback) resolves message
 * types lazily — so descriptor sets can be loaded in any order and imports resolve on
 * demand. `DynamicMessage` instances are produced through a shared `DynamicMessageFactory`.
 *
 * The descriptor pool with a fallback database mutates internal caches on lookup and is
 * therefore not thread-safe; all pool/database access is guarded by `_mutex`. The heavy
 * serialization work (parse/serialize/JSON) runs outside the lock.
 */
class HybridProtobufRegistry final : public HybridProtobufRegistrySpec {
public:
  HybridProtobufRegistry();

public:
  void loadDescriptorSet(const std::shared_ptr<ArrayBuffer>& descriptor) override;
  bool hasMessageType(const std::string& typeName) override;
  std::shared_ptr<ArrayBuffer> encode(const std::string& typeName, const std::string& json) override;
  std::string decode(const std::string& typeName, const std::shared_ptr<ArrayBuffer>& bytes) override;
  std::shared_ptr<Promise<std::shared_ptr<ArrayBuffer>>> encodeAsync(const std::string& typeName, const std::string& json) override;
  std::shared_ptr<Promise<std::string>> decodeAsync(const std::string& typeName, const std::shared_ptr<ArrayBuffer>& bytes) override;
  DelimitedDecodeResult decodeDelimited(const std::string& typeName, const std::shared_ptr<ArrayBuffer>& bytes) override;

private:
  /// Serialize a proto3-JSON message into protobuf wire bytes. Thread-safe.
  std::vector<uint8_t> encodeToBytes(const std::string& typeName, const std::string& json);
  /// Deserialize protobuf wire bytes into a proto3-JSON string. Thread-safe.
  std::string decodeFromBytes(const std::string& typeName, const uint8_t* data, size_t size);
  /// Look up a message descriptor under `_mutex`, throwing if it is unknown.
  const google::protobuf::Descriptor* findMessageOrThrow(const std::string& typeName);

  std::shared_ptr<HybridProtobufRegistry> sharedThis();

private:
  std::mutex _mutex;
  google::protobuf::SimpleDescriptorDatabase _database;
  std::unordered_set<std::string> _loadedFiles;
  std::unique_ptr<google::protobuf::DescriptorPool> _pool;
  google::protobuf::DynamicMessageFactory _factory;
};

} // namespace margelo::nitro::protobuf
