cmake_minimum_required(VERSION 3.22.1)
project(NitroProtobuf)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

# ----------------------------------------------------------------------------------
# Full libprotobuf runtime (reflection + DynamicMessage), built from source for the NDK.
# This is the heaviest part of the build; pin the version and keep it in sync with iOS.
# To swap for a prebuilt: replace this block with `find_package(protobuf CONFIG REQUIRED)`.
# ----------------------------------------------------------------------------------
include(FetchContent)
set(protobuf_BUILD_TESTS OFF CACHE BOOL "" FORCE)
set(protobuf_BUILD_PROTOC_BINARIES OFF CACHE BOOL "" FORCE)
set(protobuf_BUILD_LIBUPB OFF CACHE BOOL "" FORCE)
set(protobuf_INSTALL OFF CACHE BOOL "" FORCE)
set(protobuf_ABSL_PROVIDER "module" CACHE STRING "" FORCE)
set(ABSL_PROPAGATE_CXX_STD ON CACHE BOOL "" FORCE)
FetchContent_Declare(
  protobuf
  GIT_REPOSITORY https://github.com/protocolbuffers/protobuf.git
  GIT_TAG v27.3
  GIT_SHALLOW TRUE
)
FetchContent_MakeAvailable(protobuf)

# Our own implementation. The Nitrogen-generated sources are added by the include() below.
add_library(NitroProtobuf SHARED
  ../cpp/HybridProtobufRegistry.cpp
)

# Adds generated sources, NitroModules/JSI/fbjni links, and the BUILDING_* define.
include(${CMAKE_SOURCE_DIR}/../nitrogen/generated/android/NitroProtobuf+autolinking.cmake)

target_include_directories(NitroProtobuf PRIVATE ../cpp)
target_link_libraries(NitroProtobuf protobuf::libprotobuf)
