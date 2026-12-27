/* SPDX-License-Identifier: MIT
 * MusePi host-side declaration of the uml-ohos shell worker launch interface (ABI v19).
 * Mirrors harmoninux/HiSH deps/uml/abi/uml_worker_abi.h (MIT). MusePi loads
 * libuml_shell_worker.so dynamically via dlopen() and never links or embeds GPL-2.0 source.
 */
#ifndef MUSEPI_UML_WORKER_ABI_H
#define MUSEPI_UML_WORKER_ABI_H

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define MUSEPI_UML_SHELL_ABI_VERSION 19
#define MUSEPI_UML_MAX_GUEST_ARGS 48U
#define MUSEPI_UML_MAX_GUEST_ARG_BYTES 512U
#define MUSEPI_UML_MAX_CPUS 16U
#define MUSEPI_UML_SHARE_SLOTS 2
#define MUSEPI_UML_MAX_HOST_FORWARDS 16U
#define MUSEPI_UML_MAX_HOST_FORWARD_BYTES 128U

typedef struct musepi_uml_diagnostics {
    int verify_image;
    int inject_disk_write_error;
    int virtio_console;
    const char *scratch_disk_path;
} MusepiUmlDiagnostics;

typedef struct musepi_uml_aot_release {
    char id[96];
    uint8_t manifest_sha256[32];
    uint8_t system_sha256[32];
} MusepiUmlAotRelease;

typedef struct musepi_uml_session_args {
    uint32_t abi_version;
    int kernel_fd;
    int console_fd;
    int initramfs_fd;
    uint64_t initramfs_offset;
    uint64_t initramfs_length;
    const char *cache_dir;
    const char *disk_path;
    int hvc_console;
    const char *management_dir;
    int enable_network;
    int enable_vsock;
    int enable_audio;
    int scanout_fd;
    int scanout_notify_fd;
    uint32_t scanout_width;
    uint32_t scanout_height;
    uint32_t cpu_count;
    int keyboard_fd;
    int mouse_fd;
    int touch_fd;
    const char *readonly_disk_path;
    const MusepiUmlDiagnostics *diagnostics;
    int share_fds[MUSEPI_UML_SHARE_SLOTS];
    int control_fd;
    uint32_t control_port;
    uint32_t control_timeout_ms;
    uint64_t guest_memory_bytes;
    uint32_t guest_arg_count;
    const char *const *guest_args;
    uint32_t host_forward_count;
    char host_forwards[MUSEPI_UML_MAX_HOST_FORWARDS][MUSEPI_UML_MAX_HOST_FORWARD_BYTES];
    MusepiUmlAotRelease aot_release;
} MusepiUmlSessionArgs;

#define MUSEPI_UML_REPORT_VERSION 4
typedef struct musepi_uml_exit_report {
    int32_t version;
    int32_t error;
    int32_t entry;
    int32_t shutdown;
} MusepiUmlExitReport;

typedef struct musepi_uml_media {
    int fd;
    uint64_t offset;
    uint64_t length;
} MusepiUmlMedia;

#define MUSEPI_UML_LAUNCH_VERSION 3
#define MUSEPI_UML_WORKER_ENTRY "UmlWorkerRun"
typedef struct musepi_uml_launch_request {
    uint32_t version;
    uint32_t size;
    MusepiUmlSessionArgs session;
    int report_fd;
    const char *disk_directory;
    const char *disk_name;
    MusepiUmlMedia disk_seed;
    uint64_t disk_size;
    uint64_t legacy_disk_size;
    const char *grow_filesystem_arg;
} MusepiUmlLaunchRequest;

typedef void (*MusepiUmlWorkerEntry)(const MusepiUmlLaunchRequest *request);

#ifdef __cplusplus
}
#endif

#endif
