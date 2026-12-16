#!/bin/bash
set -euo pipefail
cd /work
prefix=/work/prefix
mkdir -p "$prefix/include" "$prefix/lib" out
jobs="${BERRY_WORKLOAD_WORKERS:?}"
export CFLAGS='-Oz'
export CXXFLAGS='-Oz'
export SOURCE_DATE_EPOCH=1791936000
emcmake cmake -S "$BERRY_VENDOR_ZLIB" -B zlib-build -DCMAKE_INSTALL_PREFIX="$prefix" -DCMAKE_BUILD_TYPE=MinSizeRel -DZLIB_BUILD_TESTING=OFF -DZLIB_BUILD_SHARED=OFF
cmake --build zlib-build --parallel "$jobs"
cmake --install zlib-build
(cd "$BERRY_VENDOR_BZIP2" && make -j"$jobs" CC=emcc AR=emar RANLIB=emranlib CFLAGS='-Oz -D_FILE_OFFSET_BITS=64' libbz2.a)
cp "$BERRY_VENDOR_BZIP2/libbz2.a" "$prefix/lib/"
cp "$BERRY_VENDOR_BZIP2/bzlib.h" "$prefix/include/"
emcmake cmake -S "$BERRY_VENDOR_XZ" -B xz-build -DCMAKE_INSTALL_PREFIX="$prefix" -DCMAKE_BUILD_TYPE=MinSizeRel -DBUILD_SHARED_LIBS=OFF -DBUILD_TESTING=OFF -DXZ_THREADS=no -DXZ_NLS=OFF -DXZ_TOOL_XZ=OFF -DXZ_TOOL_XZDEC=OFF -DXZ_TOOL_LZMADEC=OFF -DXZ_TOOL_LZMAINFO=OFF -DXZ_TOOL_SCRIPTS=OFF -DXZ_DOC=OFF
cmake --build xz-build --parallel "$jobs"
cmake --install xz-build
emcmake cmake -S "$BERRY_VENDOR_ZSTD/build/cmake" -B zstd-build -DCMAKE_INSTALL_PREFIX="$prefix" -DCMAKE_BUILD_TYPE=MinSizeRel -DZSTD_BUILD_SHARED=OFF -DZSTD_BUILD_PROGRAMS=OFF -DZSTD_BUILD_TESTS=OFF -DZSTD_MULTITHREAD_SUPPORT=OFF
cmake --build zstd-build --parallel "$jobs"
cmake --install zstd-build

# This target has no OS processes or host filesystem. The 7z writer uses
# Emscripten's private MEMFS for its temporary stream; no NODEFS is linked.
# Detection against libc stubs must not enable external-program filters.
emcmake cmake -S "$BERRY_VENDOR_LIBARCHIVE" -B archive-build -DCMAKE_INSTALL_PREFIX="$prefix" -DCMAKE_PREFIX_PATH="$prefix" -DCMAKE_BUILD_TYPE=MinSizeRel -DBUILD_SHARED_LIBS=OFF -DENABLE_TEST=OFF -DENABLE_TAR=OFF -DENABLE_CPIO=OFF -DENABLE_CAT=OFF -DENABLE_UNZIP=OFF -DENABLE_ACL=OFF -DENABLE_XATTR=OFF -DENABLE_OPENSSL=OFF -DENABLE_MBEDTLS=OFF -DENABLE_NETTLE=OFF -DENABLE_CNG=OFF -DENABLE_MD=OFF -DENABLE_LIBB2=OFF -DENABLE_LZ4=OFF -DENABLE_LZO=OFF -DENABLE_LIBXML2=OFF -DENABLE_BSDXML=OFF -DENABLE_EXPAT=OFF -DENABLE_PCREPOSIX=OFF -DENABLE_PCRE2POSIX=OFF \
 -DZLIB_INCLUDE_DIR="$prefix/include" -DZLIB_LIBRARY="$prefix/lib/libz.a" \
 -DBZIP2_INCLUDE_DIR="$prefix/include" -DBZIP2_LIBRARY_RELEASE="$prefix/lib/libbz2.a" \
 -DLIBLZMA_INCLUDE_DIR="$prefix/include" -DLIBLZMA_LIBRARY="$prefix/lib/liblzma.a" \
 -DZSTD_INCLUDE_DIR="$prefix/include" -DZSTD_LIBRARY="$prefix/lib/libzstd.a" \
 -DHAVE_WAITPID=OFF -DHAVE_FORK=OFF -DHAVE_VFORK=OFF -DHAVE_POSIX_SPAWNP=OFF
cmake --build archive-build --parallel "$jobs"
cmake --install archive-build

# The native arena includes the input, metadata and codec dictionaries. malloc
# must fail at this bound; Emscripten's default growing heap is not an allowance.
# SINGLE_FILE keeps initialization offline inside the existing passive worker.
emcc --no-entry "$prefix/lib/libarchive.a" "$prefix/lib/liblzma.a" "$prefix/lib/libbz2.a" "$prefix/lib/libzstd.a" "$prefix/lib/libz.a" -Oz -o out/libarchive.mjs --emit-tsd libarchive.d.ts \
 -sMODULARIZE=1 -sEXPORT_ES6=1 -sSINGLE_FILE=1 -sENVIRONMENT=web,worker,node -sFILESYSTEM=1 -sALLOW_MEMORY_GROWTH=1 -sMAXIMUM_MEMORY=268435456 -sINITIAL_MEMORY=16777216 -sSTACK_SIZE=1048576 -sABORTING_MALLOC=0 \
 -sEXPORTED_FUNCTIONS=@exports.json -sEXPORTED_RUNTIME_METHODS='["ccall","UTF8ToString","HEAPU8","HEAPU32"]' -sINCOMING_MODULE_JS_API='["wasmBinary","print","printErr","onAbort"]'
cp /emsdk/upstream/emscripten/LICENSE out/LICENSE.emscripten
cp /emsdk/upstream/emscripten/system/lib/libc/musl/COPYRIGHT out/LICENSE.musl
cp /emsdk/upstream/emscripten/system/lib/compiler-rt/LICENSE.TXT out/LICENSE.compiler-rt
