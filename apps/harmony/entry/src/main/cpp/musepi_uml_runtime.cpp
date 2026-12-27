// SPDX-License-Identifier: MIT
#include "musepi_uml_runtime.hpp"

#include "uml_disk.hpp"
#include "uml_launch.hpp"
#include "uml_mconsole.hpp"
#include "uml_shutdown.hpp"
#include "uml_worker_contract.h"

#include <algorithm>
#include <atomic>
#include <cerrno>
#include <chrono>
#include <condition_variable>
#include <cstdio>
#include <cstring>
#include <fcntl.h>
#include <hilog/log.h>
#include <mutex>
#include <poll.h>
#include <sstream>
#include <sys/socket.h>
#include <sys/stat.h>
#include <thread>
#include <unistd.h>

#undef LOG_DOMAIN
#undef LOG_TAG
#define LOG_DOMAIN 0x0001
#define LOG_TAG "MusepiUml"

namespace musepi_uml {
namespace {

constexpr int kLogRingLines = 256;
constexpr size_t kLogLineMax = 1024;
constexpr size_t kExecOutputMax = 256 * 1024;
constexpr int kStopWaitMs = 6000;

struct RuntimeState {
    std::mutex lock;
    std::mutex exec_lock;
    std::condition_variable exec_cv;

    ShellWorker worker;
    bool worker_checked = false;
    std::string worker_error;

    bool running = false;
    bool booted = false;
    std::atomic_bool stop_requested {false};
    std::string management_dir;
    int console_peer_fd = -1;
    int forward_port = 0;
    int cpu_count = 0;
    int memory_mb = 0;

    std::thread worker_thread;
    std::thread reader_thread;

    std::vector<std::string> log_ring;
    std::string cur_line;
    int ansi_state = 0; // 0=normal, 1=ESC, 2=CSI, 3=OSC, 4=OSC_ESC

    bool exec_active = false;
    std::string exec_buf;
    std::string exec_end_marker;
    bool exec_saw_end = false;
    uint64_t exec_seq = 0;
};

RuntimeState g_state;

int MkdirP(const std::string &path) {
    if (path.empty()) {
        return EINVAL;
    }
    std::string cur;
    if (path.front() == '/') {
        cur.push_back('/');
    }
    size_t pos = path.front() == '/' ? 1 : 0;
    while (pos <= path.size()) {
        size_t slash = path.find('/', pos);
        if (slash == std::string::npos) {
            slash = path.size();
        }
        if (slash > pos) {
            cur.append(path.data() + pos, slash - pos);
            if (mkdir(cur.c_str(), 0755) != 0 && errno != EEXIST) {
                return errno;
            }
            cur.push_back('/');
        }
        pos = slash + 1;
    }
    return 0;
}

bool EndsWithShellPrompt(const std::string &line) {
    size_t len = line.size();
    while (len > 0 && (line[len - 1] == ' ' || line[len - 1] == '\t')) {
        --len;
    }
    if (len == 0) {
        return false;
    }
    if (line[len - 1] != '#') {
        return false;
    }
    if (len >= 2 && (line[len - 2] == '~' || line[len - 2] == '/')) {
        return true;
    }
    if (len >= 3 && (line[len - 3] == '~' || line[len - 3] == '/') && line[len - 2] == ' ') {
        return true;
    }
    if (len >= 4 && line.compare(len - 4, 4, ":~#") == 0) {
        return true;
    }
    if (len >= 12 && line.find("alpine", 0) != std::string::npos) {
        return true;
    }
    if (len >= 10 && line.find("localhost", 0) != std::string::npos) {
        return true;
    }
    return false;
}

void PushLogLineLocked(const std::string &line) {
    if (g_state.log_ring.size() >= kLogRingLines) {
        g_state.log_ring.erase(g_state.log_ring.begin());
    }
    if (line.size() > kLogLineMax) {
        g_state.log_ring.push_back(line.substr(0, kLogLineMax));
    } else {
        g_state.log_ring.push_back(line);
    }
}

void LogLine(const std::string &msg) {
    std::lock_guard<std::mutex> guard(g_state.lock);
    PushLogLineLocked(msg);
}

void AppendConsoleByteLocked(uint8_t ch) {
    if (g_state.ansi_state == 1) {
        if (ch == '[') {
            g_state.ansi_state = 2;
        } else if (ch == ']') {
            g_state.ansi_state = 3;
        } else {
            g_state.ansi_state = 0;
        }
        return;
    }
    if (g_state.ansi_state == 2) {
        if (ch >= '@' && ch <= '~') {
            g_state.ansi_state = 0;
        }
        return;
    }
    if (g_state.ansi_state == 3) {
        if (ch == 0x07) {
            g_state.ansi_state = 0;
        } else if (ch == 0x1b) {
            g_state.ansi_state = 4;
        }
        return;
    }
    if (g_state.ansi_state == 4) {
        g_state.ansi_state = 0;
        return;
    }
    if (ch == 0x1b) {
        g_state.ansi_state = 1;
        return;
    }
    if (ch == '\r') {
        return;
    }
    if (ch == '\n') {
        if (EndsWithShellPrompt(g_state.cur_line)) {
            g_state.booted = true;
        }
        PushLogLineLocked(g_state.cur_line);
        g_state.cur_line.clear();
    } else if (ch >= 0x20 || ch == '\t') {
        if (g_state.cur_line.size() < kLogLineMax) {
            g_state.cur_line.push_back(static_cast<char>(ch));
            if (EndsWithShellPrompt(g_state.cur_line)) {
                g_state.booted = true;
            }
        }
    }

    if (g_state.exec_active && g_state.exec_buf.size() < kExecOutputMax) {
        if (ch == '\n' || ch == '\t' || ch >= 0x20) {
            g_state.exec_buf.push_back(static_cast<char>(ch));
        }
    }
}

bool EnsureWorkerLoadedLocked() {
#ifdef __aarch64__
    if (g_state.worker.entry != nullptr) {
        return true;
    }
    if (g_state.worker_checked) {
        return false;
    }
    g_state.worker_checked = true;
    std::string err;
    const int rc = LoadShellWorker("libuml_shell_worker.so",
                                   MUSEPI_UML_LAUNCH_SHA256,
                                   MUSEPI_UML_IMPORTS_SHA256,
                                   g_state.worker,
                                   err);
    if (rc != 0) {
        g_state.worker_error = err;
        OH_LOG_ERROR(LOG_APP, "libuml_shell_worker.so load failed rc=%{public}d err=%{public}s",
                     rc, err.c_str());
        return false;
    }
    g_state.worker_error.clear();
    OH_LOG_INFO(LOG_APP, "Loaded libuml_shell_worker.so (ABI v19, contract verified)");
    return true;
#else
    g_state.worker_checked = true;
    g_state.worker_error = "ARM64 device required";
    return false;
#endif
}

bool WriteAllConsole(int fd, const char *data, size_t len) {
    size_t off = 0;
    while (off < len) {
        // Feed small chunks so canonical TTY line buffers never overflow.
        const size_t chunk = std::min<size_t>(64, len - off);
        const ssize_t n = send(fd, data + off, chunk, MSG_NOSIGNAL);
        if (n < 0) {
            if (errno == EINTR) {
                continue;
            }
            if (errno == EAGAIN || errno == EWOULDBLOCK) {
                pollfd pfd {fd, POLLOUT, 0};
                poll(&pfd, 1, 50);
                continue;
            }
            return false;
        }
        if (n == 0) {
            return false;
        }
        off += static_cast<size_t>(n);
    }
    return true;
}

void ConsoleReaderMain(int peer_fd) {
    uint8_t buf[2048];
    while (!g_state.stop_requested.load()) {
        pollfd pfd {peer_fd, POLLIN, 0};
        const int ready = poll(&pfd, 1, 150);
        if (ready < 0) {
            if (errno == EINTR) {
                continue;
            }
            break;
        }
        if (ready == 0) {
            continue;
        }
        const ssize_t got = recv(peer_fd, buf, sizeof(buf), 0);
        if (got < 0) {
            if (errno == EINTR || errno == EAGAIN) {
                continue;
            }
            break;
        }
        if (got == 0) {
            break;
        }
        std::lock_guard<std::mutex> guard(g_state.lock);
        for (ssize_t i = 0; i < got; ++i) {
            AppendConsoleByteLocked(buf[i]);
        }
        if (g_state.exec_active && !g_state.exec_saw_end && !g_state.exec_end_marker.empty() &&
            g_state.exec_buf.find(g_state.exec_end_marker) != std::string::npos) {
            g_state.exec_saw_end = true;
            g_state.exec_cv.notify_all();
        }
    }
}

void JoinPreviousThreadsLocked(std::thread &wt, std::thread &rt) {
    wt = std::move(g_state.worker_thread);
    rt = std::move(g_state.reader_thread);
}

} // namespace

bool IsAvailable() {
    std::lock_guard<std::mutex> guard(g_state.lock);
    return EnsureWorkerLoadedLocked();
}

EngineInfo GetEngineInfo() {
    std::lock_guard<std::mutex> guard(g_state.lock);
    EngineInfo info;
    info.available = EnsureWorkerLoadedLocked();
    info.engine = "Linux 6.18 UML (Kernarium 1.3)";
    info.arch = "aarch64";
    info.abi = "arm64-v8a";
    info.running = g_state.running;
    info.booted = g_state.booted;
    info.forward_port = g_state.forward_port;
    info.log_count = static_cast<int>(g_state.log_ring.size());
    info.cpu_count = g_state.cpu_count;
    info.memory_mb = g_state.memory_mb;
    info.error = g_state.worker_error;
    return info;
}

PrepareDiskResult PrepareDisk(const std::string &seed_path,
                              const std::string &disk_dir,
                              const std::string &disk_name,
                              uint64_t disk_bytes) {
    PrepareDiskResult res;
    if (disk_dir.empty() || disk_name.empty()) {
        res.error = "diskDir and diskName are required";
        return res;
    }
    const int mk = MkdirP(disk_dir);
    if (mk != 0) {
        res.error = std::string("mkdir failed: ") + std::strerror(mk);
        return res;
    }
    const uint64_t target = disk_bytes > 0 ? disk_bytes : kDefaultUmlDiskBytes;
    const std::string target_path = disk_dir + "/" + disk_name;

    struct stat existing {};
    if (lstat(target_path.c_str(), &existing) == 0 &&
        S_ISREG(existing.st_mode) &&
        static_cast<uint64_t>(existing.st_size) == target) {
        res.ok = true;
        res.disk_path = target_path;
        return res;
    }

    if (seed_path.empty()) {
        res.error = "seedPath is required for initial disk creation";
        return res;
    }
    const int seed_fd = open(seed_path.c_str(), O_RDONLY | O_CLOEXEC);
    if (seed_fd < 0) {
        res.error = std::string("Cannot open seed: ") + std::strerror(errno);
        return res;
    }
    struct stat st {};
    if (fstat(seed_fd, &st) != 0 || st.st_size <= 0) {
        const int err = errno != 0 ? errno : EINVAL;
        close(seed_fd);
        res.error = std::string("Invalid seed file: ") + std::strerror(err);
        return res;
    }

    const int rc = PrepareUmlDisk(disk_dir, disk_name, target, seed_fd, static_cast<uint64_t>(st.st_size));
    close(seed_fd);
    if (rc != 0) {
        res.error = std::string("PrepareUmlDisk failed: ") + std::strerror(rc);
        OH_LOG_ERROR(LOG_APP, "PrepareUmlDisk failed rc=%{public}d", rc);
        return res;
    }
    OH_LOG_INFO(LOG_APP, "Prepared UML sparse disk: %{public}s", target_path.c_str());
    res.ok = true;
    res.disk_path = target_path;
    return res;
}

StartResult StartVm(const StartConfig &config) {
    StartResult res;
    if (config.disk_path.empty() || config.cache_dir.empty() || config.management_dir.empty()) {
        res.error = "diskPath, cacheDir, and managementDir are required";
        return res;
    }

    std::thread old_worker;
    std::thread old_reader;
    {
        std::lock_guard<std::mutex> guard(g_state.lock);
        if (g_state.running) {
            res.ok = true;
            res.running = true;
            res.forward_port = g_state.forward_port;
            return res;
        }
        if (!EnsureWorkerLoadedLocked()) {
            res.error = g_state.worker_error.empty() ? "libuml_shell_worker.so unavailable" : g_state.worker_error;
            return res;
        }
        JoinPreviousThreadsLocked(old_worker, old_reader);
    }
    if (old_reader.joinable()) {
        old_reader.join();
    }
    if (old_worker.joinable()) {
        old_worker.join();
    }

    if (MkdirP(config.cache_dir) != 0 || MkdirP(config.management_dir) != 0) {
        res.error = "Failed to create UML cache/management directories";
        return res;
    }
    // Remove stale mconsole socket if a previous run died ungracefully.
    unlink((config.management_dir + "/mconsole").c_str());

    int console_pair[2] = {-1, -1};
    if (socketpair(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0, console_pair) != 0) {
        res.error = std::string("socketpair failed: ") + std::strerror(errno);
        return res;
    }
    int report_pair[2] = {-1, -1};
    if (socketpair(AF_UNIX, SOCK_DGRAM | SOCK_CLOEXEC, 0, report_pair) != 0) {
        close(console_pair[0]);
        close(console_pair[1]);
        res.error = std::string("report socketpair failed: ") + std::strerror(errno);
        return res;
    }

    const int host_cpus = static_cast<int>(sysconf(_SC_NPROCESSORS_ONLN));
    const int max_cpus = std::max(1, std::min(host_cpus > 0 ? host_cpus : 2, 4));
    const int cpu_count = std::max(1, std::min(config.cpu_count > 0 ? config.cpu_count : 2, max_cpus));
    const int memory_mb = std::max(256, std::min(config.memory_mb > 0 ? config.memory_mb : 1024, 4096));
    const int forward_port = (config.forward_port >= 1 && config.forward_port <= 65535) ? config.forward_port : 3113;

    auto builder = std::make_shared<LaunchRequestBuilder>();
    LaunchInputs inputs;
    inputs.console_fd = console_pair[1];
    inputs.report_fd = report_pair[1];
    inputs.init = config.init.empty() ? "/init" : config.init;
    inputs.cache_dir = config.cache_dir;
    inputs.management_dir = config.management_dir;
    inputs.disk_path = config.disk_path;
    inputs.enable_network = true;
    inputs.memory_mib = memory_mb;
    inputs.cpu_count = cpu_count;
    inputs.host_forwards.push_back(
        "127.0.0.1:" + std::to_string(forward_port) + "-10.0.2.15:" + std::to_string(forward_port));

    if (builder->Build(inputs) != 0) {
        close(console_pair[0]);
        close(console_pair[1]);
        close(report_pair[0]);
        close(report_pair[1]);
        res.error = "Invalid UML launch configuration";
        return res;
    }

    MusepiUmlWorkerEntry worker_entry = nullptr;
    {
        std::lock_guard<std::mutex> guard(g_state.lock);
        g_state.log_ring.clear();
        g_state.cur_line.clear();
        g_state.ansi_state = 0;
        g_state.booted = false;
        g_state.exec_active = false;
        g_state.exec_saw_end = false;
        g_state.exec_buf.clear();
        g_state.stop_requested = false;
        g_state.management_dir = config.management_dir;
        g_state.console_peer_fd = console_pair[0];
        g_state.forward_port = forward_port;
        g_state.cpu_count = cpu_count;
        g_state.memory_mb = memory_mb;
        g_state.running = true;
        worker_entry = g_state.worker.entry;
        PushLogLineLocked("[vm] Linux 6.18 ARM64 UML booting (" + std::to_string(cpu_count) + " vCPU, " +
                          std::to_string(memory_mb) + " MiB RAM, fwd 127.0.0.1:" +
                          std::to_string(forward_port) + ")...");
    }

    const int peer_fd = console_pair[0];
    const int guest_console_fd = console_pair[1];
    const int report_read_fd = report_pair[0];
    const int report_write_fd = report_pair[1];

    g_state.reader_thread = std::thread([peer_fd]() {
        ConsoleReaderMain(peer_fd);
    });

    g_state.worker_thread = std::thread([worker_entry, builder, guest_console_fd, report_read_fd, report_write_fd]() {
        OH_LOG_INFO(LOG_APP, "UML worker thread entering UmlWorkerRun");
        worker_entry(builder->get());

        MusepiUmlExitReport report {};
        const ssize_t rlen = recv(report_read_fd, &report, sizeof(report), MSG_DONTWAIT);
        if (rlen == static_cast<ssize_t>(sizeof(report))) {
            OH_LOG_INFO(LOG_APP,
                        "UML worker exited: version=%{public}d error=%{public}d entry=%{public}d shutdown=%{public}d",
                        report.version, report.error, report.entry, report.shutdown);
            if (report.error != 0) {
                LogLine("[vm] exit error=" + std::to_string(report.error) +
                        " entry=" + std::to_string(report.entry) +
                        " shutdown=" + std::to_string(report.shutdown));
            }
        }
        close(report_read_fd);
        close(report_write_fd);
        close(guest_console_fd);

        g_state.stop_requested = true;
        {
            std::lock_guard<std::mutex> guard(g_state.lock);
            g_state.running = false;
            g_state.booted = false;
            g_state.forward_port = 0;
            if (g_state.console_peer_fd >= 0) {
                shutdown(g_state.console_peer_fd, SHUT_RDWR);
                close(g_state.console_peer_fd);
                g_state.console_peer_fd = -1;
            }
            PushLogLineLocked("[vm] stopped");
            g_state.exec_cv.notify_all();
        }
        OH_LOG_INFO(LOG_APP, "UML worker thread exited cleanly");
    });

    res.ok = true;
    res.running = true;
    res.forward_port = forward_port;
    return res;
}

bool StopVm() {
    std::string mgmt_dir;
    bool was_running = false;
    int peer_fd = -1;
    {
        std::lock_guard<std::mutex> guard(g_state.lock);
        was_running = g_state.running;
        mgmt_dir = g_state.management_dir;
        peer_fd = g_state.console_peer_fd;
        g_state.exec_cv.notify_all();
    }

    if (was_running) {
        ShutdownHooks hooks;
        hooks.mconsole = [&mgmt_dir](std::string_view cmd) {
            if (mgmt_dir.empty()) {
                return -ENOENT;
            }
            return UmlMconsoleRequest(mgmt_dir, cmd);
        };
        hooks.running = []() {
            std::lock_guard<std::mutex> guard(g_state.lock);
            return g_state.running;
        };
        hooks.sleep = [](int ms) {
            std::this_thread::sleep_for(std::chrono::milliseconds(ms));
        };
        const int rung = RunShutdownLadder(hooks, kStopWaitMs);
        OH_LOG_INFO(LOG_APP, "UML shutdown ladder finished at rung=%{public}d", rung);
        if (rung < 0 && peer_fd >= 0) {
            shutdown(peer_fd, SHUT_RDWR);
        }
    }

    g_state.stop_requested = true;
    std::thread wt;
    std::thread rt;
    {
        std::lock_guard<std::mutex> guard(g_state.lock);
        JoinPreviousThreadsLocked(wt, rt);
    }
    if (rt.joinable()) {
        rt.join();
    }
    if (wt.joinable()) {
        wt.join();
    }
    return true;
}

bool WriteConsole(const std::string &text) {
    int fd = -1;
    {
        std::lock_guard<std::mutex> guard(g_state.lock);
        if (!g_state.running || g_state.console_peer_fd < 0) {
            return false;
        }
        fd = g_state.console_peer_fd;
    }
    return WriteAllConsole(fd, text.data(), text.size());
}

std::vector<std::string> ReadLogs(int limit) {
    const int safe_limit = std::max(1, std::min(limit > 0 ? limit : kLogRingLines, kLogRingLines));
    std::lock_guard<std::mutex> guard(g_state.lock);
    const size_t total = g_state.log_ring.size();
    const size_t take = std::min<size_t>(static_cast<size_t>(safe_limit), total);
    return std::vector<std::string>(g_state.log_ring.end() - static_cast<ptrdiff_t>(take), g_state.log_ring.end());
}

ExecResult ExecCommand(const std::string &command, int timeout_ms) {
    ExecResult res;
    if (command.empty()) {
        res.error = "command is required";
        return res;
    }
    const int safe_timeout = std::max(1000, std::min(timeout_ms > 0 ? timeout_ms : 20000, 300000));

    std::lock_guard<std::mutex> exec_guard(g_state.exec_lock);

    int fd = -1;
    std::string begin_marker;
    std::string end_marker;
    {
        std::lock_guard<std::mutex> guard(g_state.lock);
        if (!g_state.running || g_state.console_peer_fd < 0) {
            res.error = "VM is not running";
            return res;
        }
        fd = g_state.console_peer_fd;
        const uint64_t seq = ++g_state.exec_seq;
        begin_marker = "__MUSEPI_B_" + std::to_string(seq) + "__";
        end_marker = "__MUSEPI_E_" + std::to_string(seq) + "__";
        g_state.exec_buf.clear();
        g_state.exec_end_marker = end_marker;
        g_state.exec_saw_end = false;
        g_state.exec_active = true;
    }

    const std::string seq_str = std::to_string(g_state.exec_seq);
    const std::string wrapped = "printf '\\n__MUSEPI_''B_" + seq_str + "__\\n'; " +
                                command +
                                "; printf '\\n__MUSEPI_''E_" + seq_str + "__\\n'\n";
    if (!WriteAllConsole(fd, wrapped.data(), wrapped.size())) {
        std::lock_guard<std::mutex> guard(g_state.lock);
        g_state.exec_active = false;
        g_state.exec_end_marker.clear();
        res.error = "Failed to send command to UML console";
        return res;
    }

    std::string captured;
    bool saw_end = false;
    bool stopped = false;
    {
        std::unique_lock<std::mutex> lock(g_state.lock);
        const auto deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(safe_timeout);
        g_state.exec_cv.wait_until(lock, deadline, []() {
            return g_state.exec_saw_end || !g_state.running || g_state.stop_requested.load();
        });
        saw_end = g_state.exec_saw_end;
        stopped = !g_state.running || g_state.stop_requested.load();
        captured = g_state.exec_buf;
        g_state.exec_active = false;
        g_state.exec_end_marker.clear();
    }

    size_t start_pos = captured.find(begin_marker);
    if (start_pos != std::string::npos) {
        start_pos += begin_marker.size();
        if (start_pos < captured.size() && captured[start_pos] == '\n') {
            ++start_pos;
        }
    } else {
        start_pos = 0;
    }
    size_t end_pos = captured.find(end_marker, start_pos);
    std::string body = end_pos == std::string::npos
                           ? captured.substr(start_pos)
                           : captured.substr(start_pos, end_pos - start_pos);
    while (!body.empty() && (body.back() == '\n' || body.back() == '\r')) {
        body.pop_back();
    }

    res.output = body;
    if (stopped && end_pos == std::string::npos) {
        res.ok = false;
        res.timed_out = false;
        res.error = "VM stopped while waiting for command";
    } else if (!saw_end && end_pos == std::string::npos) {
        res.ok = false;
        res.timed_out = true;
        res.error = "Command timed out after " + std::to_string(safe_timeout) + " ms";
    } else {
        res.ok = true;
        res.timed_out = false;
    }
    return res;
}

} // namespace musepi_uml
