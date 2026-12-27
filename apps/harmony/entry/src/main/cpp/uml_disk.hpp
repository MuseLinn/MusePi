// SPDX-License-Identifier: MIT
#ifndef MUSEPI_UML_DISK_HPP
#define MUSEPI_UML_DISK_HPP

#include <cstdint>
#include <string>

namespace musepi_uml {

inline constexpr uint64_t kDefaultUmlDiskBytes = 128ULL << 30;

// Materializes directory/name as a sparse target_bytes disk from the gzipped
// HISHDISK extent container at seed_fd (seed_length bytes from offset 0).
// Returns 0 on success or a positive errno value.
int PrepareUmlDisk(const std::string &directory,
                   const std::string &name,
                   uint64_t target_bytes,
                   int seed_fd,
                   uint64_t seed_length);

} // namespace musepi_uml

#endif
