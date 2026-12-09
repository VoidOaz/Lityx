#include "lityx_rt.hpp"

#include <algorithm>
#include <cctype>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <mutex>
#include <sstream>
#include <string>
#include <thread>
#include <unordered_map>
#include <vector>

#include <cerrno>
#if defined(_WIN32)
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <winsock2.h>
#include <ws2tcpip.h>
#include <io.h>
#include <malloc.h>
#include <windows.h>
#elif defined(__linux__) || defined(__APPLE__) || defined(__unix__)
#include <arpa/inet.h>
#include <fcntl.h>
#include <netdb.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <poll.h>
#include <sys/socket.h>
#include <unistd.h>
#if defined(__linux__)
#include <sys/statvfs.h>
#include <sys/sysinfo.h>
#include <sys/utsname.h>
#endif
#endif

namespace {

std::string slice_to_string(LityxStrSlice s) {
    if (!s.ptr || s.len == 0) return {};
    return std::string(reinterpret_cast<const char*>(s.ptr), s.len);
}

LityxStrSlice make_rt_str(const std::string& s) {
    if (s.empty()) {
        return {nullptr, 0};
    }
    auto* buf = static_cast<uint8_t*>(std::malloc(s.size() + 1));
    if (!buf) {
        return {nullptr, 0};
    }
    std::memcpy(buf, s.data(), s.size());
    buf[s.size()] = '\0';
    return {buf, s.size()};
}

std::string read_first_line(const std::string& path) {
    std::ifstream ifs(path);
    std::string line;
    if (ifs && std::getline(ifs, line)) {
        while (!line.empty() && (line.back() == '\r' || line.back() == '\n' || line.back() == ' ')) {
            line.pop_back();
        }
        return line;
    }
    return {};
}

double parse_double_safe(const std::string& s, double fallback) {
    if (s.empty()) return fallback;
    char* end = nullptr;
    double v = std::strtod(s.c_str(), &end);
    if (end == s.c_str()) return fallback;
    return v;
}

uint64_t parse_u64_safe(const std::string& s, uint64_t fallback) {
    if (s.empty()) return fallback;
    char* end = nullptr;
    unsigned long long v = std::strtoull(s.c_str(), &end, 10);
    if (end == s.c_str()) return fallback;
    return static_cast<uint64_t>(v);
}

size_t normalize_alignment(size_t align) {
    size_t min_align = sizeof(void*);
    if (align < min_align) align = min_align;
    size_t pow2 = min_align;
    while (pow2 < align && pow2 < (size_t(1) << 20)) {
        pow2 <<= 1;
    }
    return pow2;
}

// CRC32 + Uncompressed DEFLATE PNG encoder
uint32_t crc32_update(uint32_t crc, const uint8_t* buf, size_t len) {
    uint32_t c = crc ^ 0xFFFFFFFFU;
    for (size_t i = 0; i < len; ++i) {
        c ^= buf[i];
        for (int k = 0; k < 8; ++k) {
            c = (c & 1U) ? (0xEDB88320U ^ (c >> 1)) : (c >> 1);
        }
    }
    return c ^ 0xFFFFFFFFU;
}

void write_be32(std::vector<uint8_t>& out, uint32_t v) {
    out.push_back(static_cast<uint8_t>((v >> 24) & 0xFF));
    out.push_back(static_cast<uint8_t>((v >> 16) & 0xFF));
    out.push_back(static_cast<uint8_t>((v >> 8) & 0xFF));
    out.push_back(static_cast<uint8_t>(v & 0xFF));
}

void write_png_chunk(std::vector<uint8_t>& out, const char type[4], const std::vector<uint8_t>& data) {
    write_be32(out, static_cast<uint32_t>(data.size()));
    size_t type_pos = out.size();
    out.insert(out.end(), type, type + 4);
    out.insert(out.end(), data.begin(), data.end());
    uint32_t crc = crc32_update(0, out.data() + type_pos, 4 + data.size());
    write_be32(out, crc);
}

struct CanvasData {
    uint32_t width;
    uint32_t height;
    std::vector<uint8_t> rgba;
};

void set_pixel_unlocked(CanvasData& c, int32_t x, int32_t y, uint8_t r, uint8_t g, uint8_t b, uint8_t a) {
    if (x < 0 || y < 0 || static_cast<uint32_t>(x) >= c.width || static_cast<uint32_t>(y) >= c.height) return;
    size_t idx = (static_cast<size_t>(y) * c.width + static_cast<size_t>(x)) * 4;
    c.rgba[idx] = r;
    c.rgba[idx + 1] = g;
    c.rgba[idx + 2] = b;
    c.rgba[idx + 3] = a;
}

std::mutex g_gfx_mutex;
uint64_t g_next_canvas_id = 1;
std::unordered_map<uint64_t, CanvasData> g_canvases;

std::mutex g_args_mutex;
std::vector<std::string> g_cli_args;

std::mutex g_rand_mutex;
uint64_t g_rand_state = 0x853c49e6748fea9bULL;

uint64_t splitmix64_next() {
    g_rand_state += 0x9e3779b97f4a7c15ULL;
    uint64_t z = g_rand_state;
    z = (z ^ (z >> 30)) * 0xbf58476d1ce4e5b9ULL;
    z = (z ^ (z >> 27)) * 0x94d049bb133111ebULL;
    return z ^ (z >> 31);
}

const uint8_t* glyph_5x7_ascii(unsigned char ch) {
    static const uint8_t SPACE[5] = {0,0,0,0,0};
    static const uint8_t QUEST[5] = {0x02,0x01,0x51,0x09,0x06};
    static const uint8_t TABLE[95][5] = {
        {0x00,0x00,0x00,0x00,0x00},{0x00,0x00,0x5F,0x00,0x00},{0x00,0x07,0x00,0x07,0x00},{0x14,0x7F,0x14,0x7F,0x14},
        {0x24,0x2A,0x7F,0x2A,0x12},{0x23,0x13,0x08,0x64,0x62},{0x36,0x49,0x55,0x22,0x50},{0x00,0x05,0x03,0x00,0x00},
        {0x00,0x1C,0x22,0x41,0x00},{0x00,0x41,0x22,0x1C,0x00},{0x14,0x08,0x3E,0x08,0x14},{0x08,0x08,0x3E,0x08,0x08},
        {0x00,0x50,0x30,0x00,0x00},{0x08,0x08,0x08,0x08,0x08},{0x00,0x60,0x60,0x00,0x00},{0x20,0x10,0x08,0x04,0x02},
        {0x3E,0x51,0x49,0x45,0x3E},{0x00,0x42,0x7F,0x40,0x00},{0x42,0x61,0x51,0x49,0x46},{0x21,0x41,0x45,0x4B,0x31},
        {0x18,0x14,0x12,0x7F,0x10},{0x27,0x45,0x45,0x45,0x39},{0x3C,0x4A,0x49,0x49,0x30},{0x01,0x71,0x09,0x05,0x03},
        {0x36,0x49,0x49,0x49,0x36},{0x06,0x49,0x49,0x29,0x1E},{0x00,0x36,0x36,0x00,0x00},{0x00,0x56,0x36,0x00,0x00},
        {0x08,0x14,0x22,0x41,0x00},{0x14,0x14,0x14,0x14,0x14},{0x00,0x41,0x22,0x14,0x08},{0x02,0x01,0x51,0x09,0x06},
        {0x32,0x49,0x79,0x41,0x3E},{0x7E,0x11,0x11,0x11,0x7E},{0x7F,0x49,0x49,0x49,0x36},{0x3E,0x41,0x41,0x41,0x22},
        {0x7F,0x41,0x41,0x22,0x1C},{0x7F,0x49,0x49,0x49,0x41},{0x7F,0x09,0x09,0x09,0x01},{0x3E,0x41,0x49,0x49,0x7A},
        {0x7F,0x08,0x08,0x08,0x7F},{0x00,0x41,0x7F,0x41,0x00},{0x20,0x40,0x41,0x3F,0x01},{0x7F,0x08,0x14,0x22,0x41},
        {0x7F,0x40,0x40,0x40,0x40},{0x7F,0x02,0x0C,0x02,0x7F},{0x7F,0x04,0x08,0x10,0x7F},{0x3E,0x41,0x41,0x41,0x3E},
        {0x7F,0x09,0x09,0x09,0x06},{0x3E,0x41,0x51,0x21,0x5E},{0x7F,0x09,0x19,0x29,0x46},{0x46,0x49,0x49,0x49,0x31},
        {0x01,0x01,0x7F,0x01,0x01},{0x3F,0x40,0x40,0x40,0x3F},{0x1F,0x20,0x40,0x20,0x1F},{0x3F,0x40,0x38,0x40,0x3F},
        {0x63,0x14,0x08,0x14,0x63},{0x07,0x08,0x70,0x08,0x07},{0x61,0x51,0x49,0x45,0x43},{0x00,0x7F,0x41,0x41,0x00},
        {0x02,0x04,0x08,0x10,0x20},{0x00,0x41,0x41,0x7F,0x00},{0x04,0x02,0x01,0x02,0x04},{0x40,0x40,0x40,0x40,0x40},
        {0x00,0x01,0x02,0x04,0x00},{0x20,0x54,0x54,0x54,0x78},{0x7F,0x48,0x44,0x44,0x38},{0x38,0x44,0x44,0x44,0x20},
        {0x38,0x44,0x44,0x48,0x7F},{0x38,0x54,0x54,0x54,0x18},{0x08,0x7E,0x09,0x01,0x02},{0x0C,0x52,0x52,0x52,0x3E},
        {0x7F,0x08,0x04,0x04,0x78},{0x00,0x44,0x7D,0x40,0x00},{0x20,0x40,0x44,0x3D,0x00},{0x7F,0x10,0x28,0x44,0x00},
        {0x00,0x41,0x7F,0x40,0x00},{0x7C,0x04,0x18,0x04,0x78},{0x7C,0x08,0x04,0x04,0x78},{0x38,0x44,0x44,0x44,0x38},
        {0x7C,0x14,0x14,0x14,0x08},{0x08,0x14,0x14,0x18,0x7C},{0x7C,0x08,0x04,0x04,0x08},{0x48,0x54,0x54,0x54,0x20},
        {0x04,0x3F,0x44,0x40,0x20},{0x3C,0x40,0x40,0x20,0x7C},{0x1C,0x20,0x40,0x20,0x1C},{0x3C,0x40,0x30,0x40,0x3C},
        {0x44,0x28,0x10,0x28,0x44},{0x0C,0x50,0x50,0x50,0x3C},{0x44,0x64,0x54,0x4C,0x44},{0x00,0x08,0x36,0x41,0x00},
        {0x00,0x00,0x7F,0x00,0x00},{0x00,0x41,0x36,0x08,0x00},{0x10,0x08,0x08,0x10,0x08},
    };
    if (ch >= 32 && ch <= 126) return TABLE[ch - 32];
    if (ch == ' ') return SPACE;
    return QUEST;
}

#if defined(_WIN32)
using LityxSock = SOCKET;
constexpr LityxSock LITYX_INVALID_SOCK = INVALID_SOCKET;
void net_init_once() {
    static bool done = false;
    if (!done) { WSADATA wsa; WSAStartup(MAKEWORD(2, 2), &wsa); done = true; }
}
void close_raw_sock(LityxSock s) { if (s != INVALID_SOCKET) closesocket(s); }
#else
using LityxSock = int;
constexpr LityxSock LITYX_INVALID_SOCK = -1;
void net_init_once() {}
void close_raw_sock(LityxSock s) { if (s >= 0) ::close(s); }
#endif

struct NetHandle {
    LityxSock fd = LITYX_INVALID_SOCK;
    bool is_udp = false;
    uint16_t port = 0;
};

std::mutex g_net_mutex;
uint64_t g_next_net_id = 1;
std::unordered_map<uint64_t, NetHandle> g_sockets;

LityxSock lookup_sock(uint64_t id) {
    std::lock_guard<std::mutex> lock(g_net_mutex);
    auto it = g_sockets.find(id);
    return it == g_sockets.end() ? LITYX_INVALID_SOCK : it->second.fd;
}

bool wait_readable(LityxSock fd, int32_t timeout_ms) {
    if (timeout_ms < 0) return true;
#if defined(_WIN32)
    fd_set fds;
    FD_ZERO(&fds);
    FD_SET(fd, &fds);
    timeval tv{ timeout_ms / 1000, (timeout_ms % 1000) * 1000 };
    return select(0, &fds, nullptr, nullptr, &tv) > 0;
#else
    pollfd pfd{ fd, POLLIN, 0 };
    return ::poll(&pfd, 1, timeout_ms) > 0 && (pfd.revents & POLLIN);
#endif
}

bool send_all(LityxSock fd, const uint8_t* data, size_t len) {
    size_t sent = 0;
    while (sent < len) {
#if defined(_WIN32)
        int n = ::send(fd, reinterpret_cast<const char*>(data + sent), static_cast<int>(len - sent), 0);
#else
        ssize_t n = ::send(fd, data + sent, len - sent, 0);
#endif
        if (n <= 0) return false;
        sent += static_cast<size_t>(n);
    }
    return true;
}

bool recv_exact(LityxSock fd, uint8_t* dst, size_t len, int32_t timeout_ms) {
    size_t got = 0;
    while (got < len) {
        if (timeout_ms > 0 && !wait_readable(fd, timeout_ms)) return false;
#if defined(_WIN32)
        int n = ::recv(fd, reinterpret_cast<char*>(dst + got), static_cast<int>(len - got), 0);
#else
        ssize_t n = ::recv(fd, dst + got, len - got, 0);
#endif
        if (n <= 0) return false;
        got += static_cast<size_t>(n);
    }
    return true;
}

} // namespace

extern "C" {

// std.io
void lityx_rt_print_slice(LityxStrSlice s) {
    if (s.ptr && s.len > 0) std::fwrite(s.ptr, 1, s.len, stdout);
}

void lityx_rt_println_slice(LityxStrSlice s) {
    if (s.ptr && s.len > 0) std::fwrite(s.ptr, 1, s.len, stdout);
    std::fputc('\n', stdout);
}

void lityx_rt_print_str(const uint8_t* ptr, size_t len) {
    if (ptr && len > 0) std::fwrite(ptr, 1, len, stdout);
}

void lityx_rt_println_str(const uint8_t* ptr, size_t len) {
    if (ptr && len > 0) std::fwrite(ptr, 1, len, stdout);
    std::fputc('\n', stdout);
}

void lityx_rt_eprint_str(const uint8_t* ptr, size_t len) {
    if (ptr && len > 0) std::fwrite(ptr, 1, len, stderr);
}

void lityx_rt_print_i64(int64_t val) { std::printf("%lld\n", static_cast<long long>(val)); }
void lityx_rt_print_f64(double val) { std::printf("%g\n", val); }
void lityx_rt_print_bool(bool val) { std::fputs(val ? "true\n" : "false\n", stdout); }

#if defined(_WIN32)
struct Utf8ConsoleAutoInit {
    Utf8ConsoleAutoInit() {
        SetConsoleOutputCP(CP_UTF8);
        SetConsoleCP(CP_UTF8);
    }
};
static Utf8ConsoleAutoInit g_utf8_console_init;
#endif

LityxStrSlice lityx_rt_read_line() {
#if defined(_WIN32)
    if (_isatty(_fileno(stdin))) {
        HANDLE hIn = GetStdHandle(STD_INPUT_HANDLE);
        if (hIn != INVALID_HANDLE_VALUE && hIn != nullptr) {
            std::wstring wbuf(4096, L'\0');
            DWORD nread = 0;
            if (ReadConsoleW(hIn, wbuf.data(), static_cast<DWORD>(wbuf.size()), &nread, nullptr)) {
                while (nread > 0 && (wbuf[nread - 1] == L'\n' || wbuf[nread - 1] == L'\r')) {
                    --nread;
                }
                if (nread == 0) return make_rt_str("");
                int need = WideCharToMultiByte(CP_UTF8, 0, wbuf.data(), static_cast<int>(nread), nullptr, 0, nullptr, nullptr);
                if (need > 0) {
                    std::string u8(static_cast<size_t>(need), '\0');
                    WideCharToMultiByte(CP_UTF8, 0, wbuf.data(), static_cast<int>(nread), u8.data(), need, nullptr, nullptr);
                    return make_rt_str(u8);
                }
            }
        }
    }
#endif
    std::string line;
    if (!std::getline(std::cin, line)) {
        return make_rt_str("");
    }
    if (!line.empty() && line.back() == '\r') {
        line.pop_back();
    }
    return make_rt_str(line);
}

void lityx_rt_flush_stdout() { std::fflush(stdout); }

// std.math
double lityx_rt_sqrt(double x) { return std::sqrt(x); }
double lityx_rt_pow(double base, double exp) { return std::pow(base, exp); }
double lityx_rt_sin(double x) { return std::sin(x); }
double lityx_rt_cos(double x) { return std::cos(x); }
double lityx_rt_tan(double x) { return std::tan(x); }
double lityx_rt_asin(double x) { return std::asin(x); }
double lityx_rt_acos(double x) { return std::acos(x); }
double lityx_rt_atan2(double y, double x) { return std::atan2(y, x); }
double lityx_rt_floor(double x) { return std::floor(x); }
double lityx_rt_ceil(double x) { return std::ceil(x); }
double lityx_rt_round(double x) { return std::round(x); }
double lityx_rt_log(double x) { return std::log(x); }
double lityx_rt_log2(double x) { return std::log2(x); }
double lityx_rt_log10(double x) { return std::log10(x); }
double lityx_rt_exp(double x) { return std::exp(x); }

// std.mem
uint8_t* lityx_rt_alloc(size_t size, size_t align) {
    if (size == 0) return nullptr;
    size_t norm_align = normalize_alignment(align);
#if defined(_WIN32)
    return static_cast<uint8_t*>(_aligned_malloc(size, norm_align));
#else
    void* ptr = nullptr;
    if (posix_memalign(&ptr, norm_align, size) != 0) {
        return nullptr;
    }
    return static_cast<uint8_t*>(ptr);
#endif
}

uint8_t* lityx_rt_realloc(uint8_t* ptr, size_t new_size) {
    if (new_size == 0) {
        lityx_rt_free(ptr);
        return nullptr;
    }
#if defined(_WIN32)
    return static_cast<uint8_t*>(_aligned_realloc(ptr, new_size, 16));
#else
    return static_cast<uint8_t*>(std::realloc(ptr, new_size));
#endif
}

void lityx_rt_free(uint8_t* ptr) {
    if (!ptr) return;
#if defined(_WIN32)
    _aligned_free(ptr);
#else
    std::free(ptr);
#endif
}

void lityx_rt_memcpy(uint8_t* dst, const uint8_t* src, size_t len) {
    if (dst && src && len > 0) std::memcpy(dst, src, len);
}

void lityx_rt_memzero(uint8_t* dst, size_t len) {
    if (dst && len > 0) std::memset(dst, 0, len);
}

// std.time
uint64_t lityx_rt_now_ns() {
    auto now = std::chrono::steady_clock::now().time_since_epoch();
    return static_cast<uint64_t>(std::chrono::duration_cast<std::chrono::nanoseconds>(now).count());
}

uint64_t lityx_rt_now_ms() {
    auto now = std::chrono::steady_clock::now().time_since_epoch();
    return static_cast<uint64_t>(std::chrono::duration_cast<std::chrono::milliseconds>(now).count());
}

void lityx_rt_sleep_ms(uint64_t ms) {
    std::this_thread::sleep_for(std::chrono::milliseconds(ms));
}

// std.os & std.fs
void lityx_rt_init_args(int32_t argc, const char** argv) {
    std::lock_guard<std::mutex> lock(g_args_mutex);
    g_cli_args.clear();
    if (argc > 0 && argv) {
        for (int32_t i = 0; i < argc; ++i) {
            g_cli_args.emplace_back(argv[i] ? argv[i] : "");
        }
    }
}

void lityx_rt_exit(int32_t code) { std::exit(code); }

int32_t lityx_rt_argc() {
    std::lock_guard<std::mutex> lock(g_args_mutex);
    return static_cast<int32_t>(g_cli_args.size());
}

LityxStrSlice lityx_rt_arg(int32_t index) {
    std::lock_guard<std::mutex> lock(g_args_mutex);
    if (index < 0 || static_cast<size_t>(index) >= g_cli_args.size()) {
        return make_rt_str("");
    }
    return make_rt_str(g_cli_args[static_cast<size_t>(index)]);
}

LityxStrSlice lityx_rt_os_name() {
#if defined(_WIN32)
    return make_rt_str("Windows");
#elif defined(__APPLE__)
    return make_rt_str("macOS");
#elif defined(__linux__)
    return make_rt_str("Linux");
#else
    return make_rt_str("Unknown");
#endif
}

LityxStrSlice lityx_rt_os_arch() {
#if defined(__x86_64__) || defined(_M_X64)
    return make_rt_str("x86_64");
#elif defined(__aarch64__) || defined(_M_ARM64)
    return make_rt_str("aarch64");
#else
    return make_rt_str("unknown");
#endif
}

LityxStrSlice lityx_rt_os_hostname() {
#if defined(__linux__)
    char buf[256] = {};
    if (gethostname(buf, sizeof(buf) - 1) == 0) {
        return make_rt_str(std::string(buf));
    }
#endif
    return make_rt_str("localhost");
}

int32_t lityx_rt_os_exec(const uint8_t* cmd_ptr, size_t cmd_len) {
    if (!cmd_ptr || cmd_len == 0) return -1;
    std::string cmd(reinterpret_cast<const char*>(cmd_ptr), cmd_len);
    return std::system(cmd.c_str());
}

LityxStrSlice lityx_rt_os_exec_output(const uint8_t* cmd_ptr, size_t cmd_len) {
    if (!cmd_ptr || cmd_len == 0) return make_rt_str("");
    std::string cmd(reinterpret_cast<const char*>(cmd_ptr), cmd_len);
#if defined(_WIN32)
    FILE* pipe = _popen(cmd.c_str(), "r");
#else
    FILE* pipe = popen(cmd.c_str(), "r");
#endif
    if (!pipe) return make_rt_str("");
    std::string out;
    char buf[512];
    while (std::fgets(buf, sizeof(buf), pipe)) {
        out += buf;
    }
#if defined(_WIN32)
    _pclose(pipe);
#else
    pclose(pipe);
#endif
    return make_rt_str(out);
}

LityxStrSlice lityx_rt_os_env_get(const uint8_t* key_ptr, size_t key_len) {
    if (!key_ptr || key_len == 0) return make_rt_str("");
    std::string key(reinterpret_cast<const char*>(key_ptr), key_len);
    const char* val = std::getenv(key.c_str());
    return make_rt_str(val ? std::string(val) : "");
}

bool lityx_rt_fs_exists(const uint8_t* path_ptr, size_t path_len) {
    if (!path_ptr || path_len == 0) return false;
    std::string p(reinterpret_cast<const char*>(path_ptr), path_len);
    std::error_code ec;
    return std::filesystem::exists(p, ec);
}

bool lityx_rt_fs_write_text(const uint8_t* path_ptr, size_t path_len, const uint8_t* data_ptr, size_t data_len) {
    if (!path_ptr || path_len == 0) return false;
    std::string p(reinterpret_cast<const char*>(path_ptr), path_len);
    std::ofstream ofs(p, std::ios::binary);
    if (!ofs) return false;
    if (data_ptr && data_len > 0) {
        ofs.write(reinterpret_cast<const char*>(data_ptr), static_cast<std::streamsize>(data_len));
    }
    return ofs.good();
}

bool lityx_rt_fs_write_bytes(const uint8_t* path_ptr, size_t path_len, const uint8_t* data_ptr, size_t data_len) {
    return lityx_rt_fs_write_text(path_ptr, path_len, data_ptr, data_len);
}

LityxStrSlice lityx_rt_fs_read_text(const uint8_t* path_ptr, size_t path_len) {
    if (!path_ptr || path_len == 0) return make_rt_str("");
    std::string p(reinterpret_cast<const char*>(path_ptr), path_len);
    std::ifstream ifs(p, std::ios::binary);
    if (!ifs) return make_rt_str("");
    std::ostringstream ss;
    ss << ifs.rdbuf();
    return make_rt_str(ss.str());
}

bool lityx_rt_fs_mkdir(const uint8_t* path_ptr, size_t path_len) {
    if (!path_ptr || path_len == 0) return false;
    std::string p(reinterpret_cast<const char*>(path_ptr), path_len);
    std::error_code ec;
    return std::filesystem::create_directories(p, ec) || std::filesystem::is_directory(p, ec);
}

bool lityx_rt_fs_remove(const uint8_t* path_ptr, size_t path_len) {
    if (!path_ptr || path_len == 0) return false;
    std::string p(reinterpret_cast<const char*>(path_ptr), path_len);
    std::error_code ec;
    return std::filesystem::remove(p, ec);
}

uint64_t lityx_rt_fs_file_size(const uint8_t* path_ptr, size_t path_len) {
    if (!path_ptr || path_len == 0) return 0;
    std::string p(reinterpret_cast<const char*>(path_ptr), path_len);
    std::error_code ec;
    auto sz = std::filesystem::file_size(p, ec);
    return ec ? 0 : static_cast<uint64_t>(sz);
}

// std.sys (Bare-metal CPU & Volatile MMIO)
uint64_t lityx_rt_rdtsc() {
#if defined(__x86_64__) || defined(_M_X64)
    uint32_t lo = 0, hi = 0;
    __asm__ __volatile__("rdtsc" : "=a"(lo), "=d"(hi));
    return (static_cast<uint64_t>(hi) << 32) | lo;
#else
    return lityx_rt_now_ns();
#endif
}

void lityx_rt_cpu_pause() {
#if defined(__x86_64__) || defined(_M_X64)
    __asm__ __volatile__("pause");
#else
    std::this_thread::yield();
#endif
}

uint8_t lityx_rt_volatile_read_u8(size_t addr) {
    return *reinterpret_cast<const volatile uint8_t*>(addr);
}
void lityx_rt_volatile_write_u8(size_t addr, uint8_t val) {
    *reinterpret_cast<volatile uint8_t*>(addr) = val;
}
uint32_t lityx_rt_volatile_read_u32(size_t addr) {
    return *reinterpret_cast<const volatile uint32_t*>(addr);
}
void lityx_rt_volatile_write_u32(size_t addr, uint32_t val) {
    *reinterpret_cast<volatile uint32_t*>(addr) = val;
}
uint64_t lityx_rt_volatile_read_u64(size_t addr) {
    return *reinterpret_cast<const volatile uint64_t*>(addr);
}
void lityx_rt_volatile_write_u64(size_t addr, uint64_t val) {
    *reinterpret_cast<volatile uint64_t*>(addr) = val;
}

// std.hw (CPU, RAM, SSD, GPU, Cooler Telemetry)
LityxStrSlice lityx_rt_hw_cpu_name() {
#if defined(__linux__)
    std::ifstream ifs("/proc/cpuinfo");
    std::string line;
    while (std::getline(ifs, line)) {
        if (line.rfind("model name", 0) == 0) {
            auto pos = line.find(':');
            if (pos != std::string::npos && pos + 2 <= line.size()) {
                return make_rt_str(line.substr(pos + 2));
            }
        }
    }
#endif
    return make_rt_str("Generic Host CPU");
}

uint32_t lityx_rt_hw_cpu_cores() {
    unsigned n = std::thread::hardware_concurrency();
    return n > 0 ? static_cast<uint32_t>(n) : 1;
}

uint32_t lityx_rt_hw_cpu_threads() {
    return lityx_rt_hw_cpu_cores();
}

LityxStrSlice lityx_rt_hw_cpu_arch() {
    return lityx_rt_os_arch();
}

uint64_t lityx_rt_hw_cpu_freq_mhz() {
#if defined(__linux__)
    std::ifstream ifs("/proc/cpuinfo");
    std::string line;
    while (std::getline(ifs, line)) {
        if (line.rfind("cpu MHz", 0) == 0) {
            auto pos = line.find(':');
            if (pos != std::string::npos) {
                double mhz = parse_double_safe(line.substr(pos + 1), 0.0);
                if (mhz > 0.0) return static_cast<uint64_t>(mhz);
            }
        }
    }
#endif
    return 0;
}

double lityx_rt_hw_cpu_temp_c() {
#if defined(__linux__)
    std::error_code ec;
    for (const auto& entry : std::filesystem::directory_iterator("/sys/class/thermal", ec)) {
        auto val = read_first_line(entry.path().string() + "/temp");
        if (!val.empty()) {
            double milli = parse_double_safe(val, 0.0);
            if (milli != 0.0) return milli / 1000.0;
        }
    }
#endif
    return 0.0;
}

uint64_t lityx_rt_hw_ram_total_mb() {
#if defined(__linux__)
    struct sysinfo info {};
    if (sysinfo(&info) == 0) {
        return (static_cast<uint64_t>(info.totalram) * info.mem_unit) / (1024ULL * 1024ULL);
    }
#endif
    return 0;
}

uint64_t lityx_rt_hw_ram_free_mb() {
#if defined(__linux__)
    struct sysinfo info {};
    if (sysinfo(&info) == 0) {
        return (static_cast<uint64_t>(info.freeram) * info.mem_unit) / (1024ULL * 1024ULL);
    }
#endif
    return 0;
}

uint64_t lityx_rt_hw_ram_used_mb() {
    uint64_t total = lityx_rt_hw_ram_total_mb();
    uint64_t free_mb = lityx_rt_hw_ram_free_mb();
    return total >= free_mb ? (total - free_mb) : 0;
}

LityxStrSlice lityx_rt_hw_ssd_model() {
#if defined(__linux__)
    std::error_code ec;
    for (const auto& entry : std::filesystem::directory_iterator("/sys/block", ec)) {
        auto model = read_first_line(entry.path().string() + "/device/model");
        if (!model.empty()) {
            return make_rt_str(model);
        }
    }
#endif
    return make_rt_str("Host Storage Drive");
}

double lityx_rt_hw_ssd_total_gb() {
    std::error_code ec;
    auto si = std::filesystem::space(".", ec);
    if (!ec) return static_cast<double>(si.capacity) / (1024.0 * 1024.0 * 1024.0);
    return 0.0;
}

double lityx_rt_hw_ssd_free_gb() {
    std::error_code ec;
    auto si = std::filesystem::space(".", ec);
    if (!ec) return static_cast<double>(si.available) / (1024.0 * 1024.0 * 1024.0);
    return 0.0;
}

LityxStrSlice lityx_rt_hw_gpu_name() {
#if defined(__linux__)
    std::error_code ec;
    for (const auto& entry : std::filesystem::directory_iterator("/sys/class/drm", ec)) {
        auto vendor = read_first_line(entry.path().string() + "/device/vendor");
        auto dev = read_first_line(entry.path().string() + "/device/device");
        if (!vendor.empty() && !dev.empty()) {
            return make_rt_str("PCI GPU (" + vendor + ":" + dev + ")");
        }
    }
#endif
    return make_rt_str("Host Display Adapter");
}

uint64_t lityx_rt_hw_gpu_vram_mb() {
#if defined(__linux__)
    std::error_code ec;
    for (const auto& entry : std::filesystem::directory_iterator("/sys/class/drm", ec)) {
        auto vram = read_first_line(entry.path().string() + "/device/mem_info_vram_total");
        if (!vram.empty()) {
            return parse_u64_safe(vram, 0) / (1024ULL * 1024ULL);
        }
    }
#endif
    return 0;
}

double lityx_rt_hw_gpu_temp_c() {
#if defined(__linux__)
    std::error_code ec;
    for (const auto& entry : std::filesystem::directory_iterator("/sys/class/hwmon", ec)) {
        auto name = read_first_line(entry.path().string() + "/name");
        if (name == "amdgpu" || name == "nvidia" || name == "nouveau") {
            auto temp = read_first_line(entry.path().string() + "/temp1_input");
            if (!temp.empty()) return parse_double_safe(temp, 0.0) / 1000.0;
        }
    }
#endif
    return 0.0;
}

uint32_t lityx_rt_hw_cooler_fan_rpm() {
#if defined(__linux__)
    std::error_code ec;
    for (const auto& entry : std::filesystem::directory_iterator("/sys/class/hwmon", ec)) {
        auto rpm = read_first_line(entry.path().string() + "/fan1_input");
        if (!rpm.empty()) {
            return static_cast<uint32_t>(parse_u64_safe(rpm, 0));
        }
    }
#endif
    return 0;
}

// std.gfx (Pixel Canvas & Native PNG Encoder)
uint64_t lityx_rt_gfx_create(uint32_t width, uint32_t height) {
    if (width == 0 || height == 0 || width > 16384 || height > 16384) {
        return 0;
    }
    std::lock_guard<std::mutex> lock(g_gfx_mutex);
    uint64_t id = g_next_canvas_id++;
    CanvasData data;
    data.width = width;
    data.height = height;
    data.rgba.assign(static_cast<size_t>(width) * height * 4, 0);
    g_canvases.emplace(id, std::move(data));
    return id;
}

void lityx_rt_gfx_clear(uint64_t id, uint8_t r, uint8_t g, uint8_t b, uint8_t a) {
    std::lock_guard<std::mutex> lock(g_gfx_mutex);
    auto it = g_canvases.find(id);
    if (it == g_canvases.end()) return;
    auto& buf = it->second.rgba;
    for (size_t i = 0; i < buf.size(); i += 4) {
        buf[i] = r;
        buf[i + 1] = g;
        buf[i + 2] = b;
        buf[i + 3] = a;
    }
}

void lityx_rt_gfx_set_pixel(uint64_t id, int32_t x, int32_t y, uint8_t r, uint8_t g, uint8_t b, uint8_t a) {
    std::lock_guard<std::mutex> lock(g_gfx_mutex);
    auto it = g_canvases.find(id);
    if (it == g_canvases.end()) return;
    set_pixel_unlocked(it->second, x, y, r, g, b, a);
}

uint32_t lityx_rt_gfx_get_pixel(uint64_t id, int32_t x, int32_t y) {
    std::lock_guard<std::mutex> lock(g_gfx_mutex);
    auto it = g_canvases.find(id);
    if (it == g_canvases.end()) return 0;
    const auto& c = it->second;
    if (x < 0 || y < 0 || static_cast<uint32_t>(x) >= c.width || static_cast<uint32_t>(y) >= c.height) return 0;
    size_t idx = (static_cast<size_t>(y) * c.width + static_cast<size_t>(x)) * 4;
    return (static_cast<uint32_t>(c.rgba[idx]) << 24)
        | (static_cast<uint32_t>(c.rgba[idx + 1]) << 16)
        | (static_cast<uint32_t>(c.rgba[idx + 2]) << 8)
        | static_cast<uint32_t>(c.rgba[idx + 3]);
}

void lityx_rt_gfx_fill_rect(uint64_t id, int32_t x, int32_t y, int32_t w, int32_t h, uint8_t r, uint8_t g, uint8_t b, uint8_t a) {
    if (w <= 0 || h <= 0) return;
    std::lock_guard<std::mutex> lock(g_gfx_mutex);
    auto it = g_canvases.find(id);
    if (it == g_canvases.end()) return;
    auto& c = it->second;
    int32_t x_start = std::max<int32_t>(0, x);
    int32_t y_start = std::max<int32_t>(0, y);
    int32_t x_end = std::min<int32_t>(static_cast<int32_t>(c.width), x + w);
    int32_t y_end = std::min<int32_t>(static_cast<int32_t>(c.height), y + h);
    for (int32_t py = y_start; py < y_end; ++py) {
        for (int32_t px = x_start; px < x_end; ++px) {
            set_pixel_unlocked(c, px, py, r, g, b, a);
        }
    }
}

void lityx_rt_gfx_draw_line(uint64_t id, int32_t x0, int32_t y0, int32_t x1, int32_t y1, uint8_t r, uint8_t g, uint8_t b, uint8_t a) {
    std::lock_guard<std::mutex> lock(g_gfx_mutex);
    auto it = g_canvases.find(id);
    if (it == g_canvases.end()) return;
    auto& c = it->second;
    int32_t dx = std::abs(x1 - x0), sx = x0 < x1 ? 1 : -1;
    int32_t dy = -std::abs(y1 - y0), sy = y0 < y1 ? 1 : -1;
    int32_t err = dx + dy;
    while (true) {
        set_pixel_unlocked(c, x0, y0, r, g, b, a);
        if (x0 == x1 && y0 == y1) break;
        int32_t e2 = 2 * err;
        if (e2 >= dy) { err += dy; x0 += sx; }
        if (e2 <= dx) { err += dx; y0 += sy; }
    }
}

void lityx_rt_gfx_draw_rect(uint64_t id, int32_t x, int32_t y, int32_t w, int32_t h, uint8_t r, uint8_t g, uint8_t b, uint8_t a) {
    if (w <= 0 || h <= 0) return;
    lityx_rt_gfx_draw_line(id, x, y, x + w - 1, y, r, g, b, a);
    lityx_rt_gfx_draw_line(id, x, y + h - 1, x + w - 1, y + h - 1, r, g, b, a);
    lityx_rt_gfx_draw_line(id, x, y, x, y + h - 1, r, g, b, a);
    lityx_rt_gfx_draw_line(id, x + w - 1, y, x + w - 1, y + h - 1, r, g, b, a);
}

void lityx_rt_gfx_draw_circle(uint64_t id, int32_t cx, int32_t cy, int32_t radius, uint8_t r, uint8_t g, uint8_t b, uint8_t a) {
    if (radius < 0) return;
    std::lock_guard<std::mutex> lock(g_gfx_mutex);
    auto it = g_canvases.find(id);
    if (it == g_canvases.end()) return;
    auto& c = it->second;
    int64_t r2 = static_cast<int64_t>(radius) * radius;
    for (int32_t dy = -radius; dy <= radius; ++dy) {
        for (int32_t dx = -radius; dx <= radius; ++dx) {
            if (static_cast<int64_t>(dx) * dx + static_cast<int64_t>(dy) * dy <= r2) {
                set_pixel_unlocked(c, cx + dx, cy + dy, r, g, b, a);
            }
        }
    }
}

void lityx_rt_gfx_draw_circle_outline(uint64_t id, int32_t cx, int32_t cy, int32_t radius, uint8_t r, uint8_t g, uint8_t b, uint8_t a) {
    if (radius <= 0) return;
    std::lock_guard<std::mutex> lock(g_gfx_mutex);
    auto it = g_canvases.find(id);
    if (it == g_canvases.end()) return;
    auto& c = it->second;
    int32_t x = radius, y = 0, err = 1 - radius;
    while (x >= y) {
        set_pixel_unlocked(c, cx + x, cy + y, r, g, b, a);
        set_pixel_unlocked(c, cx + y, cy + x, r, g, b, a);
        set_pixel_unlocked(c, cx - y, cy + x, r, g, b, a);
        set_pixel_unlocked(c, cx - x, cy + y, r, g, b, a);
        set_pixel_unlocked(c, cx - x, cy - y, r, g, b, a);
        set_pixel_unlocked(c, cx - y, cy - x, r, g, b, a);
        set_pixel_unlocked(c, cx + y, cy - x, r, g, b, a);
        set_pixel_unlocked(c, cx + x, cy - y, r, g, b, a);
        ++y;
        if (err < 0) err += 2 * y + 1;
        else { --x; err += 2 * (y - x) + 1; }
    }
}

void lityx_rt_gfx_fill_triangle(uint64_t id, int32_t x0, int32_t y0, int32_t x1, int32_t y1, int32_t x2, int32_t y2, uint8_t r, uint8_t g, uint8_t b, uint8_t a) {
    std::lock_guard<std::mutex> lock(g_gfx_mutex);
    auto it = g_canvases.find(id);
    if (it == g_canvases.end()) return;
    auto& c = it->second;
    auto edge = [](int32_t ax, int32_t ay, int32_t bx, int32_t by, int32_t px, int32_t py) -> int64_t {
        return static_cast<int64_t>(px - ax) * (by - ay) - static_cast<int64_t>(py - ay) * (bx - ax);
    };
    int64_t area = edge(x0, y0, x1, y1, x2, y2);
    if (area == 0) return;
    int64_t sign = area > 0 ? 1 : -1;
    int32_t min_x = std::max<int32_t>(0, std::min({x0, x1, x2}));
    int32_t max_x = std::min<int32_t>(static_cast<int32_t>(c.width) - 1, std::max({x0, x1, x2}));
    int32_t min_y = std::max<int32_t>(0, std::min({y0, y1, y2}));
    int32_t max_y = std::min<int32_t>(static_cast<int32_t>(c.height) - 1, std::max({y0, y1, y2}));
    for (int32_t py = min_y; py <= max_y; ++py) {
        for (int32_t px = min_x; px <= max_x; ++px) {
            if (edge(x1, y1, x2, y2, px, py) * sign >= 0 &&
                edge(x2, y2, x0, y0, px, py) * sign >= 0 &&
                edge(x0, y0, x1, y1, px, py) * sign >= 0) {
                set_pixel_unlocked(c, px, py, r, g, b, a);
            }
        }
    }
}

void lityx_rt_gfx_blit_region(uint64_t dst_id, uint64_t src_id, int32_t sx, int32_t sy, int32_t sw, int32_t sh, int32_t dx, int32_t dy) {
    if (sw <= 0 || sh <= 0 || dst_id == src_id) return;
    std::lock_guard<std::mutex> lock(g_gfx_mutex);
    auto dit = g_canvases.find(dst_id);
    auto sit = g_canvases.find(src_id);
    if (dit == g_canvases.end() || sit == g_canvases.end()) return;
    auto& dcv = dit->second;
    const auto& scv = sit->second;
    for (int32_t y = 0; y < sh; ++y) {
        int32_t sy_pos = sy + y, dy_pos = dy + y;
        if (sy_pos < 0 || sy_pos >= static_cast<int32_t>(scv.height) || dy_pos < 0 || dy_pos >= static_cast<int32_t>(dcv.height)) continue;
        for (int32_t x = 0; x < sw; ++x) {
            int32_t sx_pos = sx + x, dx_pos = dx + x;
            if (sx_pos < 0 || sx_pos >= static_cast<int32_t>(scv.width) || dx_pos < 0 || dx_pos >= static_cast<int32_t>(dcv.width)) continue;
            size_t soff = (static_cast<size_t>(sy_pos) * scv.width + static_cast<size_t>(sx_pos)) * 4;
            uint8_t sa = scv.rgba[soff + 3];
            if (sa == 0) continue;
            size_t doff = (static_cast<size_t>(dy_pos) * dcv.width + static_cast<size_t>(dx_pos)) * 4;
            if (sa == 255) {
                dcv.rgba[doff] = scv.rgba[soff];
                dcv.rgba[doff + 1] = scv.rgba[soff + 1];
                dcv.rgba[doff + 2] = scv.rgba[soff + 2];
                dcv.rgba[doff + 3] = 255;
            } else {
                uint32_t inv = 255 - sa;
                dcv.rgba[doff] = static_cast<uint8_t>((scv.rgba[soff] * sa + dcv.rgba[doff] * inv) >> 8);
                dcv.rgba[doff + 1] = static_cast<uint8_t>((scv.rgba[soff + 1] * sa + dcv.rgba[doff + 1] * inv) >> 8);
                dcv.rgba[doff + 2] = static_cast<uint8_t>((scv.rgba[soff + 2] * sa + dcv.rgba[doff + 2] * inv) >> 8);
                dcv.rgba[doff + 3] = static_cast<uint8_t>(std::min<uint32_t>(255, dcv.rgba[doff + 3] + sa));
            }
        }
    }
}

void lityx_rt_gfx_blit(uint64_t dst_id, uint64_t src_id, int32_t dx, int32_t dy) {
    int32_t w = 0, h = 0;
    {
        std::lock_guard<std::mutex> lock(g_gfx_mutex);
        auto sit = g_canvases.find(src_id);
        if (sit == g_canvases.end()) return;
        w = static_cast<int32_t>(sit->second.width);
        h = static_cast<int32_t>(sit->second.height);
    }
    lityx_rt_gfx_blit_region(dst_id, src_id, 0, 0, w, h, dx, dy);
}

void lityx_rt_gfx_draw_text(uint64_t id, int32_t x, int32_t y, LityxStrSlice text, uint8_t r, uint8_t g, uint8_t b, uint8_t a, int32_t scale) {
    if (!text.ptr || text.len == 0) return;
    int32_t sc = std::max<int32_t>(1, scale);
    std::lock_guard<std::mutex> lock(g_gfx_mutex);
    auto it = g_canvases.find(id);
    if (it == g_canvases.end()) return;
    auto& c = it->second;
    int32_t cur_x = x;
    for (size_t i = 0; i < text.len; ++i) {
        unsigned char ch = text.ptr[i];
        const uint8_t* glyph = glyph_5x7_ascii(ch);
        for (int32_t col = 0; col < 5; ++col) {
            uint8_t bits = glyph[col];
            for (int32_t row = 0; row < 7; ++row) {
                if ((bits >> row) & 1) {
                    for (int32_t sy = 0; sy < sc; ++sy) {
                        for (int32_t sx = 0; sx < sc; ++sx) {
                            set_pixel_unlocked(c, cur_x + col * sc + sx, y + row * sc + sy, r, g, b, a);
                        }
                    }
                }
            }
        }
        cur_x += 6 * sc;
    }
}

bool lityx_rt_gfx_save_png(uint64_t id, const uint8_t* path_ptr, size_t path_len) {
    if (!path_ptr || path_len == 0) return false;
    std::string out_path(reinterpret_cast<const char*>(path_ptr), path_len);

    CanvasData copy;
    {
        std::lock_guard<std::mutex> lock(g_gfx_mutex);
        auto it = g_canvases.find(id);
        if (it == g_canvases.end()) return false;
        copy = it->second;
    }
    if (copy.width == 0 || copy.height == 0 || copy.rgba.empty()) return false;

    std::vector<uint8_t> raw;
    size_t row_bytes = static_cast<size_t>(copy.width) * 4;
    raw.reserve(copy.height * (1 + row_bytes));
    for (uint32_t y = 0; y < copy.height; ++y) {
        raw.push_back(0);
        const uint8_t* row = copy.rgba.data() + static_cast<size_t>(y) * row_bytes;
        raw.insert(raw.end(), row, row + row_bytes);
    }

    std::vector<uint8_t> zlib_stream;
    zlib_stream.push_back(0x78);
    zlib_stream.push_back(0x01);

    size_t offset = 0;
    while (offset < raw.size()) {
        size_t chunk_len = std::min<size_t>(65535, raw.size() - offset);
        bool is_final = (offset + chunk_len) == raw.size();
        zlib_stream.push_back(is_final ? 0x01 : 0x00);
        uint16_t len16 = static_cast<uint16_t>(chunk_len);
        uint16_t nlen16 = static_cast<uint16_t>(~len16);
        zlib_stream.push_back(static_cast<uint8_t>(len16 & 0xFF));
        zlib_stream.push_back(static_cast<uint8_t>((len16 >> 8) & 0xFF));
        zlib_stream.push_back(static_cast<uint8_t>(nlen16 & 0xFF));
        zlib_stream.push_back(static_cast<uint8_t>((nlen16 >> 8) & 0xFF));
        zlib_stream.insert(zlib_stream.end(), raw.begin() + offset, raw.begin() + offset + chunk_len);
        offset += chunk_len;
    }

    uint32_t s1 = 1, s2 = 0;
    for (uint8_t b : raw) {
        s1 = (s1 + b) % 65521;
        s2 = (s2 + s1) % 65521;
    }
    write_be32(zlib_stream, (s2 << 16) | s1);

    std::vector<uint8_t> png = {0x89, 'P', 'N', 'G', 0x0D, 0x0A, 0x1A, 0x0A};

    std::vector<uint8_t> ihdr;
    write_be32(ihdr, copy.width);
    write_be32(ihdr, copy.height);
    ihdr.push_back(8);
    ihdr.push_back(6);
    ihdr.push_back(0);
    ihdr.push_back(0);
    ihdr.push_back(0);
    write_png_chunk(png, "IHDR", ihdr);
    write_png_chunk(png, "IDAT", zlib_stream);
    write_png_chunk(png, "IEND", {});

    std::ofstream ofs(out_path, std::ios::binary);
    if (!ofs) return false;
    ofs.write(reinterpret_cast<const char*>(png.data()), static_cast<std::streamsize>(png.size()));
    return ofs.good();
}

void lityx_rt_gfx_destroy(uint64_t id) {
    std::lock_guard<std::mutex> lock(g_gfx_mutex);
    g_canvases.erase(id);
}

// std.str
size_t lityx_rt_str_len(LityxStrSlice s) {
    return s.ptr ? s.len : 0;
}

bool lityx_rt_str_eq(LityxStrSlice a, LityxStrSlice b) {
    if (a.len != b.len) return false;
    if (a.len == 0) return true;
    if (!a.ptr || !b.ptr) return false;
    return std::memcmp(a.ptr, b.ptr, a.len) == 0;
}

LityxStrSlice lityx_rt_str_concat(LityxStrSlice a, LityxStrSlice b) {
    return make_rt_str(slice_to_string(a) + slice_to_string(b));
}

bool lityx_rt_str_contains(LityxStrSlice haystack, LityxStrSlice needle) {
    std::string h = slice_to_string(haystack);
    std::string n = slice_to_string(needle);
    return h.find(n) != std::string::npos;
}

bool lityx_rt_str_starts_with(LityxStrSlice s, LityxStrSlice prefix) {
    if (prefix.len > s.len) return false;
    if (prefix.len == 0) return true;
    if (!s.ptr || !prefix.ptr) return false;
    return std::memcmp(s.ptr, prefix.ptr, prefix.len) == 0;
}

bool lityx_rt_str_ends_with(LityxStrSlice s, LityxStrSlice suffix) {
    if (suffix.len > s.len) return false;
    if (suffix.len == 0) return true;
    if (!s.ptr || !suffix.ptr) return false;
    return std::memcmp(s.ptr + (s.len - suffix.len), suffix.ptr, suffix.len) == 0;
}

int64_t lityx_rt_str_index_of(LityxStrSlice haystack, LityxStrSlice needle) {
    std::string h = slice_to_string(haystack);
    std::string n = slice_to_string(needle);
    auto pos = h.find(n);
    return pos == std::string::npos ? -1 : static_cast<int64_t>(pos);
}

LityxStrSlice lityx_rt_str_slice(LityxStrSlice s, size_t start, size_t end) {
    if (!s.ptr || start >= s.len || start >= end) return make_rt_str("");
    size_t clamped_end = std::min(end, s.len);
    return make_rt_str(std::string(reinterpret_cast<const char*>(s.ptr + start), clamped_end - start));
}

LityxStrSlice lityx_rt_str_to_upper(LityxStrSlice s) {
    std::string src = slice_to_string(s);
    std::string out;
    out.reserve(src.size() + 8);
    for (size_t i = 0; i < src.size();) {
        unsigned char c0 = static_cast<unsigned char>(src[i]);
        if (c0 < 0x80U) {
            if (c0 == 'i') {
                out.append("\xC4\xB0"); // İ
            } else {
                out.push_back(static_cast<char>(std::toupper(c0)));
            }
            ++i;
            continue;
        }
        if (i + 1 < src.size()) {
            unsigned char c1 = static_cast<unsigned char>(src[i + 1]);
            if (c0 == 0xC3U && c1 == 0xA7U) { out.append("\xC3\x87"); i += 2; continue; } // ç -> Ç
            if (c0 == 0xC4U && c1 == 0x9FU) { out.append("\xC4\x9E"); i += 2; continue; } // ğ -> Ğ
            if (c0 == 0xC4U && c1 == 0xB1U) { out.push_back('I');     i += 2; continue; } // ı -> I
            if (c0 == 0xC3U && c1 == 0xB6U) { out.append("\xC3\x96"); i += 2; continue; } // ö -> Ö
            if (c0 == 0xC5U && c1 == 0x9FU) { out.append("\xC5\x9E"); i += 2; continue; } // ş -> Ş
            if (c0 == 0xC3U && c1 == 0xBCU) { out.append("\xC3\x9C"); i += 2; continue; } // ü -> Ü
            if (c0 == 0xC3U && c1 == 0xA2U) { out.append("\xC3\x82"); i += 2; continue; } // â -> Â
            if (c0 == 0xC3U && c1 == 0xAEU) { out.append("\xC3\x8E"); i += 2; continue; } // î -> Î
            if (c0 == 0xC3U && c1 == 0xBBU) { out.append("\xC3\x9B"); i += 2; continue; } // û -> Û
        }
        out.push_back(static_cast<char>(c0));
        ++i;
    }
    return make_rt_str(out);
}

LityxStrSlice lityx_rt_str_to_lower(LityxStrSlice s) {
    std::string src = slice_to_string(s);
    std::string out;
    out.reserve(src.size() + 8);
    for (size_t i = 0; i < src.size();) {
        unsigned char c0 = static_cast<unsigned char>(src[i]);
        if (c0 < 0x80U) {
            if (c0 == 'I') {
                out.append("\xC4\xB1"); // I -> ı
            } else {
                out.push_back(static_cast<char>(std::tolower(c0)));
            }
            ++i;
            continue;
        }
        if (i + 1 < src.size()) {
            unsigned char c1 = static_cast<unsigned char>(src[i + 1]);
            if (c0 == 0xC3U && c1 == 0x87U) { out.append("\xC3\xA7"); i += 2; continue; } // Ç -> ç
            if (c0 == 0xC4U && c1 == 0x9EU) { out.append("\xC4\x9F"); i += 2; continue; } // Ğ -> ğ
            if (c0 == 0xC4U && c1 == 0xB0U) { out.push_back('i');     i += 2; continue; } // İ -> i
            if (c0 == 0xC3U && c1 == 0x96U) { out.append("\xC3\xB6"); i += 2; continue; } // Ö -> ö
            if (c0 == 0xC5U && c1 == 0x9EU) { out.append("\xC5\x9F"); i += 2; continue; } // Ş -> ş
            if (c0 == 0xC3U && c1 == 0x9CU) { out.append("\xC3\xBC"); i += 2; continue; } // Ü -> ü
            if (c0 == 0xC3U && c1 == 0x82U) { out.append("\xC3\xA2"); i += 2; continue; } // Â -> â
            if (c0 == 0xC3U && c1 == 0x8EU) { out.append("\xC3\xAE"); i += 2; continue; } // Î -> î
            if (c0 == 0xC3U && c1 == 0x9BU) { out.append("\xC3\xBB"); i += 2; continue; } // Û -> û
        }
        out.push_back(static_cast<char>(c0));
        ++i;
    }
    return make_rt_str(out);
}

LityxStrSlice lityx_rt_str_trim(LityxStrSlice s) {
    std::string str = slice_to_string(s);
    size_t first = 0;
    while (first < str.size() && std::isspace(static_cast<unsigned char>(str[first]))) {
        ++first;
    }
    size_t last = str.size();
    while (last > first && std::isspace(static_cast<unsigned char>(str[last - 1]))) {
        --last;
    }
    return make_rt_str(str.substr(first, last - first));
}

LityxStrSlice lityx_rt_str_replace(LityxStrSlice s, LityxStrSlice from, LityxStrSlice to) {
    std::string src = slice_to_string(s);
    std::string f = slice_to_string(from);
    std::string t = slice_to_string(to);
    if (f.empty()) return make_rt_str(src);
    size_t pos = 0;
    while ((pos = src.find(f, pos)) != std::string::npos) {
        src.replace(pos, f.size(), t);
        pos += t.size();
    }
    return make_rt_str(src);
}

LityxStrSlice lityx_rt_str_repeat(LityxStrSlice s, int64_t count) {
    if (count <= 0) return make_rt_str("");
    std::string unit = slice_to_string(s);
    std::string out;
    out.reserve(unit.size() * static_cast<size_t>(count));
    for (int64_t i = 0; i < count; ++i) out += unit;
    return make_rt_str(out);
}

LityxStrSlice lityx_rt_str_from_i64(int64_t val) {
    return make_rt_str(std::to_string(val));
}

LityxStrSlice lityx_rt_str_from_f64(double val) {
    std::ostringstream ss;
    ss << val;
    return make_rt_str(ss.str());
}

int64_t lityx_rt_str_to_i64(LityxStrSlice s) {
    std::string str = slice_to_string(s);
    if (str.empty()) return 0;
    char* end = nullptr;
    long long v = std::strtoll(str.c_str(), &end, 10);
    return end == str.c_str() ? 0 : static_cast<int64_t>(v);
}

double lityx_rt_str_to_f64(LityxStrSlice s) {
    return parse_double_safe(slice_to_string(s), 0.0);
}

// std.game
bool lityx_rt_game_aabb_overlap(double x1, double y1, double w1, double h1, double x2, double y2, double w2, double h2) {
    return x1 < x2 + w2 && x1 + w1 > x2 && y1 < y2 + h2 && y1 + h1 > y2;
}

bool lityx_rt_game_circle_overlap(double x1, double y1, double r1, double x2, double y2, double r2) {
    double dx = x1 - x2, dy = y1 - y2, rr = r1 + r2;
    return (dx * dx + dy * dy) <= (rr * rr);
}

bool lityx_rt_game_point_in_rect(double px, double py, double rx, double ry, double rw, double rh) {
    return px >= rx && px <= rx + rw && py >= ry && py <= ry + rh;
}

double lityx_rt_game_lerp(double a, double b, double t) { return a + (b - a) * t; }
double lityx_rt_game_clamp_f(double x, double lo, double hi) { return x < lo ? lo : (x > hi ? hi : x); }
double lityx_rt_game_dist(double x1, double y1, double x2, double y2) { return std::hypot(x2 - x1, y2 - y1); }

// std.net
uint64_t lityx_rt_net_tcp_listen(LityxStrSlice host, uint16_t port) {
    net_init_once();
    std::string h = slice_to_string(host);
    if (h.empty()) h = "0.0.0.0";
    LityxSock fd = ::socket(AF_INET, SOCK_STREAM, 0);
    if (fd == LITYX_INVALID_SOCK) return 0;
    int opt = 1;
    setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, reinterpret_cast<const char*>(&opt), sizeof(opt));
    sockaddr_in addr{};
    addr.sin_family = AF_INET;
    addr.sin_port = htons(port);
    if (::inet_pton(AF_INET, h.c_str(), &addr.sin_addr) <= 0) addr.sin_addr.s_addr = INADDR_ANY;
    if (::bind(fd, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) != 0 || ::listen(fd, 64) != 0) {
        close_raw_sock(fd);
        return 0;
    }
    sockaddr_in bound{};
    socklen_t blen = sizeof(bound);
    uint16_t bound_port = port;
    if (::getsockname(fd, reinterpret_cast<sockaddr*>(&bound), &blen) == 0) bound_port = ntohs(bound.sin_port);
    std::lock_guard<std::mutex> lock(g_net_mutex);
    uint64_t id = g_next_net_id++;
    g_sockets.emplace(id, NetHandle{fd, false, bound_port});
    return id;
}

uint64_t lityx_rt_net_tcp_accept(uint64_t srv_id, int32_t timeout_ms) {
    LityxSock srv = lookup_sock(srv_id);
    if (srv == LITYX_INVALID_SOCK) return 0;
    if (timeout_ms >= 0 && !wait_readable(srv, timeout_ms)) return 0;
    sockaddr_in cli{};
    socklen_t clen = sizeof(cli);
    LityxSock cfd = ::accept(srv, reinterpret_cast<sockaddr*>(&cli), &clen);
    if (cfd == LITYX_INVALID_SOCK) return 0;
    int nodelay = 1;
    setsockopt(cfd, IPPROTO_TCP, TCP_NODELAY, reinterpret_cast<const char*>(&nodelay), sizeof(nodelay));
    std::lock_guard<std::mutex> lock(g_net_mutex);
    uint64_t id = g_next_net_id++;
    g_sockets.emplace(id, NetHandle{cfd, false, ntohs(cli.sin_port)});
    return id;
}

uint64_t lityx_rt_net_tcp_connect(LityxStrSlice host, uint16_t port, int32_t timeout_ms) {
    net_init_once();
    (void)timeout_ms;
    std::string h = slice_to_string(host);
    if (h.empty()) h = "127.0.0.1";
    addrinfo hints{}, *res = nullptr;
    hints.ai_family = AF_INET;
    hints.ai_socktype = SOCK_STREAM;
    std::string port_s = std::to_string(port);
    if (::getaddrinfo(h.c_str(), port_s.c_str(), &hints, &res) != 0 || !res) return 0;
    LityxSock fd = ::socket(res->ai_family, res->ai_socktype, res->ai_protocol);
    if (fd == LITYX_INVALID_SOCK) { ::freeaddrinfo(res); return 0; }
    if (::connect(fd, res->ai_addr, static_cast<int>(res->ai_addrlen)) != 0) {
        close_raw_sock(fd);
        ::freeaddrinfo(res);
        return 0;
    }
    ::freeaddrinfo(res);
    int nodelay = 1;
    setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, reinterpret_cast<const char*>(&nodelay), sizeof(nodelay));
    std::lock_guard<std::mutex> lock(g_net_mutex);
    uint64_t id = g_next_net_id++;
    g_sockets.emplace(id, NetHandle{fd, false, port});
    return id;
}

int64_t lityx_rt_net_tcp_send(uint64_t sock_id, LityxStrSlice data) {
    LityxSock fd = lookup_sock(sock_id);
    if (fd == LITYX_INVALID_SOCK || !data.ptr || data.len == 0) return 0;
    return send_all(fd, data.ptr, data.len) ? static_cast<int64_t>(data.len) : -1;
}

LityxStrSlice lityx_rt_net_tcp_recv(uint64_t sock_id, size_t max_bytes, int32_t timeout_ms) {
    LityxSock fd = lookup_sock(sock_id);
    if (fd == LITYX_INVALID_SOCK || max_bytes == 0) return make_rt_str("");
    if (timeout_ms >= 0 && !wait_readable(fd, timeout_ms)) return make_rt_str("");
    std::vector<char> buf(std::min<size_t>(max_bytes, 1024 * 1024));
#if defined(_WIN32)
    int n = ::recv(fd, buf.data(), static_cast<int>(buf.size()), 0);
#else
    ssize_t n = ::recv(fd, buf.data(), buf.size(), 0);
#endif
    if (n <= 0) return make_rt_str("");
    return make_rt_str(std::string(buf.data(), static_cast<size_t>(n)));
}

bool lityx_rt_net_tcp_send_msg(uint64_t sock_id, LityxStrSlice msg) {
    LityxSock fd = lookup_sock(sock_id);
    if (fd == LITYX_INVALID_SOCK) return false;
    uint32_t len32 = static_cast<uint32_t>(msg.len);
    uint8_t hdr[4] = {
        static_cast<uint8_t>((len32 >> 24) & 0xFF),
        static_cast<uint8_t>((len32 >> 16) & 0xFF),
        static_cast<uint8_t>((len32 >> 8) & 0xFF),
        static_cast<uint8_t>(len32 & 0xFF),
    };
    if (!send_all(fd, hdr, 4)) return false;
    if (len32 == 0) return true;
    return msg.ptr && send_all(fd, msg.ptr, len32);
}

LityxStrSlice lityx_rt_net_tcp_recv_msg(uint64_t sock_id, int32_t timeout_ms) {
    LityxSock fd = lookup_sock(sock_id);
    if (fd == LITYX_INVALID_SOCK) return make_rt_str("");
    uint8_t hdr[4] = {};
    if (!recv_exact(fd, hdr, 4, timeout_ms)) return make_rt_str("");
    uint32_t len32 = (static_cast<uint32_t>(hdr[0]) << 24) |
                     (static_cast<uint32_t>(hdr[1]) << 16) |
                     (static_cast<uint32_t>(hdr[2]) << 8) |
                      static_cast<uint32_t>(hdr[3]);
    if (len32 == 0 || len32 > 32U * 1024U * 1024U) return make_rt_str("");
    std::string out(len32, '\0');
    if (!recv_exact(fd, reinterpret_cast<uint8_t*>(out.data()), len32, timeout_ms)) return make_rt_str("");
    return make_rt_str(out);
}

void lityx_rt_net_tcp_close(uint64_t id) {
    std::lock_guard<std::mutex> lock(g_net_mutex);
    auto it = g_sockets.find(id);
    if (it != g_sockets.end()) { close_raw_sock(it->second.fd); g_sockets.erase(it); }
}

uint16_t lityx_rt_net_port(uint64_t id) {
    std::lock_guard<std::mutex> lock(g_net_mutex);
    auto it = g_sockets.find(id);
    return it == g_sockets.end() ? 0 : it->second.port;
}

uint64_t lityx_rt_net_udp_bind(LityxStrSlice host, uint16_t port) {
    net_init_once();
    std::string h = slice_to_string(host);
    if (h.empty()) h = "0.0.0.0";
    LityxSock fd = ::socket(AF_INET, SOCK_DGRAM, 0);
    if (fd == LITYX_INVALID_SOCK) return 0;
    sockaddr_in addr{};
    addr.sin_family = AF_INET;
    addr.sin_port = htons(port);
    if (::inet_pton(AF_INET, h.c_str(), &addr.sin_addr) <= 0) addr.sin_addr.s_addr = INADDR_ANY;
    if (::bind(fd, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) != 0) {
        close_raw_sock(fd);
        return 0;
    }
    sockaddr_in bound{};
    socklen_t blen = sizeof(bound);
    uint16_t bound_port = port;
    if (::getsockname(fd, reinterpret_cast<sockaddr*>(&bound), &blen) == 0) bound_port = ntohs(bound.sin_port);
    std::lock_guard<std::mutex> lock(g_net_mutex);
    uint64_t id = g_next_net_id++;
    g_sockets.emplace(id, NetHandle{fd, true, bound_port});
    return id;
}

int64_t lityx_rt_net_udp_send(uint64_t sock_id, LityxStrSlice host, uint16_t port, LityxStrSlice data) {
    LityxSock fd = lookup_sock(sock_id);
    if (fd == LITYX_INVALID_SOCK || !data.ptr) return -1;
    std::string h = slice_to_string(host);
    sockaddr_in dst{};
    dst.sin_family = AF_INET;
    dst.sin_port = htons(port);
    ::inet_pton(AF_INET, h.c_str(), &dst.sin_addr);
#if defined(_WIN32)
    return ::sendto(fd, reinterpret_cast<const char*>(data.ptr), static_cast<int>(data.len), 0, reinterpret_cast<sockaddr*>(&dst), sizeof(dst));
#else
    return ::sendto(fd, data.ptr, data.len, 0, reinterpret_cast<sockaddr*>(&dst), sizeof(dst));
#endif
}

LityxStrSlice lityx_rt_net_udp_recv(uint64_t sock_id, int32_t timeout_ms) {
    LityxSock fd = lookup_sock(sock_id);
    if (fd == LITYX_INVALID_SOCK) return make_rt_str("");
    if (timeout_ms >= 0 && !wait_readable(fd, timeout_ms)) return make_rt_str("");
    char buf[65536];
    sockaddr_in src{};
    socklen_t slen = sizeof(src);
#if defined(_WIN32)
    int n = ::recvfrom(fd, buf, sizeof(buf), 0, reinterpret_cast<sockaddr*>(&src), &slen);
#else
    ssize_t n = ::recvfrom(fd, buf, sizeof(buf), 0, reinterpret_cast<sockaddr*>(&src), &slen);
#endif
    if (n <= 0) return make_rt_str("");
    return make_rt_str(std::string(buf, static_cast<size_t>(n)));
}

void lityx_rt_net_udp_close(uint64_t id) { lityx_rt_net_tcp_close(id); }

LityxStrSlice lityx_rt_net_resolve(LityxStrSlice hostname) {
    net_init_once();
    std::string h = slice_to_string(hostname);
    addrinfo hints{}, *res = nullptr;
    hints.ai_family = AF_INET;
    if (::getaddrinfo(h.c_str(), nullptr, &hints, &res) != 0 || !res) return make_rt_str("");
    char ip[INET_ADDRSTRLEN] = {};
    auto* sin = reinterpret_cast<sockaddr_in*>(res->ai_addr);
    ::inet_ntop(AF_INET, &sin->sin_addr, ip, sizeof(ip));
    ::freeaddrinfo(res);
    return make_rt_str(std::string(ip));
}

int64_t lityx_rt_net_ping_tcp(LityxStrSlice host, uint16_t port, int32_t timeout_ms) {
    auto t0 = std::chrono::steady_clock::now();
    uint64_t s = lityx_rt_net_tcp_connect(host, port, timeout_ms);
    if (s == 0) return -1;
    lityx_rt_net_tcp_close(s);
    return static_cast<int64_t>(std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - t0).count());
}

// std.rand
void lityx_rt_rand_seed(uint64_t seed) {
    std::lock_guard<std::mutex> lock(g_rand_mutex);
    g_rand_state = seed != 0 ? seed : 0x853c49e6748fea9bULL;
}

uint64_t lityx_rt_rand_next_u64() {
    std::lock_guard<std::mutex> lock(g_rand_mutex);
    return splitmix64_next();
}

int64_t lityx_rt_rand_range_i64(int64_t min_val, int64_t max_val) {
    if (max_val <= min_val) return min_val;
    uint64_t span = static_cast<uint64_t>(max_val) - static_cast<uint64_t>(min_val);
    uint64_t r = lityx_rt_rand_next_u64() % span;
    return min_val + static_cast<int64_t>(r);
}

double lityx_rt_rand_next_f64() {
    uint64_t r = lityx_rt_rand_next_u64();
    return static_cast<double>(r >> 11) * (1.0 / 9007199254740992.0);
}

} // extern "C"
