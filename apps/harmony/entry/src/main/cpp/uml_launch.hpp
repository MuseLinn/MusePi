// SPDX-License-Identifier: MIT
#ifndef MUSEPI_UML_LAUNCH_HPP
#define MUSEPI_UML_LAUNCH_HPP

#include "uml_worker_abi.h"

#include <cerrno>
#include <cstdint>
#include <cstring>
#include <dlfcn.h>
#include <string>
#include <vector>

namespace musepi_uml {

inline constexpr int kUmlMaxMemoryMiB = 9215;

inline uint64_t MemoryBytes(int memory_mib) {
    if (memory_mib < 64 || memory_mib > kUmlMaxMemoryMiB) {
        return 0;
    }
    return static_cast<uint64_t>(memory_mib) << 20;
}

struct LaunchInputs {
    int console_fd = -1;
    int report_fd = -1;
    std::string init = "/init";
    std::string cache_dir;
    std::string management_dir;
    std::string disk_path;
    bool enable_network = true;
    int memory_mib = 1024;
    int cpu_count = 2;
    std::string timezone_posix = "UTC-8";
    std::string timezone = "Asia/Shanghai";
    std::vector<std::string> host_forwards;
};

class LaunchRequestBuilder {
public:
    int Build(const LaunchInputs &inputs) {
        if (inputs.cache_dir.empty() || inputs.cache_dir.front() != '/' ||
            inputs.management_dir.empty() || inputs.management_dir.front() != '/') {
            return -EINVAL;
        }
        if (inputs.disk_path.empty() || inputs.disk_path.front() != '/') {
            return -EINVAL;
        }
        if (inputs.cpu_count < 1 || inputs.cpu_count > static_cast<int>(MUSEPI_UML_MAX_CPUS)) {
            return -EINVAL;
        }
        const uint64_t mem_bytes = MemoryBytes(inputs.memory_mib);
        if (mem_bytes == 0) {
            return -EINVAL;
        }
        if (inputs.host_forwards.size() > MUSEPI_UML_MAX_HOST_FORWARDS) {
            return -EINVAL;
        }

        cache_dir_ = inputs.cache_dir;
        management_dir_ = inputs.management_dir;
        disk_path_ = inputs.disk_path;
        guest_args_.clear();
        guest_arg_ptrs_.clear();

        MusepiUmlLaunchRequest req {};
        req.disk_seed.fd = -1;
        req.version = MUSEPI_UML_LAUNCH_VERSION;
        req.size = sizeof(req);

        auto &s = req.session;
        s.abi_version = MUSEPI_UML_SHELL_ABI_VERSION;
        s.kernel_fd = -1;
        s.console_fd = inputs.console_fd;
        s.initramfs_fd = -1;
        s.initramfs_offset = 0;
        s.initramfs_length = 0;
        s.cache_dir = cache_dir_.c_str();
        s.disk_path = disk_path_.c_str();
        s.hvc_console = 1;
        s.management_dir = management_dir_.c_str();
        s.enable_network = inputs.enable_network ? 1 : 0;
        s.enable_audio = 0;
        s.scanout_fd = s.scanout_notify_fd = -1;
        s.keyboard_fd = s.mouse_fd = s.touch_fd = -1;
        for (int i = 0; i < MUSEPI_UML_SHARE_SLOTS; ++i) {
            s.share_fds[i] = -1;
        }
        s.control_fd = -1;
        s.guest_memory_bytes = mem_bytes;
        s.cpu_count = static_cast<uint32_t>(inputs.cpu_count);

        for (size_t i = 0; i < inputs.host_forwards.size(); ++i) {
            const auto &f = inputs.host_forwards[i];
            if (f.empty() || f.size() >= MUSEPI_UML_MAX_HOST_FORWARD_BYTES) {
                return -EINVAL;
            }
            std::memcpy(s.host_forwards[i], f.c_str(), f.size() + 1);
        }
        s.host_forward_count = static_cast<uint32_t>(inputs.host_forwards.size());

        guest_args_.push_back("root=/dev/ubda1");
        guest_args_.push_back("rw");
        guest_args_.push_back("rootfstype=ext4");
        guest_args_.push_back("init=" + inputs.init);
        guest_args_.push_back("rootflags=noinit_itable");
        if (!inputs.timezone_posix.empty()) {
            guest_args_.push_back("TZ=" + inputs.timezone_posix);
        }
        if (!inputs.timezone.empty()) {
            guest_args_.push_back("hish_tz=" + inputs.timezone);
        }
        guest_arg_ptrs_.reserve(guest_args_.size());
        for (const auto &a : guest_args_) {
            guest_arg_ptrs_.push_back(a.c_str());
        }
        s.guest_args = guest_arg_ptrs_.data();
        s.guest_arg_count = static_cast<uint32_t>(guest_arg_ptrs_.size());
        req.report_fd = inputs.report_fd;

        request_ = req;
        return 0;
    }

    const MusepiUmlLaunchRequest *get() const {
        return &request_;
    }

private:
    MusepiUmlLaunchRequest request_ {};
    std::string cache_dir_;
    std::string management_dir_;
    std::string disk_path_;
    std::vector<std::string> guest_args_;
    std::vector<const char *> guest_arg_ptrs_;
};

struct ShellWorker {
    void *handle = nullptr;
    MusepiUmlWorkerEntry entry = nullptr;
};

inline int LoadShellWorker(const char *library,
                           const char *expected_launch_sha,
                           const char *expected_imports_sha,
                           ShellWorker &worker,
                           std::string &out_error) {
    void *handle = dlopen(library, RTLD_NOW | RTLD_LOCAL | RTLD_NODELETE);
    if (!handle) {
        const char *e = dlerror();
        out_error = e ? e : "dlopen failed";
        return -ENOENT;
    }
    const auto entry = reinterpret_cast<MusepiUmlWorkerEntry>(dlsym(handle, MUSEPI_UML_WORKER_ENTRY));
    const auto *launch = static_cast<const char *>(dlsym(handle, "UmlWorkerLaunchContract"));
    const auto *imports = static_cast<const char *>(dlsym(handle, "UmlWorkerImports"));
    const std::string want_launch = std::string("UML_LAUNCH_SHA256=") + expected_launch_sha;
    const std::string want_imports = std::string("UML_KERNEL_IMPORTS_SHA256=") + expected_imports_sha;
    if (!entry || !launch || !imports || launch != want_launch || imports != want_imports) {
        out_error = "worker contract hash mismatch";
        dlclose(handle);
        return -ENOEXEC;
    }
    worker.handle = handle;
    worker.entry = entry;
    return 0;
}

} // namespace musepi_uml

#endif
