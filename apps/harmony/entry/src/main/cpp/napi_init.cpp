// SPDX-License-Identifier: MIT
#include "musepi_uml_runtime.hpp"

#include "napi/native_api.h"

#include <cstdint>
#include <cstring>
#include <string>
#include <vector>

namespace {

static std::string GetStringArg(napi_env env, napi_value val, size_t max_len = 4096) {
    napi_valuetype type = napi_undefined;
    if (napi_typeof(env, val, &type) != napi_ok || type != napi_string) {
        return {};
    }
    size_t len = 0;
    if (napi_get_value_string_utf8(env, val, nullptr, 0, &len) != napi_ok) {
        return {};
    }
    if (len > max_len) {
        len = max_len;
    }
    std::string out(len, '\0');
    size_t copied = 0;
    napi_get_value_string_utf8(env, val, out.data(), len + 1, &copied);
    out.resize(copied);
    return out;
}

static int32_t GetIntProp(napi_env env, napi_value obj, const char *key, int32_t fallback) {
    bool has = false;
    if (napi_has_named_property(env, obj, key, &has) != napi_ok || !has) {
        return fallback;
    }
    napi_value prop = nullptr;
    if (napi_get_named_property(env, obj, key, &prop) != napi_ok) {
        return fallback;
    }
    napi_valuetype type = napi_undefined;
    if (napi_typeof(env, prop, &type) != napi_ok || type != napi_number) {
        return fallback;
    }
    int32_t out = fallback;
    napi_get_value_int32(env, prop, &out);
    return out;
}

static std::string GetStringProp(napi_env env, napi_value obj, const char *key, size_t max_len = 4096) {
    bool has = false;
    if (napi_has_named_property(env, obj, key, &has) != napi_ok || !has) {
        return {};
    }
    napi_value prop = nullptr;
    if (napi_get_named_property(env, obj, key, &prop) != napi_ok) {
        return {};
    }
    return GetStringArg(env, prop, max_len);
}

static void SetBoolProp(napi_env env, napi_value obj, const char *key, bool val) {
    napi_value v = nullptr;
    napi_get_boolean(env, val, &v);
    napi_set_named_property(env, obj, key, v);
}

static void SetIntProp(napi_env env, napi_value obj, const char *key, int32_t val) {
    napi_value v = nullptr;
    napi_create_int32(env, val, &v);
    napi_set_named_property(env, obj, key, v);
}

static void SetStringProp(napi_env env, napi_value obj, const char *key, const std::string &val) {
    napi_value v = nullptr;
    napi_create_string_utf8(env, val.c_str(), val.size(), &v);
    napi_set_named_property(env, obj, key, v);
}

static napi_value IsAvailableJs(napi_env env, napi_callback_info info) {
    (void)info;
    napi_value out = nullptr;
    napi_get_boolean(env, musepi_uml::IsAvailable(), &out);
    return out;
}

static napi_value GetEngineInfoJs(napi_env env, napi_callback_info info) {
    (void)info;
    const auto st = musepi_uml::GetEngineInfo();
    napi_value obj = nullptr;
    napi_create_object(env, &obj);
    SetBoolProp(env, obj, "available", st.available);
    SetStringProp(env, obj, "engine", st.engine);
    SetStringProp(env, obj, "arch", st.arch);
    SetStringProp(env, obj, "abi", st.abi);
    SetBoolProp(env, obj, "running", st.running);
    SetBoolProp(env, obj, "booted", st.booted);
    SetIntProp(env, obj, "forwardPort", st.forward_port);
    SetIntProp(env, obj, "logCount", st.log_count);
    SetIntProp(env, obj, "cpuCount", st.cpu_count);
    SetIntProp(env, obj, "memoryMb", st.memory_mb);
    SetStringProp(env, obj, "error", st.error);
    return obj;
}

struct PrepareDiskTask {
    napi_async_work work = nullptr;
    napi_deferred deferred = nullptr;
    std::string seed_path;
    std::string disk_dir;
    std::string disk_name;
    uint64_t disk_bytes = 0;
    musepi_uml::PrepareDiskResult result;
};

static void PrepareDiskExecute(napi_env env, void *data) {
    (void)env;
    auto *task = static_cast<PrepareDiskTask *>(data);
    task->result = musepi_uml::PrepareDisk(task->seed_path, task->disk_dir, task->disk_name, task->disk_bytes);
}

static void PrepareDiskComplete(napi_env env, napi_status status, void *data) {
    (void)status;
    auto *task = static_cast<PrepareDiskTask *>(data);
    napi_value obj = nullptr;
    napi_create_object(env, &obj);
    SetBoolProp(env, obj, "ok", task->result.ok);
    SetStringProp(env, obj, "diskPath", task->result.disk_path);
    SetStringProp(env, obj, "error", task->result.error);
    napi_resolve_deferred(env, task->deferred, obj);
    napi_delete_async_work(env, task->work);
    delete task;
}

static napi_value PrepareDiskJs(napi_env env, napi_callback_info info) {
    size_t argc = 4;
    napi_value argv[4] = {};
    napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);

    auto *task = new PrepareDiskTask();
    if (argc >= 1) {
        task->seed_path = GetStringArg(env, argv[0]);
    }
    if (argc >= 2) {
        task->disk_dir = GetStringArg(env, argv[1]);
    }
    if (argc >= 3) {
        task->disk_name = GetStringArg(env, argv[2]);
    }
    if (argc >= 4) {
        double d = 0;
        napi_valuetype t = napi_undefined;
        if (napi_typeof(env, argv[3], &t) == napi_ok && t == napi_number &&
            napi_get_value_double(env, argv[3], &d) == napi_ok && d > 0) {
            task->disk_bytes = static_cast<uint64_t>(d);
        }
    }

    napi_value promise = nullptr;
    napi_create_promise(env, &task->deferred, &promise);
    napi_value name = nullptr;
    napi_create_string_utf8(env, "musepi_uml_prepare_disk", NAPI_AUTO_LENGTH, &name);
    napi_create_async_work(env, nullptr, name, PrepareDiskExecute, PrepareDiskComplete, task, &task->work);
    napi_queue_async_work(env, task->work);
    return promise;
}

static napi_value StartVmJs(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1] = {};
    napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);

    musepi_uml::StartConfig cfg;
    if (argc >= 1) {
        napi_valuetype type = napi_undefined;
        if (napi_typeof(env, argv[0], &type) == napi_ok && type == napi_object) {
            cfg.disk_path = GetStringProp(env, argv[0], "diskPath");
            cfg.cache_dir = GetStringProp(env, argv[0], "cacheDir");
            cfg.management_dir = GetStringProp(env, argv[0], "managementDir");
            cfg.memory_mb = GetIntProp(env, argv[0], "memoryMb", 1024);
            cfg.cpu_count = GetIntProp(env, argv[0], "cpuCount", 2);
            cfg.forward_port = GetIntProp(env, argv[0], "forwardPort", 3113);
            std::string init = GetStringProp(env, argv[0], "init");
            if (!init.empty()) {
                cfg.init = init;
            }
        }
    }

    const auto res = musepi_uml::StartVm(cfg);
    napi_value obj = nullptr;
    napi_create_object(env, &obj);
    SetBoolProp(env, obj, "ok", res.ok);
    SetBoolProp(env, obj, "running", res.running);
    SetIntProp(env, obj, "forwardPort", res.forward_port);
    SetStringProp(env, obj, "error", res.error);
    return obj;
}

struct StopTask {
    napi_async_work work = nullptr;
    napi_deferred deferred = nullptr;
    bool stopped = false;
};

static void StopExecute(napi_env env, void *data) {
    (void)env;
    auto *task = static_cast<StopTask *>(data);
    task->stopped = musepi_uml::StopVm();
}

static void StopComplete(napi_env env, napi_status status, void *data) {
    (void)status;
    auto *task = static_cast<StopTask *>(data);
    napi_value obj = nullptr;
    napi_create_object(env, &obj);
    SetBoolProp(env, obj, "ok", true);
    SetBoolProp(env, obj, "stopped", task->stopped);
    napi_resolve_deferred(env, task->deferred, obj);
    napi_delete_async_work(env, task->work);
    delete task;
}

static napi_value StopVmJs(napi_env env, napi_callback_info info) {
    (void)info;
    auto *task = new StopTask();
    napi_value promise = nullptr;
    napi_create_promise(env, &task->deferred, &promise);
    napi_value name = nullptr;
    napi_create_string_utf8(env, "musepi_uml_stop", NAPI_AUTO_LENGTH, &name);
    napi_create_async_work(env, nullptr, name, StopExecute, StopComplete, task, &task->work);
    napi_queue_async_work(env, task->work);
    return promise;
}

static napi_value WriteConsoleJs(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1] = {};
    napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
    bool ok = false;
    if (argc >= 1) {
        ok = musepi_uml::WriteConsole(GetStringArg(env, argv[0], 65536));
    }
    napi_value out = nullptr;
    napi_get_boolean(env, ok, &out);
    return out;
}

static napi_value ReadLogsJs(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1] = {};
    napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
    int32_t limit = 160;
    if (argc >= 1) {
        napi_valuetype type = napi_undefined;
        if (napi_typeof(env, argv[0], &type) == napi_ok && type == napi_number) {
            napi_get_value_int32(env, argv[0], &limit);
        }
    }
    const auto lines = musepi_uml::ReadLogs(limit);
    napi_value arr = nullptr;
    napi_create_array_with_length(env, lines.size(), &arr);
    for (size_t i = 0; i < lines.size(); ++i) {
        napi_value s = nullptr;
        napi_create_string_utf8(env, lines[i].c_str(), lines[i].size(), &s);
        napi_set_element(env, arr, static_cast<uint32_t>(i), s);
    }
    return arr;
}

struct ExecTask {
    napi_async_work work = nullptr;
    napi_deferred deferred = nullptr;
    std::string command;
    int timeout_ms = 20000;
    musepi_uml::ExecResult result;
};

static void ExecExecute(napi_env env, void *data) {
    (void)env;
    auto *task = static_cast<ExecTask *>(data);
    task->result = musepi_uml::ExecCommand(task->command, task->timeout_ms);
}

static void ExecComplete(napi_env env, napi_status status, void *data) {
    (void)status;
    auto *task = static_cast<ExecTask *>(data);
    napi_value obj = nullptr;
    napi_create_object(env, &obj);
    SetBoolProp(env, obj, "ok", task->result.ok);
    SetStringProp(env, obj, "output", task->result.output);
    SetBoolProp(env, obj, "timedOut", task->result.timed_out);
    SetStringProp(env, obj, "error", task->result.error);
    napi_resolve_deferred(env, task->deferred, obj);
    napi_delete_async_work(env, task->work);
    delete task;
}

static napi_value ExecCommandJs(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2] = {};
    napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
    auto *task = new ExecTask();
    if (argc >= 1) {
        task->command = GetStringArg(env, argv[0], 16384);
    }
    if (argc >= 2) {
        napi_valuetype type = napi_undefined;
        if (napi_typeof(env, argv[1], &type) == napi_ok && type == napi_number) {
            napi_get_value_int32(env, argv[1], &task->timeout_ms);
        }
    }
    napi_value promise = nullptr;
    napi_create_promise(env, &task->deferred, &promise);
    napi_value name = nullptr;
    napi_create_string_utf8(env, "musepi_uml_exec", NAPI_AUTO_LENGTH, &name);
    napi_create_async_work(env, nullptr, name, ExecExecute, ExecComplete, task, &task->work);
    napi_queue_async_work(env, task->work);
    return promise;
}

static napi_value Init(napi_env env, napi_value exports) {
    napi_property_descriptor desc[] = {
        {"isAvailable", nullptr, IsAvailableJs, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"getEngineInfo", nullptr, GetEngineInfoJs, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"prepareDisk", nullptr, PrepareDiskJs, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"startVm", nullptr, StartVmJs, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"stopVm", nullptr, StopVmJs, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"writeConsole", nullptr, WriteConsoleJs, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"readLogs", nullptr, ReadLogsJs, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"execCommand", nullptr, ExecCommandJs, nullptr, nullptr, nullptr, napi_default, nullptr},
    };
    napi_define_properties(env, exports, sizeof(desc) / sizeof(desc[0]), desc);
    return exports;
}

static napi_module g_module = {
    .nm_version = 1,
    .nm_flags = 0,
    .nm_filename = nullptr,
    .nm_register_func = Init,
    .nm_modname = "musepi_linux_vm",
    .nm_priv = nullptr,
    .reserved = {0},
};

extern "C" __attribute__((constructor)) void RegisterMusepiLinuxVmModule(void) {
    napi_module_register(&g_module);
}

} // namespace
