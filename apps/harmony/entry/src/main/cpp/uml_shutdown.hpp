// SPDX-License-Identifier: MIT
#ifndef MUSEPI_UML_SHUTDOWN_HPP
#define MUSEPI_UML_SHUTDOWN_HPP

#include <algorithm>
#include <functional>
#include <string_view>

namespace musepi_uml {

constexpr int kShutdownPollMs = 100;

struct ShutdownHooks {
    std::function<int(std::string_view)> mconsole;
    std::function<bool()> running;
    std::function<void(int)> sleep;
};

inline bool WaitForSessionEnd(const ShutdownHooks &hooks, int wait_ms) {
    int waited = 0;
    while (hooks.running()) {
        if (waited >= wait_ms) {
            return false;
        }
        const int slice = std::min(kShutdownPollMs, wait_ms - waited);
        hooks.sleep(slice);
        waited += slice;
    }
    return true;
}

inline int RunShutdownLadder(const ShutdownHooks &hooks, int wait_ms) {
    if (!hooks.running()) {
        return 0;
    }
    hooks.mconsole("sync");
    if (hooks.mconsole("poweroff") == 0 && WaitForSessionEnd(hooks, wait_ms)) {
        return 0;
    }
    if (hooks.mconsole("sysrq i") != 0) {
        return -1;
    }
    return WaitForSessionEnd(hooks, wait_ms) ? 1 : -1;
}

} // namespace musepi_uml

#endif
