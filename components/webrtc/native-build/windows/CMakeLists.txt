# Windows x64 candidate from the same pinned addon and WebRTC sources.
# Cross-compilation requires the explicit SDK, Clang and corrected LLD recipe.
cmake_minimum_required(VERSION 3.31)
project(berry_wrtc_tls_windows LANGUAGES C CXX)
if(NOT CMAKE_SYSTEM_NAME STREQUAL "Windows" OR NOT CMAKE_SYSTEM_PROCESSOR STREQUAL "AMD64")
  message(FATAL_ERROR "This candidate target requires Windows x64")
endif()
foreach(required ADDON_SOURCE WEBRTC_SOURCE WEBRTC_BUILD NODE_HEADERS NODE_ADDON_API WINDOWS_SYSROOT)
  if(NOT IS_DIRECTORY "${${required}}")
    message(FATAL_ERROR "Supply an existing absolute ${required} directory")
  endif()
endforeach()
foreach(required NODE_IMPORT_LIBRARY NODE_DELAY_HOOK)
  if(NOT EXISTS "${${required}}")
    message(FATAL_ERROR "Supply the pinned ${required} file")
  endif()
endforeach()
file(MAKE_DIRECTORY "${CMAKE_CURRENT_BINARY_DIR}/include")
file(CREATE_LINK "${WEBRTC_SOURCE}" "${CMAKE_CURRENT_BINARY_DIR}/include/webrtc" SYMBOLIC)
get_filename_component(WEBRTC_PARENT "${WEBRTC_SOURCE}" DIRECTORY)
file(GLOB_RECURSE ADDON_FILES CONFIGURE_DEPENDS "${ADDON_SOURCE}/src/*.cc")
file(GLOB LIBCXX_OBJECTS "${WEBRTC_BUILD}/obj/buildtools/third_party/libc++/libc++/*.obj")
if(NOT LIBCXX_OBJECTS)
  message(FATAL_ERROR "Build WebRTC and its pinned libc++ before configuring the addon")
endif()
add_library(wrtc SHARED ${ADDON_FILES} "${NODE_DELAY_HOOK}" ${LIBCXX_OBJECTS})
set_target_properties(wrtc PROPERTIES PREFIX "" SUFFIX ".node" CXX_STANDARD 17 CXX_STANDARD_REQUIRED YES
  MSVC_RUNTIME_LIBRARY MultiThreaded)
target_include_directories(wrtc BEFORE PRIVATE
  "${WEBRTC_SOURCE}/buildtools/third_party/libc++/trunk/include"
  "${WEBRTC_SOURCE}/buildtools/third_party/libc++")
target_include_directories(wrtc SYSTEM PRIVATE
  "${NODE_HEADERS}" "${NODE_ADDON_API}" "${WEBRTC_SOURCE}" "${WEBRTC_PARENT}" "${CMAKE_CURRENT_BINARY_DIR}/include"
  "${WEBRTC_SOURCE}/third_party/abseil-cpp" "${WEBRTC_SOURCE}/third_party/libyuv/include")
target_include_directories(wrtc PRIVATE "${ADDON_SOURCE}")
target_compile_definitions(wrtc PRIVATE NAPI_VERSION=3 USE_BUILTIN_SW_CODECS WEBRTC_WIN
  _WINSOCKAPI_ INCL_EXTRA_HTON_FUNCTIONS NOGDI NOMINMAX WIN32_LEAN_AND_MEAN
  _LIBCPP_ABI_NAMESPACE=Cr _LIBCPP_ABI_VERSION=2 _LIBCPP_DISABLE_VISIBILITY_ANNOTATIONS
  _LIBCPP_ENABLE_NODISCARD _LIBCPP_NO_AUTO_LINK)
target_compile_options(wrtc PRIVATE /GR- /Brepro -fmsc-version=1916 -fcomplete-member-pointers
  "/winsysroot${WINDOWS_SYSROOT}")
target_link_options(wrtc PRIVATE "/winsysroot:${WINDOWS_SYSROOT}" /MANIFEST:NO /Brepro
  /DELAYLOAD:node.exe /defaultlib:libcmt /defaultlib:libcpmt /nodefaultlib:libc++ /nodefaultlib:c++)
target_link_libraries(wrtc PRIVATE
  "${WEBRTC_BUILD}/obj/api/libjingle_peerconnection_api.lib" "${WEBRTC_BUILD}/obj/webrtc.lib" "${NODE_IMPORT_LIBRARY}"
  dmoguids.lib msdmo.lib secur32.lib winmm.lib wmcodecdspuuid.lib ws2_32.lib Iphlpapi.lib delayimp.lib)
