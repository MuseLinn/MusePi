// SPDX-License-Identifier: MIT
#ifndef MUSEPI_UML_RUNTIME_HPP
#define MUSEPI_UML_RUNTIME_HPP

#include <cstdint>
#include <string>
#include <vector>

namespace musepi_uml {

struct EngineInfo {
    bool available = false;
    std::string engine;
    std::string arch;
    std::string abi;
    bool running = false;
    bool booted = false;
    int forward_port = 0;
    int log_count = 0;
    int cpu_count = 0;
    int memory_mb = 0;
    std::string error;
};

struct PrepareDiskResult {
    bool ok = false;
    std::string disk_path;
    std::string error;
};

struct StartConfig {
    std::string disk_path;
    std::string cache_dir;
    std::string management_dir;
    int memory_mb = 1024;
    int cpu_count = 2;
    int forward_port = 3113;
    std::string init = "/init";
};

struct StartResult {
    bool ok = false;
    bool running = false;
    int forward_port = 0;
    std::string error;
};

struct ExecResult {
    bool ok = false;
    std::string output;
    bool timed_out = false;
    std::string error;
};

bool IsAvailable();
EngineInfo GetEngineInfo();
PrepareDiskResult PrepareDisk(const std::string &seed_path,
                              const std::string &disk_dir,
                              const std::string &disk_name,
                              uint64_t disk_bytes);
StartResult StartVm(const StartConfig &config);
bool StopVm();
bool WriteConsole(const std::string &text);
std::vector<std::string> ReadLogs(int limit);
ExecResult ExecCommand(const std::string &command, int timeout_ms);

} // namespace musepi_uml

#endif
