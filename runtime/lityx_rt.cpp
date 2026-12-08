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

#if defined(__linux__)
#include <sys/statvfs.h>
#include <sys/sysinfo.h>
#include <sys/utsname.h>
#include <unistd.h>
#elif defined(_WIN32)
#include <malloc.h>
#include <windows.h>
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

LityxStrSlice lityx_rt_read_line() {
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
    std::string str = slice_to_string(s);
    for (char& ch : str) {
        ch = static_cast<char>(std::toupper(static_cast<unsigned char>(ch)));
    }
    return make_rt_str(str);
}

LityxStrSlice lityx_rt_str_to_lower(LityxStrSlice s) {
    std::string str = slice_to_string(s);
    for (char& ch : str) {
        ch = static_cast<char>(std::tolower(static_cast<unsigned char>(ch)));
    }
    return make_rt_str(str);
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
