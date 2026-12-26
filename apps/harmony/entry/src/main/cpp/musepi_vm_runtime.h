#ifndef MUSEPI_VM_RUNTIME_H
#define MUSEPI_VM_RUNTIME_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define MUSEPI_VM_DEFAULT_MEMORY_MB 128
#define MUSEPI_VM_DEFAULT_PORT 3113
#define MUSEPI_VM_LOG_RING_LINES 256
#define MUSEPI_VM_LOG_LINE_MAX 512
#define MUSEPI_VM_PATH_MAX 1024
#define MUSEPI_VM_ERROR_MAX 512
#define MUSEPI_VM_EXEC_OUTPUT_MAX (64 * 1024)

typedef struct MusepiVmEngineInfo {
    bool available;
    const char *engine;
    const char *arch;
    const char *abi;
    bool running;
    bool booted;
    int forward_port;
    int log_count;
} MusepiVmEngineInfo;

typedef struct MusepiVmExtractResult {
    bool ok;
    char bios_path[MUSEPI_VM_PATH_MAX];
    char kernel_path[MUSEPI_VM_PATH_MAX];
    char rootfs_path[MUSEPI_VM_PATH_MAX];
    char error[MUSEPI_VM_ERROR_MAX];
} MusepiVmExtractResult;

typedef struct MusepiVmStartConfig {
    char bios_path[MUSEPI_VM_PATH_MAX];
    char kernel_path[MUSEPI_VM_PATH_MAX];
    char rootfs_path[MUSEPI_VM_PATH_MAX];
    int memory_mb;
    int forward_port;
} MusepiVmStartConfig;

typedef struct MusepiVmStartResult {
    bool ok;
    bool running;
    int forward_port;
    char error[MUSEPI_VM_ERROR_MAX];
} MusepiVmStartResult;

typedef struct MusepiVmExecResult {
    bool ok;
    char *output; /* Heap-allocated NUL-terminated string; caller frees. */
    bool timed_out;
    char error[MUSEPI_VM_ERROR_MAX];
} MusepiVmExecResult;

bool musepi_vm_is_available(void);
void musepi_vm_get_engine_info(MusepiVmEngineInfo *out);
void musepi_vm_extract_disk_image(const char *archive_path,
                                  const char *target_dir,
                                  MusepiVmExtractResult *out);
void musepi_vm_start(const MusepiVmStartConfig *cfg, MusepiVmStartResult *out);
bool musepi_vm_stop(void);
bool musepi_vm_write_console(const char *text, size_t len);
/* Copies up to max_lines recent lines (oldest to newest among the returned tail).
 * Caller must free each returned pointer and the array via musepi_vm_free_logs(). */
int musepi_vm_read_logs(int limit, char ***out_lines);
void musepi_vm_free_logs(char **lines, int count);
void musepi_vm_exec_command(const char *command,
                            int timeout_ms,
                            MusepiVmExecResult *out);

#ifdef __cplusplus
}
#endif

#endif /* MUSEPI_VM_RUNTIME_H */
