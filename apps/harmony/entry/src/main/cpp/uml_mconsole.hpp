// SPDX-License-Identifier: MIT
#ifndef MUSEPI_UML_MCONSOLE_HPP
#define MUSEPI_UML_MCONSOLE_HPP

#include <cerrno>
#include <chrono>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <poll.h>
#include <string>
#include <string_view>
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>

namespace musepi_uml {

constexpr int kMconsoleDefaultTimeoutMs = 4000;
constexpr size_t kMconsoleDataBytes = 512;

inline int UmlMconsoleRequest(const std::string &management_dir,
                              std::string_view action,
                              std::string *reply = nullptr,
                              int timeout_ms = kMconsoleDefaultTimeoutMs) {
    if (action.empty() || action.size() >= kMconsoleDataBytes || timeout_ms <= 0) {
        return -EINVAL;
    }
    const std::string path = management_dir + "/mconsole";
    if (path.size() >= sizeof(sockaddr_un::sun_path)) {
        return -ENAMETOOLONG;
    }
    const int fd = socket(AF_UNIX, SOCK_DGRAM | SOCK_CLOEXEC | SOCK_NONBLOCK, 0);
    if (fd < 0) {
        return -errno;
    }
    const sockaddr_un local {AF_UNIX, {}};
    if (bind(fd, reinterpret_cast<const sockaddr *>(&local), sizeof(sa_family_t)) < 0) {
        const int error = errno;
        close(fd);
        return -error;
    }
    sockaddr_un address {};
    address.sun_family = AF_UNIX;
    std::memcpy(address.sun_path, path.c_str(), path.size() + 1);
    if (connect(fd, reinterpret_cast<const sockaddr *>(&address), sizeof(address)) < 0) {
        const int error = errno;
        close(fd);
        return -error;
    }
    uint32_t header[3] = {0xcafebabeu, 2, static_cast<uint32_t>(action.size())};
    iovec segments[2] = {
        {header, sizeof(header)},
        {const_cast<char *>(action.data()), action.size()},
    };
    msghdr message {};
    message.msg_iov = segments;
    message.msg_iovlen = 2;
    while (sendmsg(fd, &message, 0) < 0) {
        if (errno == EINTR) {
            continue;
        }
        const int error = errno;
        close(fd);
        return -error;
    }

    using Clock = std::chrono::steady_clock;
    const auto deadline = Clock::now() + std::chrono::milliseconds(timeout_ms);
    for (;;) {
        const auto remaining = deadline - Clock::now();
        if (remaining <= Clock::duration::zero()) {
            close(fd);
            return -ETIMEDOUT;
        }
        const int wait_ms = static_cast<int>(std::chrono::ceil<std::chrono::milliseconds>(remaining).count());
        pollfd readable {fd, POLLIN, 0};
        const int ready = poll(&readable, 1, wait_ms);
        if (ready < 0) {
            if (errno == EINTR) {
                continue;
            }
            const int error = errno;
            close(fd);
            return -error;
        }
        if (ready > 0) {
            break;
        }
    }

    unsigned char buffer[12 + kMconsoleDataBytes];
    const auto received = recv(fd, buffer, sizeof(buffer), MSG_TRUNC | MSG_DONTWAIT);
    const int received_errno = errno;
    close(fd);
    if (received < 0) {
        return -received_errno;
    }
    if (received > static_cast<ssize_t>(sizeof(buffer))) {
        return -EPROTO;
    }
    uint32_t error = 0, more = 0, length = 0;
    std::memcpy(&error, buffer, 4);
    std::memcpy(&more, buffer + 4, 4);
    std::memcpy(&length, buffer + 8, 4);
    if (error) {
        return -EIO;
    }
    if (more || length == 0 || length > kMconsoleDataBytes ||
        received != static_cast<ssize_t>(12 + length) || buffer[12 + length - 1] != '\0') {
        return -EPROTO;
    }
    if (reply) {
        reply->assign(reinterpret_cast<const char *>(buffer + 12), length - 1);
    }
    return 0;
}

} // namespace musepi_uml

#endif
