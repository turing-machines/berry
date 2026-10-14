# Native macOS candidate, derived from the pinned addon's BSD-2-Clause target.
# Both libwebrtc and this addon use the same compiler, SDK and system libc++.
cmake_minimum_required(VERSION 3.31)
project(berry_wrtc_tls_macos LANGUAGES C CXX)
if(NOT CMAKE_SYSTEM_NAME STREQUAL "Darwin" OR NOT CMAKE_OSX_ARCHITECTURES MATCHES "^(arm64|x86_64)$")
  message(FATAL_ERROR "This candidate requires one native macOS architecture")
endif()
foreach(required ADDON_SOURCE WEBRTC_SOURCE WEBRTC_BUILD NODE_HEADERS NODE_ADDON_API)
  if(NOT IS_DIRECTORY "${${required}}")
    message(FATAL_ERROR "Supply an existing absolute ${required} directory")
  endif()
endforeach()
find_package(Threads REQUIRED)
file(MAKE_DIRECTORY "${CMAKE_CURRENT_BINARY_DIR}/include")
file(CREATE_LINK "${WEBRTC_SOURCE}" "${CMAKE_CURRENT_BINARY_DIR}/include/webrtc" SYMBOLIC)
get_filename_component(WEBRTC_PARENT "${WEBRTC_SOURCE}" DIRECTORY)
file(GLOB_RECURSE ADDON_FILES CONFIGURE_DEPENDS "${ADDON_SOURCE}/src/*.cc")
add_library(wrtc SHARED ${ADDON_FILES})
set_target_properties(wrtc PROPERTIES PREFIX "" SUFFIX ".node" CXX_STANDARD 17 CXX_STANDARD_REQUIRED YES)
target_include_directories(wrtc SYSTEM PRIVATE
  "${NODE_HEADERS}" "${NODE_ADDON_API}" "${WEBRTC_SOURCE}" "${WEBRTC_PARENT}" "${CMAKE_CURRENT_BINARY_DIR}/include"
  "${WEBRTC_SOURCE}/third_party/abseil-cpp" "${WEBRTC_SOURCE}/third_party/libyuv/include")
target_include_directories(wrtc PRIVATE "${ADDON_SOURCE}")
target_compile_definitions(wrtc PRIVATE NAPI_VERSION=3 USE_BUILTIN_SW_CODECS WEBRTC_POSIX=1 WEBRTC_MAC WEBRTC_IOS)
target_compile_options(wrtc PRIVATE -fno-rtti -fvisibility=hidden -Wall -Wextra -Wpedantic
  -Wno-missing-field-initializers -Wno-uninitialized -Wno-unused-local-typedefs -Wno-unused-variable)
# Node resolves its own N-API/libuv symbols at load. Do not bind competing Node
# OpenSSL symbols or suppress the native ABI assertions in either source tree.
target_link_options(wrtc PRIVATE "LINKER:-undefined,dynamic_lookup")
target_link_libraries(wrtc PRIVATE Threads::Threads
  "${WEBRTC_BUILD}/obj/api/libjingle_peerconnection_api.a" "${WEBRTC_BUILD}/obj/libwebrtc.a" m)
foreach(framework AppKit AVFoundation ApplicationServices AudioToolbox CoreAudio CoreGraphics
    Foundation CoreFoundation CoreMedia CoreVideo VideoToolbox)
  find_library(${framework}_LIBRARY NAMES ${framework} REQUIRED)
  target_link_libraries(wrtc PRIVATE "${${framework}_LIBRARY}")
endforeach()
