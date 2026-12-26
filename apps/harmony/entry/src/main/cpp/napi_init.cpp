#include <napi/native_api.h>
#include <hilog/log.h>

#include <cstdlib>
#include <cstring>

#include "musepi_vm_runtime.h"

#undef LOG_DOMAIN
#undef LOG_TAG
#define LOG_DOMAIN 0x0001
#define LOG_TAG "MusepiLinuxVm"

namespace {

char *DupStringArg(napi_env env, napi_value val, size_t *out_len) {
    napi_valuetype type = napi_undefined;
    if (napi_typeof(env, val, &type) != napi_ok || type != napi_string) {
        return nullptr;
    }
    size_t len = 0;
    if (napi_get_value_string_utf8(env, val, nullptr, 0, &len) != napi_ok) {
        return nullptr;
    }
    char *buf = static_cast<char *>(std::calloc(1, len + 1));
    if (!buf) {
        return nullptr;
    }
    size_t copied = 0;
    if (len > 0 && napi_get_value_string_utf8(env, val, buf, len + 1, &copied) != napi_ok) {
        std::free(buf);
        return nullptr;
    }
    buf[copied] = '\0';
    if (out_len) {
        *out_len = copied;
    }
    return buf;
}

bool GetOptionalIntProp(napi_env env, napi_value obj, const char *key, int &out) {
    bool has = false;
    if (napi_has_named_property(env, obj, key, &has) != napi_ok || !has) {
        return false;
    }
    napi_value prop = nullptr;
    if (napi_get_named_property(env, obj, key, &prop) != napi_ok) {
        return false;
    }
    napi_valuetype type = napi_undefined;
    if (napi_typeof(env, prop, &type) != napi_ok || type != napi_number) {
        return false;
    }
    int32_t v = 0;
    if (napi_get_value_int32(env, prop, &v) != napi_ok) {
        return false;
    }
    out = static_cast<int>(v);
    return true;
}

bool CopyStringProp(napi_env env, napi_value obj, const char *key, char *dst, size_t dst_size) {
    napi_value prop = nullptr;
    if (napi_get_named_property(env, obj, key, &prop) != napi_ok) {
        return false;
    }
    size_t len = 0;
    char *s = DupStringArg(env, prop, &len);
    if (!s) {
        return false;
    }
    if (dst_size > 0) {
        size_t n = len < dst_size - 1 ? len : dst_size - 1;
        std::memcpy(dst, s, n);
        dst[n] = '\0';
    }
    std::free(s);
    return true;
}

void SetBoolProp(napi_env env, napi_value obj, const char *key, bool value) {
    napi_value v = nullptr;
    napi_get_boolean(env, value, &v);
    napi_set_named_property(env, obj, key, v);
}

void SetIntProp(napi_env env, napi_value obj, const char *key, int value) {
    napi_value v = nullptr;
    napi_create_int32(env, static_cast<int32_t>(value), &v);
    napi_set_named_property(env, obj, key, v);
}

void SetStringProp(napi_env env, napi_value obj, const char *key, const char *value) {
    napi_value v = nullptr;
    const char *s = value ? value : "";
    napi_create_string_utf8(env, s, std::strlen(s), &v);
    napi_set_named_property(env, obj, key, v);
}

/* ---- Sync bindings ---- */

napi_value IsAvailable(napi_env env, napi_callback_info /*info*/) {
    napi_value res = nullptr;
    napi_get_boolean(env, musepi_vm_is_available(), &res);
    return res;
}

napi_value GetEngineInfo(napi_env env, napi_callback_info /*info*/) {
    MusepiVmEngineInfo info;
    std::memset(&info, 0, sizeof(info));
    musepi_vm_get_engine_info(&info);

    napi_value obj = nullptr;
    napi_create_object(env, &obj);
    SetBoolProp(env, obj, "available", info.available);
    SetStringProp(env, obj, "engine", info.engine);
    SetStringProp(env, obj, "arch", info.arch);
    SetStringProp(env, obj, "abi", info.abi);
    SetBoolProp(env, obj, "running", info.running);
    SetBoolProp(env, obj, "booted", info.booted);
    SetIntProp(env, obj, "forwardPort", info.forward_port);
    SetIntProp(env, obj, "logCount", info.log_count);
    return obj;
}

napi_value StartVm(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1] = {nullptr};
    napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);

    MusepiVmStartConfig cfg;
    std::memset(&cfg, 0, sizeof(cfg));
    cfg.memory_mb = MUSEPI_VM_DEFAULT_MEMORY_MB;
    cfg.forward_port = MUSEPI_VM_DEFAULT_PORT;

    MusepiVmStartResult result;
    std::memset(&result, 0, sizeof(result));

    if (argc < 1) {
        std::strncpy(result.error, "Missing startVm config object", sizeof(result.error) - 1);
    } else if (!CopyStringProp(env, argv[0], "biosPath", cfg.bios_path, sizeof(cfg.bios_path)) ||
               !CopyStringProp(env, argv[0], "kernelPath", cfg.kernel_path, sizeof(cfg.kernel_path)) ||
               !CopyStringProp(env, argv[0], "rootfsPath", cfg.rootfs_path, sizeof(cfg.rootfs_path))) {
        std::strncpy(result.error, "biosPath, kernelPath, and rootfsPath must be strings",
                     sizeof(result.error) - 1);
    } else {
        GetOptionalIntProp(env, argv[0], "memoryMb", cfg.memory_mb);
        GetOptionalIntProp(env, argv[0], "forwardPort", cfg.forward_port);
        musepi_vm_start(&cfg, &result);
    }

    napi_value obj = nullptr;
    napi_create_object(env, &obj);
    SetBoolProp(env, obj, "ok", result.ok);
    SetBoolProp(env, obj, "running", result.running);
    SetIntProp(env, obj, "forwardPort", result.forward_port);
    SetStringProp(env, obj, "error", result.error);
    return obj;
}

napi_value WriteConsole(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1] = {nullptr};
    napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);

    bool ok = false;
    if (argc >= 1) {
        size_t len = 0;
        char *text = DupStringArg(env, argv[0], &len);
        if (text) {
            ok = musepi_vm_write_console(text, len);
            std::free(text);
        }
    }
    napi_value res = nullptr;
    napi_get_boolean(env, ok, &res);
    return res;
}

napi_value ReadLogs(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1] = {nullptr};
    napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);

    int limit = MUSEPI_VM_LOG_RING_LINES;
    if (argc >= 1) {
        napi_valuetype type = napi_undefined;
        if (napi_typeof(env, argv[0], &type) == napi_ok && type == napi_number) {
            int32_t v = 0;
            if (napi_get_value_int32(env, argv[0], &v) == napi_ok && v > 0) {
                limit = static_cast<int>(v);
            }
        }
    }

    char **lines = nullptr;
    int count = musepi_vm_read_logs(limit, &lines);

    napi_value arr = nullptr;
    napi_create_array_with_length(env, static_cast<size_t>(count > 0 ? count : 0), &arr);
    for (int i = 0; i < count; i++) {
        napi_value s = nullptr;
        const char *line = lines[i] ? lines[i] : "";
        napi_create_string_utf8(env, line, std::strlen(line), &s);
        napi_set_element(env, arr, static_cast<uint32_t>(i), s);
    }
    musepi_vm_free_logs(lines, count);
    return arr;
}

/* ---- Async: extractDiskImage ---- */

struct ExtractWork {
    napi_async_work work;
    napi_deferred deferred;
    char *archive_path;
    char *target_dir;
    MusepiVmExtractResult result;
};

void FreeExtractWork(ExtractWork *w) {
    if (!w) {
        return;
    }
    std::free(w->archive_path);
    std::free(w->target_dir);
    std::free(w);
}

void ExtractExecute(napi_env /*env*/, void *data) {
    auto *w = static_cast<ExtractWork *>(data);
    musepi_vm_extract_disk_image(w->archive_path, w->target_dir, &w->result);
}

void ExtractComplete(napi_env env, napi_status status, void *data) {
    auto *w = static_cast<ExtractWork *>(data);
    napi_value obj = nullptr;
    napi_create_object(env, &obj);
    if (status != napi_ok) {
        SetBoolProp(env, obj, "ok", false);
        SetStringProp(env, obj, "biosPath", "");
        SetStringProp(env, obj, "kernelPath", "");
        SetStringProp(env, obj, "rootfsPath", "");
        SetStringProp(env, obj, "error", "Async extract task failed");
    } else {
        SetBoolProp(env, obj, "ok", w->result.ok);
        SetStringProp(env, obj, "biosPath", w->result.bios_path);
        SetStringProp(env, obj, "kernelPath", w->result.kernel_path);
        SetStringProp(env, obj, "rootfsPath", w->result.rootfs_path);
        SetStringProp(env, obj, "error", w->result.error);
    }
    napi_resolve_deferred(env, w->deferred, obj);
    napi_delete_async_work(env, w->work);
    FreeExtractWork(w);
}

napi_value ExtractDiskImage(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2] = {nullptr, nullptr};
    napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);

    auto *w = static_cast<ExtractWork *>(std::calloc(1, sizeof(ExtractWork)));
    napi_value promise = nullptr;
    napi_deferred deferred = nullptr;
    napi_create_promise(env, &deferred, &promise);
    if (!w) {
        napi_value obj = nullptr;
        napi_create_object(env, &obj);
        SetBoolProp(env, obj, "ok", false);
        SetStringProp(env, obj, "biosPath", "");
        SetStringProp(env, obj, "kernelPath", "");
        SetStringProp(env, obj, "rootfsPath", "");
        SetStringProp(env, obj, "error", "Out of memory");
        napi_resolve_deferred(env, deferred, obj);
        return promise;
    }
    w->deferred = deferred;
    if (argc >= 2) {
        w->archive_path = DupStringArg(env, argv[0], nullptr);
        w->target_dir = DupStringArg(env, argv[1], nullptr);
    }

    if (!w->archive_path || !w->target_dir) {
        napi_value obj = nullptr;
        napi_create_object(env, &obj);
        SetBoolProp(env, obj, "ok", false);
        SetStringProp(env, obj, "biosPath", "");
        SetStringProp(env, obj, "kernelPath", "");
        SetStringProp(env, obj, "rootfsPath", "");
        SetStringProp(env, obj, "error", "Expected (archivePath: string, targetDir: string)");
        napi_resolve_deferred(env, deferred, obj);
        FreeExtractWork(w);
        return promise;
    }

    napi_value resource_name = nullptr;
    napi_create_string_utf8(env, "musepi_vm_extract", NAPI_AUTO_LENGTH, &resource_name);
    napi_create_async_work(env, nullptr, resource_name, ExtractExecute, ExtractComplete, w, &w->work);
    napi_queue_async_work(env, w->work);
    return promise;
}

/* ---- Async: stopVm ---- */

struct StopWork {
    napi_async_work work;
    napi_deferred deferred;
    bool stopped;
};

void StopExecute(napi_env /*env*/, void *data) {
    auto *w = static_cast<StopWork *>(data);
    w->stopped = musepi_vm_stop();
}

void StopComplete(napi_env env, napi_status status, void *data) {
    auto *w = static_cast<StopWork *>(data);
    napi_value obj = nullptr;
    napi_create_object(env, &obj);
    bool ok = (status == napi_ok) && w->stopped;
    SetBoolProp(env, obj, "ok", ok);
    SetBoolProp(env, obj, "stopped", ok);
    napi_resolve_deferred(env, w->deferred, obj);
    napi_delete_async_work(env, w->work);
    std::free(w);
}

napi_value StopVm(napi_env env, napi_callback_info /*info*/) {
    auto *w = static_cast<StopWork *>(std::calloc(1, sizeof(StopWork)));
    napi_value promise = nullptr;
    napi_deferred deferred = nullptr;
    napi_create_promise(env, &deferred, &promise);
    if (!w) {
        napi_value obj = nullptr;
        napi_create_object(env, &obj);
        SetBoolProp(env, obj, "ok", false);
        SetBoolProp(env, obj, "stopped", false);
        napi_resolve_deferred(env, deferred, obj);
        return promise;
    }
    w->deferred = deferred;

    napi_value resource_name = nullptr;
    napi_create_string_utf8(env, "musepi_vm_stop", NAPI_AUTO_LENGTH, &resource_name);
    napi_create_async_work(env, nullptr, resource_name, StopExecute, StopComplete, w, &w->work);
    napi_queue_async_work(env, w->work);
    return promise;
}

/* ---- Async: execCommand ---- */

struct ExecWork {
    napi_async_work work;
    napi_deferred deferred;
    char *command;
    int timeout_ms;
    MusepiVmExecResult result;
};

void FreeExecWork(ExecWork *w) {
    if (!w) {
        return;
    }
    std::free(w->result.output);
    std::free(w->command);
    std::free(w);
}

void ExecExecute(napi_env /*env*/, void *data) {
    auto *w = static_cast<ExecWork *>(data);
    musepi_vm_exec_command(w->command, w->timeout_ms, &w->result);
}

void ExecComplete(napi_env env, napi_status status, void *data) {
    auto *w = static_cast<ExecWork *>(data);
    napi_value obj = nullptr;
    napi_create_object(env, &obj);
    if (status != napi_ok) {
        SetBoolProp(env, obj, "ok", false);
        SetStringProp(env, obj, "output", "");
        SetBoolProp(env, obj, "timedOut", false);
        SetStringProp(env, obj, "error", "Async exec task failed");
    } else {
        SetBoolProp(env, obj, "ok", w->result.ok);
        SetStringProp(env, obj, "output", w->result.output ? w->result.output : "");
        SetBoolProp(env, obj, "timedOut", w->result.timed_out);
        SetStringProp(env, obj, "error", w->result.error);
    }
    napi_resolve_deferred(env, w->deferred, obj);
    napi_delete_async_work(env, w->work);
    FreeExecWork(w);
}

napi_value ExecCommand(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2] = {nullptr, nullptr};
    napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);

    auto *w = static_cast<ExecWork *>(std::calloc(1, sizeof(ExecWork)));
    napi_value promise = nullptr;
    napi_deferred deferred = nullptr;
    napi_create_promise(env, &deferred, &promise);
    if (!w) {
        napi_value obj = nullptr;
        napi_create_object(env, &obj);
        SetBoolProp(env, obj, "ok", false);
        SetStringProp(env, obj, "output", "");
        SetBoolProp(env, obj, "timedOut", false);
        SetStringProp(env, obj, "error", "Out of memory");
        napi_resolve_deferred(env, deferred, obj);
        return promise;
    }
    w->deferred = deferred;
    w->timeout_ms = 15000;
    if (argc >= 1) {
        w->command = DupStringArg(env, argv[0], nullptr);
    }
    if (!w->command) {
        napi_value obj = nullptr;
        napi_create_object(env, &obj);
        SetBoolProp(env, obj, "ok", false);
        SetStringProp(env, obj, "output", "");
        SetBoolProp(env, obj, "timedOut", false);
        SetStringProp(env, obj, "error", "Expected (command: string, timeoutMs?: number)");
        napi_resolve_deferred(env, deferred, obj);
        FreeExecWork(w);
        return promise;
    }
    if (argc >= 2) {
        napi_valuetype type = napi_undefined;
        if (napi_typeof(env, argv[1], &type) == napi_ok && type == napi_number) {
            int32_t v = 0;
            if (napi_get_value_int32(env, argv[1], &v) == napi_ok && v > 0) {
                w->timeout_ms = static_cast<int>(v);
            }
        }
    }

    napi_value resource_name = nullptr;
    napi_create_string_utf8(env, "musepi_vm_exec", NAPI_AUTO_LENGTH, &resource_name);
    napi_create_async_work(env, nullptr, resource_name, ExecExecute, ExecComplete, w, &w->work);
    napi_queue_async_work(env, w->work);
    return promise;
}

}  // namespace

EXTERN_C_START
static napi_value Init(napi_env env, napi_value exports) {
    OH_LOG_INFO(LOG_APP, "Initializing musepi_linux_vm NAPI module");
    napi_property_descriptor desc[] = {
        {"isAvailable", nullptr, IsAvailable, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"getEngineInfo", nullptr, GetEngineInfo, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"extractDiskImage", nullptr, ExtractDiskImage, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"startVm", nullptr, StartVm, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"stopVm", nullptr, StopVm, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"writeConsole", nullptr, WriteConsole, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"readLogs", nullptr, ReadLogs, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"execCommand", nullptr, ExecCommand, nullptr, nullptr, nullptr, napi_default, nullptr},
    };
    napi_define_properties(env, exports, sizeof(desc) / sizeof(desc[0]), desc);
    return exports;
}
EXTERN_C_END

static napi_module musepiLinuxVmModule = {
    .nm_version = 1,
    .nm_flags = 0,
    .nm_filename = nullptr,
    .nm_register_func = Init,
    .nm_modname = "musepi_linux_vm",
    .nm_priv = nullptr,
    .reserved = {0},
};

extern "C" __attribute__((constructor)) void RegisterMusepiLinuxVmModule(void) {
    napi_module_register(&musepiLinuxVmModule);
}
