// Standalone validation harness that mirrors the exact dynamic-codec algorithm used by
// cpp/HybridProtobufRegistry.cpp (SimpleDescriptorDatabase + DescriptorPool +
// DynamicMessageFactory + proto3-JSON <-> wire), built against the system libprotobuf.
//
//   harness <desc> <type> encode   <json_in>  <bin_out>
//   harness <desc> <type> decode   <bin_in>                 -> prints JSON
//   harness <desc> <type> roundtrip <json_in>               -> prints JSON
#include <fstream>
#include <iostream>
#include <memory>
#include <sstream>
#include <string>
#include <vector>

#include <google/protobuf/descriptor.h>
#include <google/protobuf/descriptor.pb.h>
#include <google/protobuf/descriptor_database.h>
#include <google/protobuf/dynamic_message.h>
#include <google/protobuf/io/coded_stream.h>
#include <google/protobuf/message.h>
#include <google/protobuf/util/json_util.h>

namespace gpb = google::protobuf;

static std::string readFile(const std::string& path) {
  std::ifstream in(path, std::ios::binary);
  std::stringstream ss;
  ss << in.rdbuf();
  return ss.str();
}

static void writeFile(const std::string& path, const std::string& data) {
  std::ofstream out(path, std::ios::binary);
  out.write(data.data(), static_cast<std::streamsize>(data.size()));
}

int main(int argc, char** argv) {
  if (argc < 4) {
    std::cerr << "usage: harness <desc> <type> <mode> ...\n";
    return 2;
  }
  const std::string descPath = argv[1];
  const std::string typeName = argv[2];
  const std::string mode = argv[3];

  gpb::FileDescriptorSet set;
  if (!set.ParseFromString(readFile(descPath))) {
    std::cerr << "failed to parse FileDescriptorSet\n";
    return 1;
  }

  gpb::SimpleDescriptorDatabase db;
  for (const auto& file : set.file()) db.Add(file);
  gpb::DescriptorPool pool(&db);
  gpb::DynamicMessageFactory factory;

  const gpb::Descriptor* descriptor = pool.FindMessageTypeByName(typeName);
  if (descriptor == nullptr) {
    std::cerr << "unknown message type: " << typeName << "\n";
    return 1;
  }

  if (mode == "encode") {
    std::unique_ptr<gpb::Message> msg(factory.GetPrototype(descriptor)->New());
    auto st = gpb::util::JsonStringToMessage(readFile(argv[4]), msg.get());
    if (!st.ok()) { std::cerr << "json->msg: " << st.message() << "\n"; return 1; }
    std::string bytes;
    (void)msg->SerializeToString(&bytes);
    writeFile(argv[5], bytes);
    return 0;
  }

  if (mode == "decode" || mode == "roundtrip") {
    std::unique_ptr<gpb::Message> msg(factory.GetPrototype(descriptor)->New());
    std::string bytes;
    if (mode == "decode") {
      bytes = readFile(argv[4]);
    } else {
      auto st = gpb::util::JsonStringToMessage(readFile(argv[4]), msg.get());
      if (!st.ok()) { std::cerr << "json->msg: " << st.message() << "\n"; return 1; }
      (void)msg->SerializeToString(&bytes);
    }
    if (!msg->ParseFromString(bytes)) { std::cerr << "parse failed\n"; return 1; }
    std::string json;
    auto st = gpb::util::MessageToJsonString(*msg, &json);
    if (!st.ok()) { std::cerr << "msg->json: " << st.message() << "\n"; return 1; }
    std::cout << json << std::endl;
    return 0;
  }

  if (mode == "decode-delimited") {
    // Mirrors HybridProtobufRegistry::decodeDelimited: read whole [varint len][msg] frames.
    const std::string buf = readFile(argv[4]);
    const uint8_t* data = reinterpret_cast<const uint8_t*>(buf.data());
    const size_t size = buf.size();
    size_t offset = 0;
    while (offset < size) {
      gpb::io::CodedInputStream coded(data + offset, static_cast<int>(size - offset));
      uint32_t length = 0;
      if (!coded.ReadVarint32(&length)) break;
      const size_t prefixSize = static_cast<size_t>(coded.CurrentPosition());
      if (size - offset - prefixSize < length) break;
      std::unique_ptr<gpb::Message> msg(factory.GetPrototype(descriptor)->New());
      if (!msg->ParseFromArray(data + offset + prefixSize, static_cast<int>(length))) {
        std::cerr << "frame parse failed\n";
        return 1;
      }
      std::string json;
      auto st = gpb::util::MessageToJsonString(*msg, &json);
      if (!st.ok()) { std::cerr << "msg->json: " << st.message() << "\n"; return 1; }
      std::cout << json << "\n";
      offset += prefixSize + length;
    }
    std::cout << "CONSUMED " << offset << std::endl;
    return 0;
  }

  std::cerr << "unknown mode: " << mode << "\n";
  return 2;
}
