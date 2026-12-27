cmake_minimum_required(VERSION 3.5.0)
project(musepi_linux_vm LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

add_library(musepi_linux_vm SHARED
    uml_disk.cpp
    musepi_uml_runtime.cpp
    napi_init.cpp
)

target_include_directories(musepi_linux_vm PRIVATE
    ${CMAKE_CURRENT_SOURCE_DIR}
)

target_compile_options(musepi_linux_vm PRIVATE
    -O2
    -fPIC
    -fvisibility=hidden
    -Wall
    -Wextra
)

target_link_options(musepi_linux_vm PRIVATE
    -Wl,-z,defs
    -Wl,-z,nodelete
    -Wl,--as-needed
)

target_link_libraries(musepi_linux_vm PUBLIC
    libace_napi.z.so
    libhilog_ndk.z.so
    libz.so
    dl
    pthread
)
