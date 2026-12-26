#ifndef _GNU_SOURCE
#define _GNU_SOURCE
#endif
#include "musepi_vm_runtime.h"

#include <arpa/inet.h>
#include <errno.h>
#include <hilog/log.h>
#include <netinet/in.h>
#include <pthread.h>
#include <stdarg.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/select.h>
#include <sys/stat.h>
#include <sys/time.h>
#include <time.h>
#include <unistd.h>
#include <zlib.h>

#include "cutils.h"
#include "virtio.h"
#include "machine.h"
#include "slirp/libslirp.h"

#undef LOG_DOMAIN
#undef LOG_TAG
#define LOG_DOMAIN 0x0001
#define LOG_TAG "MusepiLinuxVm"

#define INPUT_QUEUE_SIZE 65536
#define MAX_EXEC_CYCLE 500000
#define MIN_MEMORY_MB 32
#define MAX_MEMORY_MB 1024
#define MAX_IMAGE_FILE_BYTES (64 * 1024 * 1024)
#define TAR_BLOCK_SIZE 512

typedef struct BlockDeviceFile {
    FILE *f;
    int64_t sector_count;
    bool read_only;
} BlockDeviceFile;

typedef struct MusepiVmState {
    pthread_mutex_t lock;
    pthread_mutex_t exec_lock;
    pthread_cond_t exec_cond;

    bool running;
    bool thread_joinable;
    bool booted;
    _Atomic bool stop_requested;
    pthread_t vm_thread;
    int forward_port;

    /* Owned by the VM thread once started. */
    VirtMachine *vm;
    Slirp *slirp;
    EthernetDevice *net;
    BlockDevice *block_dev;
    BlockDeviceFile *block_file;
    CharacterDevice console_dev;
    uint8_t *bios_buf;
    uint8_t *kernel_buf;

    /* 256-line console log ring buffer (protected by lock). */
    char log_ring[MUSEPI_VM_LOG_RING_LINES][MUSEPI_VM_LOG_LINE_MAX];
    int log_head;
    int log_count;
    char cur_line[MUSEPI_VM_LOG_LINE_MAX];
    size_t cur_line_len;
    int ansi_state; /* 0=normal, 1=saw ESC, 2=inside CSI */

    /* Console input queue (protected by lock). */
    uint8_t input_buf[INPUT_QUEUE_SIZE];
    size_t input_head;
    size_t input_tail;
    size_t input_len;

    /* Active execCommand() capture buffer (protected by lock). */
    bool exec_active;
    char *exec_buf;
    size_t exec_len;
    size_t exec_cap;
    char exec_end_marker[64];
    bool exec_saw_end;
    uint64_t exec_seq;
} MusepiVmState;

static MusepiVmState g_vm = {
    .lock = PTHREAD_MUTEX_INITIALIZER,
    .exec_lock = PTHREAD_MUTEX_INITIALIZER,
    .exec_cond = PTHREAD_COND_INITIALIZER,
    .stop_requested = false,
};

/* ---- Forward helpers ---- */

static void set_err(char *buf, size_t size, const char *fmt, ...) {
    if (!buf || size == 0) {
        return;
    }
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(buf, size, fmt, ap);
    va_end(ap);
}

static bool ends_with_shell_prompt(const char *line, size_t len) {
    while (len > 0 && (line[len - 1] == ' ' || line[len - 1] == '\t')) {
        len--;
    }
    if (len >= 3 && line[len - 3] == '~' && line[len - 2] == ' ' && line[len - 1] == '#') {
        return true;
    }
    if (len >= 3 && line[len - 3] == '/' && line[len - 2] == ' ' && line[len - 1] == '#') {
        return true;
    }
    if (len >= 2 && line[len - 2] == '~' && line[len - 1] == '#') {
        return true;
    }
    if (len >= 2 && line[len - 2] == '/' && line[len - 1] == '#') {
        return true;
    }
    return false;
}

/* Caller must hold g_vm.lock. */
static void ring_push_line_locked(const char *line, size_t len) {
    size_t n = len < (MUSEPI_VM_LOG_LINE_MAX - 1) ? len : (MUSEPI_VM_LOG_LINE_MAX - 1);
    int idx;
    if (g_vm.log_count < MUSEPI_VM_LOG_RING_LINES) {
        idx = (g_vm.log_head + g_vm.log_count) % MUSEPI_VM_LOG_RING_LINES;
        g_vm.log_count++;
    } else {
        idx = g_vm.log_head;
        g_vm.log_head = (g_vm.log_head + 1) % MUSEPI_VM_LOG_RING_LINES;
    }
    if (n > 0) {
        memcpy(g_vm.log_ring[idx], line, n);
    }
    g_vm.log_ring[idx][n] = '\0';
}

static void log_line_internal(const char *msg) {
    pthread_mutex_lock(&g_vm.lock);
    ring_push_line_locked(msg, strlen(msg));
    pthread_mutex_unlock(&g_vm.lock);
}

/* Required by TinyEMU riscv_machine.c (replaces machine.c). */
void __attribute__((format(printf, 1, 2))) vm_error(const char *fmt, ...) {
    char buf[MUSEPI_VM_LOG_LINE_MAX];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(buf, sizeof(buf), fmt, ap);
    va_end(ap);
    OH_LOG_ERROR(LOG_APP, "TinyEMU: %{public}s", buf);
    log_line_internal(buf);
}

/* ---- Console CharacterDevice ---- */

static void console_append_byte_locked(uint8_t ch) {
    /* Strip basic ANSI CSI escape sequences so logs and prompt checks stay clean. */
    if (g_vm.ansi_state == 1) {
        if (ch == '[') {
            g_vm.ansi_state = 2;
        } else {
            g_vm.ansi_state = 0;
        }
        return;
    }
    if (g_vm.ansi_state == 2) {
        if ((ch >= '@' && ch <= '~')) {
            g_vm.ansi_state = 0;
        }
        return;
    }
    if (ch == 0x1b) {
        g_vm.ansi_state = 1;
        return;
    }
    if (ch == '\r') {
        return;
    }
    if (ch == '\n') {
        g_vm.cur_line[g_vm.cur_line_len] = '\0';
        if (ends_with_shell_prompt(g_vm.cur_line, g_vm.cur_line_len)) {
            g_vm.booted = true;
        }
        ring_push_line_locked(g_vm.cur_line, g_vm.cur_line_len);
        g_vm.cur_line_len = 0;
    } else if (ch >= 0x20 || ch == '\t') {
        if (g_vm.cur_line_len < MUSEPI_VM_LOG_LINE_MAX - 1) {
            g_vm.cur_line[g_vm.cur_line_len++] = (char)ch;
            g_vm.cur_line[g_vm.cur_line_len] = '\0';
            if (ends_with_shell_prompt(g_vm.cur_line, g_vm.cur_line_len)) {
                g_vm.booted = true;
            }
        }
    }

    if (g_vm.exec_active && g_vm.exec_buf && g_vm.exec_len < g_vm.exec_cap - 1) {
        if (ch == '\n' || ch == '\t' || ch >= 0x20) {
            g_vm.exec_buf[g_vm.exec_len++] = (char)ch;
            g_vm.exec_buf[g_vm.exec_len] = '\0';
        }
    }
}

static void console_write_data(void *opaque, const uint8_t *buf, int len) {
    (void)opaque;
    if (!buf || len <= 0) {
        return;
    }
    pthread_mutex_lock(&g_vm.lock);
    for (int i = 0; i < len; i++) {
        console_append_byte_locked(buf[i]);
    }
    if (g_vm.exec_active && !g_vm.exec_saw_end && g_vm.exec_end_marker[0] != '\0' &&
        g_vm.exec_buf && strstr(g_vm.exec_buf, g_vm.exec_end_marker) != NULL) {
        g_vm.exec_saw_end = true;
        pthread_cond_broadcast(&g_vm.exec_cond);
    }
    pthread_mutex_unlock(&g_vm.lock);
}

static int console_read_data(void *opaque, uint8_t *buf, int len) {
    (void)opaque;
    if (!buf || len <= 0) {
        return 0;
    }
    pthread_mutex_lock(&g_vm.lock);
    int n = (int)(g_vm.input_len < (size_t)len ? g_vm.input_len : (size_t)len);
    for (int i = 0; i < n; i++) {
        buf[i] = g_vm.input_buf[g_vm.input_head];
        g_vm.input_head = (g_vm.input_head + 1) % INPUT_QUEUE_SIZE;
    }
    g_vm.input_len -= (size_t)n;
    pthread_mutex_unlock(&g_vm.lock);
    return n;
}

static bool enqueue_console_input(const char *data, size_t len) {
    if (!data || len == 0) {
        return true;
    }
    pthread_mutex_lock(&g_vm.lock);
    if (!g_vm.running) {
        pthread_mutex_unlock(&g_vm.lock);
        return false;
    }
    size_t avail = INPUT_QUEUE_SIZE - g_vm.input_len;
    if (len > avail) {
        pthread_mutex_unlock(&g_vm.lock);
        return false;
    }
    for (size_t i = 0; i < len; i++) {
        g_vm.input_buf[g_vm.input_tail] = (uint8_t)data[i];
        g_vm.input_tail = (g_vm.input_tail + 1) % INPUT_QUEUE_SIZE;
    }
    g_vm.input_len += len;
    pthread_mutex_unlock(&g_vm.lock);
    return true;
}

/* ---- BlockDevice backed by root-riscv64.bin ---- */

static int64_t block_file_get_sector_count(BlockDevice *bs) {
    BlockDeviceFile *bf = bs->opaque;
    return bf ? bf->sector_count : 0;
}

static int block_file_read_async(BlockDevice *bs,
                                 uint64_t sector_num,
                                 uint8_t *buf,
                                 int n,
                                 BlockDeviceCompletionFunc *cb,
                                 void *opaque) {
    (void)cb;
    (void)opaque;
    BlockDeviceFile *bf = bs->opaque;
    if (!bf || !bf->f || n < 0) {
        return -1;
    }
    if ((int64_t)(sector_num + (uint64_t)n) > bf->sector_count) {
        return -1;
    }
    if (fseeko(bf->f, (off_t)(sector_num * 512ULL), SEEK_SET) != 0) {
        return -1;
    }
    size_t got = fread(buf, 512, (size_t)n, bf->f);
    if (got != (size_t)n) {
        return -1;
    }
    return 0;
}

static int block_file_write_async(BlockDevice *bs,
                                  uint64_t sector_num,
                                  const uint8_t *buf,
                                  int n,
                                  BlockDeviceCompletionFunc *cb,
                                  void *opaque) {
    (void)cb;
    (void)opaque;
    BlockDeviceFile *bf = bs->opaque;
    if (!bf || !bf->f || bf->read_only || n < 0) {
        return -1;
    }
    if ((int64_t)(sector_num + (uint64_t)n) > bf->sector_count) {
        return -1;
    }
    if (fseeko(bf->f, (off_t)(sector_num * 512ULL), SEEK_SET) != 0) {
        return -1;
    }
    size_t put = fwrite(buf, 512, (size_t)n, bf->f);
    if (put != (size_t)n) {
        return -1;
    }
    return 0;
}

static BlockDevice *open_block_file(const char *path,
                                    BlockDeviceFile **out_bf,
                                    char *err_buf,
                                    size_t err_size) {
    bool ro = false;
    FILE *f = fopen(path, "r+b");
    if (!f) {
        f = fopen(path, "rb");
        ro = true;
    }
    if (!f) {
        set_err(err_buf, err_size, "Cannot open rootfs %s: %s", path, strerror(errno));
        return NULL;
    }
    if (fseeko(f, 0, SEEK_END) != 0) {
        set_err(err_buf, err_size, "Cannot seek rootfs %s: %s", path, strerror(errno));
        fclose(f);
        return NULL;
    }
    off_t fsize = ftello(f);
    if (fsize < 512) {
        set_err(err_buf, err_size, "Rootfs file is too small: %lld bytes", (long long)fsize);
        fclose(f);
        return NULL;
    }

    BlockDeviceFile *bf = calloc(1, sizeof(*bf));
    BlockDevice *bs = calloc(1, sizeof(*bs));
    if (!bf || !bs) {
        free(bf);
        free(bs);
        fclose(f);
        set_err(err_buf, err_size, "Out of memory opening rootfs");
        return NULL;
    }
    bf->f = f;
    bf->sector_count = (int64_t)(fsize / 512);
    bf->read_only = ro;

    bs->get_sector_count = block_file_get_sector_count;
    bs->read_async = block_file_read_async;
    bs->write_async = block_file_write_async;
    bs->opaque = bf;

    *out_bf = bf;
    return bs;
}

static void close_block_file(BlockDevice *bs, BlockDeviceFile *bf) {
    if (bf) {
        if (bf->f) {
            if (!bf->read_only) {
                fflush(bf->f);
            }
            fclose(bf->f);
            bf->f = NULL;
        }
        free(bf);
    }
    free(bs);
}

/* ---- SLiRP EthernetDevice ---- */

int slirp_can_output(void *opaque) {
    EthernetDevice *net = opaque;
    if (!net || !net->device_can_write_packet) {
        return 0;
    }
    return net->device_can_write_packet(net);
}

void slirp_output(void *opaque, const uint8_t *pkt, int pkt_len) {
    EthernetDevice *net = opaque;
    if (!net || !net->device_write_packet || !pkt || pkt_len <= 0) {
        return;
    }
    net->device_write_packet(net, pkt, pkt_len);
}

static void slirp_write_packet(EthernetDevice *net, const uint8_t *buf, int len) {
    Slirp *slirp = net->opaque;
    if (slirp && buf && len > 0) {
        slirp_input(slirp, buf, len);
    }
}

static void slirp_select_fill_cb(EthernetDevice *net,
                                 int *pfd_max,
                                 fd_set *rfds,
                                 fd_set *wfds,
                                 fd_set *efds,
                                 int *pdelay) {
    (void)pdelay;
    Slirp *slirp = net->opaque;
    if (slirp) {
        slirp_select_fill(slirp, pfd_max, rfds, wfds, efds);
    }
}

static void slirp_select_poll_cb(EthernetDevice *net,
                                 fd_set *rfds,
                                 fd_set *wfds,
                                 fd_set *efds,
                                 int select_ret) {
    Slirp *slirp = net->opaque;
    if (slirp) {
        slirp_select_poll(slirp, rfds, wfds, efds, select_ret < 0 ? 1 : 0);
    }
}

static EthernetDevice *create_slirp_net(int forward_port,
                                        Slirp **out_slirp,
                                        int *out_actual_port) {
    EthernetDevice *net = calloc(1, sizeof(*net));
    if (!net) {
        return NULL;
    }
    net->mac_addr[0] = 0x02;
    net->mac_addr[1] = 0x00;
    net->mac_addr[2] = 0x00;
    net->mac_addr[3] = 0x00;
    net->mac_addr[4] = 0x00;
    net->mac_addr[5] = 0x01;

    struct in_addr vnetwork, vnetmask, vhost, vdhcp, vdns;
    inet_pton(AF_INET, "10.0.2.0", &vnetwork);
    inet_pton(AF_INET, "255.255.255.0", &vnetmask);
    inet_pton(AF_INET, "10.0.2.2", &vhost);
    inet_pton(AF_INET, "10.0.2.15", &vdhcp);
    inet_pton(AF_INET, "10.0.2.3", &vdns);

    Slirp *slirp = slirp_init(0, vnetwork, vnetmask, vhost,
                              "musepi-vm", NULL, NULL, vdhcp, vdns, net);
    if (!slirp) {
        free(net);
        return NULL;
    }

    int actual_port = 0;
    if (forward_port > 0 && forward_port <= 65535) {
        struct in_addr host_loopback, guest_addr;
        host_loopback.s_addr = htonl(INADDR_LOOPBACK);
        guest_addr = vdhcp;
        if (slirp_add_hostfwd(slirp, 0, host_loopback, forward_port,
                              guest_addr, forward_port) == 0) {
            actual_port = forward_port;
            OH_LOG_INFO(LOG_APP, "SLiRP loopback forward enabled: 127.0.0.1:%{public}d -> 10.0.2.15:%{public}d",
                        forward_port, forward_port);
        } else {
            OH_LOG_WARN(LOG_APP, "SLiRP loopback forward failed for port %{public}d (errno=%{public}d)",
                        forward_port, errno);
            log_line_internal("[vm] warning: loopback port forward unavailable");
        }
    }

    net->opaque = slirp;
    net->write_packet = slirp_write_packet;
    net->select_fill = slirp_select_fill_cb;
    net->select_poll = slirp_select_poll_cb;

    *out_slirp = slirp;
    if (out_actual_port) {
        *out_actual_port = actual_port;
    }
    return net;
}

/* ---- File loader ---- */

static uint8_t *load_binary_file(const char *path,
                                 int *out_len,
                                 char *err_buf,
                                 size_t err_size) {
    FILE *f = fopen(path, "rb");
    if (!f) {
        set_err(err_buf, err_size, "Cannot open %s: %s", path, strerror(errno));
        return NULL;
    }
    if (fseeko(f, 0, SEEK_END) != 0) {
        set_err(err_buf, err_size, "Cannot seek %s: %s", path, strerror(errno));
        fclose(f);
        return NULL;
    }
    off_t sz = ftello(f);
    if (sz <= 0 || sz > MAX_IMAGE_FILE_BYTES) {
        set_err(err_buf, err_size, "Invalid file size for %s: %lld", path, (long long)sz);
        fclose(f);
        return NULL;
    }
    if (fseeko(f, 0, SEEK_SET) != 0) {
        set_err(err_buf, err_size, "Cannot rewind %s: %s", path, strerror(errno));
        fclose(f);
        return NULL;
    }
    uint8_t *buf = malloc((size_t)sz);
    if (!buf) {
        set_err(err_buf, err_size, "Out of memory loading %s", path);
        fclose(f);
        return NULL;
    }
    if (fread(buf, 1, (size_t)sz, f) != (size_t)sz) {
        set_err(err_buf, err_size, "Short read loading %s", path);
        free(buf);
        fclose(f);
        return NULL;
    }
    fclose(f);
    *out_len = (int)sz;
    return buf;
}

/* ---- VM worker thread ---- */

static void cleanup_vm_resources(void) {
    if (g_vm.slirp) {
        slirp_cleanup(g_vm.slirp);
        g_vm.slirp = NULL;
    }
    if (g_vm.vm) {
        riscv_machine_class.virt_machine_end(g_vm.vm);
        g_vm.vm = NULL;
    }
    if (g_vm.block_dev || g_vm.block_file) {
        close_block_file(g_vm.block_dev, g_vm.block_file);
        g_vm.block_dev = NULL;
        g_vm.block_file = NULL;
    }
    free(g_vm.net);
    g_vm.net = NULL;
    free(g_vm.bios_buf);
    g_vm.bios_buf = NULL;
    free(g_vm.kernel_buf);
    g_vm.kernel_buf = NULL;
}

static void *vm_thread_main(void *arg) {
    (void)arg;
    OH_LOG_INFO(LOG_APP, "TinyEMU RISC-V 64 VM thread started");

    VirtMachine *vm = g_vm.vm;
    if (vm->net && vm->net->device_set_carrier) {
        vm->net->device_set_carrier(vm->net, TRUE);
    }

    while (!atomic_load_explicit(&g_vm.stop_requested, memory_order_acquire) &&
           !vm->embed_poweroff) {
        int delay = virt_machine_get_sleep_duration(vm, 10);
        if (delay < 0) {
            delay = 0;
        }
        if (delay > 10) {
            delay = 10;
        }

        /* Pump pending console input into virtio-console when guest is ready. */
        if (vm->console_dev && virtio_console_can_write_data(vm->console_dev)) {
            int max_len = virtio_console_get_write_len(vm->console_dev);
            if (max_len > 0) {
                uint8_t tmp[64];
                int ask = max_len < (int)sizeof(tmp) ? max_len : (int)sizeof(tmp);
                int got = console_read_data(NULL, tmp, ask);
                if (got > 0) {
                    virtio_console_write_data(vm->console_dev, tmp, got);
                    delay = 0;
                }
            }
        }

        pthread_mutex_lock(&g_vm.lock);
        if (g_vm.input_len > 0 || g_vm.exec_active) {
            delay = 0;
        }
        pthread_mutex_unlock(&g_vm.lock);

        fd_set rfds, wfds, efds;
        FD_ZERO(&rfds);
        FD_ZERO(&wfds);
        FD_ZERO(&efds);
        int fd_max = -1;

        if (vm->net && vm->net->select_fill) {
            vm->net->select_fill(vm->net, &fd_max, &rfds, &wfds, &efds, &delay);
        }

        if (delay > 0 || fd_max >= 0) {
            struct timeval tv;
            tv.tv_sec = delay / 1000;
            tv.tv_usec = (delay % 1000) * 1000;
            int sel = select(fd_max + 1, &rfds, &wfds, &efds, &tv);
            if (vm->net && vm->net->select_poll) {
                vm->net->select_poll(vm->net, &rfds, &wfds, &efds, sel);
            }
        }

        if (atomic_load_explicit(&g_vm.stop_requested, memory_order_acquire) ||
            vm->embed_poweroff) {
            break;
        }

        virt_machine_interp(vm, MAX_EXEC_CYCLE);
    }

    if (vm->embed_poweroff) {
        log_line_internal("[vm] guest powered off");
    } else {
        log_line_internal("[vm] stopped");
    }

    cleanup_vm_resources();

    pthread_mutex_lock(&g_vm.lock);
    g_vm.running = false;
    g_vm.booted = false;
    g_vm.forward_port = 0;
    pthread_cond_broadcast(&g_vm.exec_cond);
    pthread_mutex_unlock(&g_vm.lock);

    OH_LOG_INFO(LOG_APP, "TinyEMU RISC-V 64 VM thread exited cleanly");
    return NULL;
}

/* ---- Pure-C streaming .tar.gz extractor using zlib ---- */

static int mkdir_p(const char *path) {
    char tmp[MUSEPI_VM_PATH_MAX];
    size_t len = strlen(path);
    if (len == 0 || len >= sizeof(tmp)) {
        return -1;
    }
    memcpy(tmp, path, len + 1);
    while (len > 1 && tmp[len - 1] == '/') {
        tmp[--len] = '\0';
    }
    for (char *p = tmp + 1; *p; p++) {
        if (*p == '/') {
            *p = '\0';
            if (mkdir(tmp, 0755) != 0 && errno != EEXIST) {
                return -1;
            }
            *p = '/';
        }
    }
    if (mkdir(tmp, 0755) != 0 && errno != EEXIST) {
        return -1;
    }
    return 0;
}

static uint64_t parse_tar_octal(const char *buf, size_t len) {
    uint64_t val = 0;
    size_t i = 0;
    while (i < len && (buf[i] == ' ' || buf[i] == '\0')) {
        i++;
    }
    while (i < len && buf[i] >= '0' && buf[i] <= '7') {
        val = (val << 3) | (uint64_t)(buf[i] - '0');
        i++;
    }
    return val;
}

static bool is_tar_zero_block(const uint8_t *blk) {
    for (int i = 0; i < TAR_BLOCK_SIZE; i++) {
        if (blk[i] != 0) {
            return false;
        }
    }
    return true;
}

/* Validates a tar entry path and strips its leading directory component.
 * Rejects absolute paths, backslashes, and any ".." segment. */
static bool sanitize_tar_entry_name(const char *raw, char *out_name, size_t out_size) {
    if (!raw || raw[0] == '\0' || raw[0] == '/' || raw[0] == '\\') {
        return false;
    }
    if (strchr(raw, '\\') != NULL) {
        return false;
    }
    const char *p = raw;
    if (p[0] == '.' && p[1] == '/') {
        p += 2;
    }
    /* Reject Windows drive prefix like C: */
    if (((p[0] >= 'A' && p[0] <= 'Z') || (p[0] >= 'a' && p[0] <= 'z')) && p[1] == ':') {
        return false;
    }
    /* Validate segments before stripping top-level directory. */
    const char *seg = p;
    while (*seg) {
        const char *slash = strchr(seg, '/');
        size_t slen = slash ? (size_t)(slash - seg) : strlen(seg);
        if (slen == 2 && seg[0] == '.' && seg[1] == '.') {
            return false;
        }
        if (!slash) {
            break;
        }
        seg = slash + 1;
    }

    const char *first_slash = strchr(p, '/');
    const char *stripped = first_slash ? first_slash + 1 : p;
    if (stripped[0] == '\0') {
        return false;
    }
    size_t n = strlen(stripped);
    if (n >= out_size) {
        return false;
    }
    memcpy(out_name, stripped, n + 1);
    return true;
}

static int gz_read_exact(gzFile gz, void *buf, size_t len) {
    uint8_t *p = (uint8_t *)buf;
    size_t left = len;
    while (left > 0) {
        unsigned int chunk = left > 65536U ? 65536U : (unsigned int)left;
        int got = gzread(gz, p, chunk);
        if (got <= 0) {
            return -1;
        }
        p += (size_t)got;
        left -= (size_t)got;
    }
    return 0;
}

static int gz_skip_exact(gzFile gz, uint64_t len) {
    uint8_t scratch[8192];
    while (len > 0) {
        unsigned int chunk = len > sizeof(scratch) ? (unsigned int)sizeof(scratch) : (unsigned int)len;
        int got = gzread(gz, scratch, chunk);
        if (got <= 0) {
            return -1;
        }
        len -= (uint64_t)got;
    }
    return 0;
}

void musepi_vm_extract_disk_image(const char *archive_path,
                                  const char *target_dir,
                                  MusepiVmExtractResult *out) {
    memset(out, 0, sizeof(*out));
    if (!archive_path || !archive_path[0] || !target_dir || !target_dir[0]) {
        set_err(out->error, sizeof(out->error), "archivePath and targetDir are required");
        return;
    }
    if (mkdir_p(target_dir) != 0) {
        set_err(out->error, sizeof(out->error), "Failed to create targetDir %s: %s",
                target_dir, strerror(errno));
        return;
    }

    gzFile gz = gzopen(archive_path, "rb");
    if (!gz) {
        set_err(out->error, sizeof(out->error), "Failed to open archive %s: %s",
                archive_path, strerror(errno));
        return;
    }

    uint8_t hdr[TAR_BLOCK_SIZE];
    char long_name[MUSEPI_VM_PATH_MAX];
    long_name[0] = '\0';
    bool has_long_name = false;
    bool got_bios = false, got_kernel = false, got_rootfs = false;
    bool failed = false;

    while (1) {
        int r = gzread(gz, hdr, TAR_BLOCK_SIZE);
        if (r == 0) {
            break;
        }
        if (r < 0) {
            set_err(out->error, sizeof(out->error), "zlib read error while reading tar header");
            failed = true;
            break;
        }
        if (r < TAR_BLOCK_SIZE) {
            if (gz_read_exact(gz, hdr + r, (size_t)(TAR_BLOCK_SIZE - r)) != 0) {
                set_err(out->error, sizeof(out->error), "Truncated tar header");
                failed = true;
                break;
            }
        }
        if (is_tar_zero_block(hdr)) {
            break;
        }

        uint64_t size = parse_tar_octal((const char *)(hdr + 124), 12);
        uint64_t padded = ((size + TAR_BLOCK_SIZE - 1) / TAR_BLOCK_SIZE) * TAR_BLOCK_SIZE;
        char typeflag = (char)hdr[156];

        if (typeflag == 'L') {
            /* GNU long filename metadata. */
            if (size >= sizeof(long_name)) {
                set_err(out->error, sizeof(out->error), "Tar long filename exceeds limit");
                failed = true;
                break;
            }
            if (size > 0 && gz_read_exact(gz, long_name, (size_t)size) != 0) {
                set_err(out->error, sizeof(out->error), "Truncated tar long filename");
                failed = true;
                break;
            }
            long_name[size] = '\0';
            has_long_name = true;
            if (padded > size && gz_skip_exact(gz, padded - size) != 0) {
                set_err(out->error, sizeof(out->error), "Truncated tar long filename padding");
                failed = true;
                break;
            }
            continue;
        }

        char raw_path[MUSEPI_VM_PATH_MAX];
        if (has_long_name) {
            snprintf(raw_path, sizeof(raw_path), "%s", long_name);
            has_long_name = false;
            long_name[0] = '\0';
        } else {
            char name[101];
            char prefix[156];
            memcpy(name, hdr, 100);
            name[100] = '\0';
            memcpy(prefix, hdr + 345, 155);
            prefix[155] = '\0';
            if (prefix[0] != '\0' && memcmp(hdr + 257, "ustar", 5) == 0) {
                snprintf(raw_path, sizeof(raw_path), "%s/%s", prefix, name);
            } else {
                snprintf(raw_path, sizeof(raw_path), "%s", name);
            }
        }

        char rel_name[MUSEPI_VM_PATH_MAX];
        bool is_regular = (typeflag == '0' || typeflag == '\0');
        if (!is_regular) {
            /* Skip directories, symlinks, etc. */
            if (padded > 0 && gz_skip_exact(gz, padded) != 0) {
                set_err(out->error, sizeof(out->error), "Truncated tar entry body");
                failed = true;
                break;
            }
            continue;
        }

        if (!sanitize_tar_entry_name(raw_path, rel_name, sizeof(rel_name))) {
            set_err(out->error, sizeof(out->error), "Rejected unsafe archive path: %s", raw_path);
            failed = true;
            break;
        }

        bool want_bios = (strcmp(rel_name, "bbl64.bin") == 0);
        bool want_kernel = (strcmp(rel_name, "kernel-riscv64.bin") == 0);
        bool want_rootfs = (strcmp(rel_name, "root-riscv64.bin") == 0);

        if (!want_bios && !want_kernel && !want_rootfs) {
            if (padded > 0 && gz_skip_exact(gz, padded) != 0) {
                set_err(out->error, sizeof(out->error), "Truncated tar entry body");
                failed = true;
                break;
            }
            continue;
        }

        char dest[MUSEPI_VM_PATH_MAX];
        size_t tlen = strlen(target_dir);
        const char *sep = (tlen > 0 && target_dir[tlen - 1] == '/') ? "" : "/";
        int n = snprintf(dest, sizeof(dest), "%s%s%s", target_dir, sep, rel_name);
        if (n <= 0 || (size_t)n >= sizeof(dest)) {
            set_err(out->error, sizeof(out->error), "Destination path too long");
            failed = true;
            break;
        }

        FILE *wf = fopen(dest, "wb");
        if (!wf) {
            set_err(out->error, sizeof(out->error), "Cannot create %s: %s", dest, strerror(errno));
            failed = true;
            break;
        }

        uint8_t copy_buf[65536];
        uint64_t rem = size;
        while (rem > 0) {
            unsigned int chunk = rem > sizeof(copy_buf) ? (unsigned int)sizeof(copy_buf) : (unsigned int)rem;
            int got = gzread(gz, copy_buf, chunk);
            if (got <= 0) {
                set_err(out->error, sizeof(out->error), "Truncated gzip stream extracting %s", rel_name);
                failed = true;
                break;
            }
            if (fwrite(copy_buf, 1, (size_t)got, wf) != (size_t)got) {
                set_err(out->error, sizeof(out->error), "Write error extracting %s: %s",
                        rel_name, strerror(errno));
                failed = true;
                break;
            }
            rem -= (uint64_t)got;
        }
        fclose(wf);
        if (failed) {
            break;
        }
        if (padded > size && gz_skip_exact(gz, padded - size) != 0) {
            set_err(out->error, sizeof(out->error), "Truncated tar padding for %s", rel_name);
            failed = true;
            break;
        }

        if (want_bios && size > 0) {
            snprintf(out->bios_path, sizeof(out->bios_path), "%s", dest);
            got_bios = true;
        } else if (want_kernel && size > 0) {
            snprintf(out->kernel_path, sizeof(out->kernel_path), "%s", dest);
            got_kernel = true;
        } else if (want_rootfs && size > 0) {
            snprintf(out->rootfs_path, sizeof(out->rootfs_path), "%s", dest);
            got_rootfs = true;
        }
    }

    gzclose(gz);

    if (failed) {
        return;
    }
    if (!got_bios || !got_kernel || !got_rootfs) {
        set_err(out->error, sizeof(out->error),
                "Archive missing required files (bios=%d kernel=%d rootfs=%d)",
                got_bios ? 1 : 0, got_kernel ? 1 : 0, got_rootfs ? 1 : 0);
        return;
    }
    out->ok = true;
    OH_LOG_INFO(LOG_APP, "Extracted RISC-V 64 image into %{public}s", target_dir);
}

/* ---- Public runtime API ---- */

bool musepi_vm_is_available(void) {
    return true;
}

void musepi_vm_get_engine_info(MusepiVmEngineInfo *out) {
    pthread_mutex_lock(&g_vm.lock);
    out->available = true;
    out->engine = "tinyemu-2019-12-21";
    out->arch = "riscv64";
    out->abi = "arm64-v8a";
    out->running = g_vm.running;
    out->booted = g_vm.booted;
    out->forward_port = g_vm.forward_port;
    out->log_count = g_vm.log_count;
    pthread_mutex_unlock(&g_vm.lock);
}

void musepi_vm_start(const MusepiVmStartConfig *cfg, MusepiVmStartResult *out) {
    memset(out, 0, sizeof(*out));
    if (!cfg || !cfg->bios_path[0] || !cfg->kernel_path[0] || !cfg->rootfs_path[0]) {
        set_err(out->error, sizeof(out->error), "biosPath, kernelPath, and rootfsPath are required");
        return;
    }

    /* Join any previously exited VM thread before starting a fresh instance. */
    pthread_mutex_lock(&g_vm.lock);
    if (g_vm.running) {
        int port = g_vm.forward_port;
        pthread_mutex_unlock(&g_vm.lock);
        out->ok = true;
        out->running = true;
        out->forward_port = port;
        return;
    }
    bool need_join = g_vm.thread_joinable;
    pthread_t old_thread = g_vm.vm_thread;
    g_vm.thread_joinable = false;
    pthread_mutex_unlock(&g_vm.lock);
    if (need_join) {
        pthread_join(old_thread, NULL);
    }

    int memory_mb = cfg->memory_mb > 0 ? cfg->memory_mb : MUSEPI_VM_DEFAULT_MEMORY_MB;
    if (memory_mb < MIN_MEMORY_MB) {
        memory_mb = MIN_MEMORY_MB;
    }
    if (memory_mb > MAX_MEMORY_MB) {
        memory_mb = MAX_MEMORY_MB;
    }
    int forward_port = cfg->forward_port >= 0 ? cfg->forward_port : MUSEPI_VM_DEFAULT_PORT;

    int bios_len = 0, kernel_len = 0;
    uint8_t *bios_buf = load_binary_file(cfg->bios_path, &bios_len, out->error, sizeof(out->error));
    if (!bios_buf) {
        return;
    }
    uint8_t *kernel_buf = load_binary_file(cfg->kernel_path, &kernel_len, out->error, sizeof(out->error));
    if (!kernel_buf) {
        free(bios_buf);
        return;
    }

    BlockDeviceFile *bf = NULL;
    BlockDevice *bs = open_block_file(cfg->rootfs_path, &bf, out->error, sizeof(out->error));
    if (!bs) {
        free(bios_buf);
        free(kernel_buf);
        return;
    }

    Slirp *slirp = NULL;
    int actual_port = 0;
    EthernetDevice *net = create_slirp_net(forward_port, &slirp, &actual_port);
    if (!net) {
        close_block_file(bs, bf);
        free(bios_buf);
        free(kernel_buf);
        set_err(out->error, sizeof(out->error), "Failed to initialize SLiRP networking");
        return;
    }

    pthread_mutex_lock(&g_vm.lock);
    g_vm.log_head = 0;
    g_vm.log_count = 0;
    g_vm.cur_line_len = 0;
    g_vm.cur_line[0] = '\0';
    g_vm.ansi_state = 0;
    g_vm.input_head = 0;
    g_vm.input_tail = 0;
    g_vm.input_len = 0;
    g_vm.booted = false;
    g_vm.exec_active = false;
    g_vm.exec_saw_end = false;
    pthread_mutex_unlock(&g_vm.lock);

    g_vm.console_dev.opaque = NULL;
    g_vm.console_dev.write_data = console_write_data;
    g_vm.console_dev.read_data = console_read_data;

    VirtMachineParams p;
    memset(&p, 0, sizeof(p));
    p.vmc = &riscv_machine_class;
    p.machine_name = "riscv64";
    p.ram_size = (uint64_t)memory_mb * 1024ULL * 1024ULL;
    p.rtc_real_time = FALSE;
    p.console = &g_vm.console_dev;
    p.cmdline = "console=hvc0 root=/dev/vda rw";
    p.files[VM_FILE_BIOS].buf = bios_buf;
    p.files[VM_FILE_BIOS].len = bios_len;
    p.files[VM_FILE_KERNEL].buf = kernel_buf;
    p.files[VM_FILE_KERNEL].len = kernel_len;
    p.drive_count = 1;
    p.tab_drive[0].block_dev = bs;
    p.eth_count = 1;
    p.tab_eth[0].net = net;

    VirtMachine *vm = riscv_machine_class.virt_machine_init(&p);
    if (!vm) {
        slirp_cleanup(slirp);
        free(net);
        close_block_file(bs, bf);
        free(bios_buf);
        free(kernel_buf);
        set_err(out->error, sizeof(out->error), "TinyEMU riscv64 machine initialization failed");
        return;
    }

    g_vm.vm = vm;
    g_vm.slirp = slirp;
    g_vm.net = net;
    g_vm.block_dev = bs;
    g_vm.block_file = bf;
    g_vm.bios_buf = bios_buf;
    g_vm.kernel_buf = kernel_buf;
    atomic_store_explicit(&g_vm.stop_requested, false, memory_order_release);

    pthread_mutex_lock(&g_vm.lock);
    g_vm.running = true;
    g_vm.forward_port = actual_port;
    int rc = pthread_create(&g_vm.vm_thread, NULL, vm_thread_main, NULL);
    if (rc != 0) {
        g_vm.running = false;
        g_vm.forward_port = 0;
        pthread_mutex_unlock(&g_vm.lock);
        cleanup_vm_resources();
        set_err(out->error, sizeof(out->error), "pthread_create failed: %s", strerror(rc));
        return;
    }
    g_vm.thread_joinable = true;
    pthread_mutex_unlock(&g_vm.lock);

    log_line_internal("[vm] TinyEMU RISC-V 64 booting...");
    out->ok = true;
    out->running = true;
    out->forward_port = actual_port;
}

bool musepi_vm_stop(void) {
    pthread_mutex_lock(&g_vm.lock);
    atomic_store_explicit(&g_vm.stop_requested, true, memory_order_release);
    pthread_cond_broadcast(&g_vm.exec_cond);
    bool join = g_vm.thread_joinable;
    pthread_t th = g_vm.vm_thread;
    g_vm.thread_joinable = false;
    pthread_mutex_unlock(&g_vm.lock);

    if (join) {
        pthread_join(th, NULL);
    }
    return true;
}

bool musepi_vm_write_console(const char *text, size_t len) {
    if (!text) {
        return false;
    }
    return enqueue_console_input(text, len);
}

int musepi_vm_read_logs(int limit, char ***out_lines) {
    *out_lines = NULL;
    if (limit <= 0) {
        limit = MUSEPI_VM_LOG_RING_LINES;
    }
    if (limit > MUSEPI_VM_LOG_RING_LINES) {
        limit = MUSEPI_VM_LOG_RING_LINES;
    }

    pthread_mutex_lock(&g_vm.lock);
    int available = g_vm.log_count;
    int take = available < limit ? available : limit;
    if (take <= 0) {
        pthread_mutex_unlock(&g_vm.lock);
        return 0;
    }
    char **arr = calloc((size_t)take, sizeof(char *));
    if (!arr) {
        pthread_mutex_unlock(&g_vm.lock);
        return 0;
    }
    int start_offset = available - take;
    for (int i = 0; i < take; i++) {
        int idx = (g_vm.log_head + start_offset + i) % MUSEPI_VM_LOG_RING_LINES;
        arr[i] = strdup(g_vm.log_ring[idx]);
    }
    pthread_mutex_unlock(&g_vm.lock);
    *out_lines = arr;
    return take;
}

void musepi_vm_free_logs(char **lines, int count) {
    if (!lines) {
        return;
    }
    for (int i = 0; i < count; i++) {
        free(lines[i]);
    }
    free(lines);
}

void musepi_vm_exec_command(const char *command,
                            int timeout_ms,
                            MusepiVmExecResult *out) {
    memset(out, 0, sizeof(*out));
    if (!command) {
        set_err(out->error, sizeof(out->error), "command is required");
        return;
    }
    if (timeout_ms <= 0) {
        timeout_ms = 15000;
    }
    if (timeout_ms > 120000) {
        timeout_ms = 120000;
    }

    pthread_mutex_lock(&g_vm.exec_lock);

    pthread_mutex_lock(&g_vm.lock);
    if (!g_vm.running) {
        pthread_mutex_unlock(&g_vm.lock);
        pthread_mutex_unlock(&g_vm.exec_lock);
        set_err(out->error, sizeof(out->error), "VM is not running");
        return;
    }

    uint64_t seq = ++g_vm.exec_seq;
    char begin_marker[64];
    char end_marker[64];
    snprintf(begin_marker, sizeof(begin_marker), "__MUSEPI_B_%llu__", (unsigned long long)seq);
    snprintf(end_marker, sizeof(end_marker), "__MUSEPI_E_%llu__", (unsigned long long)seq);

    char *cap_buf = calloc(1, MUSEPI_VM_EXEC_OUTPUT_MAX);
    if (!cap_buf) {
        pthread_mutex_unlock(&g_vm.lock);
        pthread_mutex_unlock(&g_vm.exec_lock);
        set_err(out->error, sizeof(out->error), "Out of memory allocating exec buffer");
        return;
    }
    g_vm.exec_buf = cap_buf;
    g_vm.exec_len = 0;
    g_vm.exec_cap = MUSEPI_VM_EXEC_OUTPUT_MAX;
    snprintf(g_vm.exec_end_marker, sizeof(g_vm.exec_end_marker), "%s", end_marker);
    g_vm.exec_saw_end = false;
    g_vm.exec_active = true;
    pthread_mutex_unlock(&g_vm.lock);

    /* Split marker literals with empty single quotes so terminal echo never matches. */
    size_t cmd_len = strlen(command);
    size_t wrapped_cap = cmd_len + 256;
    char *wrapped = malloc(wrapped_cap);
    if (!wrapped) {
        pthread_mutex_lock(&g_vm.lock);
        g_vm.exec_active = false;
        g_vm.exec_buf = NULL;
        pthread_mutex_unlock(&g_vm.lock);
        free(cap_buf);
        pthread_mutex_unlock(&g_vm.exec_lock);
        set_err(out->error, sizeof(out->error), "Out of memory building wrapped command");
        return;
    }
    int wn = snprintf(wrapped, wrapped_cap,
                      "printf '\\n__MUSEPI_''B_%llu__\\n'; %s; printf '\\n__MUSEPI_''E_%llu__\\n'\n",
                      (unsigned long long)seq, command, (unsigned long long)seq);
    if (wn <= 0 || !enqueue_console_input(wrapped, (size_t)wn)) {
        free(wrapped);
        pthread_mutex_lock(&g_vm.lock);
        g_vm.exec_active = false;
        g_vm.exec_buf = NULL;
        pthread_mutex_unlock(&g_vm.lock);
        free(cap_buf);
        pthread_mutex_unlock(&g_vm.exec_lock);
        set_err(out->error, sizeof(out->error), "Failed to enqueue command to VM console");
        return;
    }
    free(wrapped);

    struct timespec deadline;
    clock_gettime(CLOCK_REALTIME, &deadline);
    deadline.tv_sec += timeout_ms / 1000;
    deadline.tv_nsec += (long)(timeout_ms % 1000) * 1000000L;
    if (deadline.tv_nsec >= 1000000000L) {
        deadline.tv_sec += 1;
        deadline.tv_nsec -= 1000000000L;
    }

    bool timed_out = false;
    bool stopped = false;
    pthread_mutex_lock(&g_vm.lock);
    while (!g_vm.exec_saw_end && g_vm.running &&
           !atomic_load_explicit(&g_vm.stop_requested, memory_order_acquire)) {
        int wait_rc = pthread_cond_timedwait(&g_vm.exec_cond, &g_vm.lock, &deadline);
        if (wait_rc == ETIMEDOUT) {
            timed_out = true;
            break;
        }
    }
    stopped = !g_vm.running || atomic_load_explicit(&g_vm.stop_requested, memory_order_acquire);
    g_vm.exec_active = false;
    g_vm.exec_buf = NULL;
    g_vm.exec_end_marker[0] = '\0';
    pthread_mutex_unlock(&g_vm.lock);

    /* Slice output strictly between begin_marker and end_marker when available. */
    char *start = strstr(cap_buf, begin_marker);
    char *end = start ? strstr(start + strlen(begin_marker), end_marker) : strstr(cap_buf, end_marker);
    if (start) {
        start += strlen(begin_marker);
        if (*start == '\n') {
            start++;
        }
    } else {
        start = cap_buf;
    }
    if (end) {
        if (end > start && end[-1] == '\n') {
            end--;
        }
        *end = '\0';
    }
    /* Trim trailing newlines for clean display. */
    size_t out_len = strlen(start);
    while (out_len > 0 && (start[out_len - 1] == '\n' || start[out_len - 1] == '\r')) {
        start[--out_len] = '\0';
    }

    out->output = strdup(start);
    free(cap_buf);

    if (stopped && !end) {
        out->ok = false;
        out->timed_out = false;
        set_err(out->error, sizeof(out->error), "VM stopped while waiting for command");
    } else if (timed_out && !end) {
        out->ok = false;
        out->timed_out = true;
        set_err(out->error, sizeof(out->error), "Command timed out after %d ms", timeout_ms);
    } else {
        out->ok = true;
        out->timed_out = false;
    }

    pthread_mutex_unlock(&g_vm.exec_lock);
}
