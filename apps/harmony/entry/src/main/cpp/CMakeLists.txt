cmake_minimum_required(VERSION 3.5.0)
project(musepi_linux_vm LANGUAGES C CXX)

set(TINYEMU_DIR "${CMAKE_CURRENT_SOURCE_DIR}/third_party/tinyemu")

set(TINYEMU_SOURCES
    ${TINYEMU_DIR}/virtio.c
    ${TINYEMU_DIR}/pci.c
    ${TINYEMU_DIR}/fs.c
    ${TINYEMU_DIR}/fs_disk.c
    ${TINYEMU_DIR}/cutils.c
    ${TINYEMU_DIR}/iomem.c
    ${TINYEMU_DIR}/simplefb.c
    ${TINYEMU_DIR}/riscv_machine.c
    ${TINYEMU_DIR}/softfp.c
    ${TINYEMU_DIR}/slirp/bootp.c
    ${TINYEMU_DIR}/slirp/cksum.c
    ${TINYEMU_DIR}/slirp/if.c
    ${TINYEMU_DIR}/slirp/ip_icmp.c
    ${TINYEMU_DIR}/slirp/ip_input.c
    ${TINYEMU_DIR}/slirp/ip_output.c
    ${TINYEMU_DIR}/slirp/mbuf.c
    ${TINYEMU_DIR}/slirp/misc.c
    ${TINYEMU_DIR}/slirp/sbuf.c
    ${TINYEMU_DIR}/slirp/slirp.c
    ${TINYEMU_DIR}/slirp/socket.c
    ${TINYEMU_DIR}/slirp/tcp_input.c
    ${TINYEMU_DIR}/slirp/tcp_output.c
    ${TINYEMU_DIR}/slirp/tcp_subr.c
    ${TINYEMU_DIR}/slirp/tcp_timer.c
    ${TINYEMU_DIR}/slirp/udp.c
)

add_library(tinyemu_cpu64 OBJECT ${TINYEMU_DIR}/riscv_cpu.c)
target_compile_definitions(tinyemu_cpu64 PRIVATE
    MAX_XLEN=64
    CONFIG_VERSION="2019-12-21"
    CONFIG_SLIRP
    CONFIG_RISCV_MAX_XLEN=64
    MUSEPI_OHOS_EMBED
    _FILE_OFFSET_BITS=64
    _LARGEFILE_SOURCE
    _GNU_SOURCE
)
target_include_directories(tinyemu_cpu64 PRIVATE ${TINYEMU_DIR})
target_compile_options(tinyemu_cpu64 PRIVATE -O2 -fPIC -fvisibility=hidden -w)

add_library(tinyemu_cpu32 OBJECT ${TINYEMU_DIR}/riscv_cpu.c)
target_compile_definitions(tinyemu_cpu32 PRIVATE
    MAX_XLEN=32
    CONFIG_VERSION="2019-12-21"
    CONFIG_SLIRP
    CONFIG_RISCV_MAX_XLEN=64
    MUSEPI_OHOS_EMBED
    _FILE_OFFSET_BITS=64
    _LARGEFILE_SOURCE
    _GNU_SOURCE
)
target_include_directories(tinyemu_cpu32 PRIVATE ${TINYEMU_DIR})
target_compile_options(tinyemu_cpu32 PRIVATE -O2 -fPIC -fvisibility=hidden -w)

add_library(tinyemu_core OBJECT ${TINYEMU_SOURCES})
target_compile_definitions(tinyemu_core PRIVATE
    CONFIG_VERSION="2019-12-21"
    CONFIG_SLIRP
    CONFIG_RISCV_MAX_XLEN=64
    MUSEPI_OHOS_EMBED
    _FILE_OFFSET_BITS=64
    _LARGEFILE_SOURCE
    _GNU_SOURCE
)
target_include_directories(tinyemu_core PRIVATE ${TINYEMU_DIR})
target_compile_options(tinyemu_core PRIVATE -O2 -fPIC -fvisibility=hidden -w)

add_library(musepi_linux_vm SHARED
    musepi_vm_runtime.c
    napi_init.cpp
    $<TARGET_OBJECTS:tinyemu_core>
    $<TARGET_OBJECTS:tinyemu_cpu64>
    $<TARGET_OBJECTS:tinyemu_cpu32>
)

target_compile_definitions(musepi_linux_vm PRIVATE
    CONFIG_VERSION="2019-12-21"
    CONFIG_SLIRP
    CONFIG_RISCV_MAX_XLEN=64
    MUSEPI_OHOS_EMBED
    _FILE_OFFSET_BITS=64
    _LARGEFILE_SOURCE
    _GNU_SOURCE
)
target_include_directories(musepi_linux_vm PRIVATE
    ${CMAKE_CURRENT_SOURCE_DIR}
    ${TINYEMU_DIR}
)
target_compile_options(musepi_linux_vm PRIVATE -O2 -fPIC -fvisibility=hidden -Wall -Wextra)
set_source_files_properties(napi_init.cpp PROPERTIES COMPILE_OPTIONS "-fno-exceptions;-fno-rtti")
set_target_properties(musepi_linux_vm PROPERTIES LINKER_LANGUAGE C)
target_link_options(musepi_linux_vm PRIVATE -Wl,-z,defs -Wl,-z,nodelete -Wl,--as-needed)

target_link_libraries(musepi_linux_vm PUBLIC
    libace_napi.z.so
    libhilog_ndk.z.so
    libz.so
    libnet_connection.so
    m
    pthread
)
