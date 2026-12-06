#include "lityx_rt.hpp"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <fstream>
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
#include <windows.h>
#endif

namespace {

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

// CRC32 + Adler32 + Uncompressed DEFLATE PNG encoder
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

std::mutex g_gfx_mutex;
uint64_t g_next_canvas_id = 1;
std::unordered_map<uint64_t, CanvasData> g_canvases;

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
void lityx_rt_flush_stdout() { std::fflush(stdout); }

// std.math
double lityx_rt_sqrt(double x) { return std::sqrt(x); }
double lityx_rt_pow(double base, double exp) { return std::pow(base, exp); }
double lityx_rt_sin(double x) { return std::sin(x); }
double lityx_rt_cos(double x) { return std::cos(x); }
double lityx_rt_tan(double x) { return std::tan(x); }
double lityx_rt_floor(double x) { return std::floor(x); }
double lityx_rt_ceil(double x) { return std::ceil(x); }
double lityx_rt_round(double x) { return std::round(x); }

// std.mem
uint8_t* lityx_rt_alloc(size_t size, size_t align) {
    if (size == 0) return nullptr;
    size_t aligned = ((size + align - 1) / align) * align;
    return static_cast<uint8_t*>(std::aligned_alloc(align, aligned));
}

uint8_t* lityx_rt_realloc(uint8_t* ptr, size_t new_size) {
    return static_cast<uint8_t*>(std::realloc(ptr, new_size));
}

void lityx_rt_free(uint8_t* ptr) { std::free(ptr); }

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
void lityx_rt_exit(int32_t code) { std::exit(code); }
int32_t lityx_rt_argc() { return 0; }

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
    if (data_ptr && data_len > 0) ofs.write(reinterpret_cast<const char*>(data_ptr), static_cast<std::streamsize>(data_len));
    return ofs.good();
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
            if (pos != std::string::npos) {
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
                return static_cast<uint64_t>(std::stod(line.substr(pos + 1)));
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
            return std::stod(val) / 1000.0;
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
            return std::stoull(vram) / (1024ULL * 1024ULL);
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
            if (!temp.empty()) return std::stod(temp) / 1000.0;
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
            return static_cast<uint32_t>(std::stoul(rpm));
        }
    }
#endif
    return 0;
}

// std.gfx (Pixel Canvas & Native PNG Encoder)
uint64_t lityx_rt_gfx_create(uint32_t width, uint32_t height) {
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
    auto& c = it->second;
    if (x < 0 || y < 0 || static_cast<uint32_t>(x) >= c.width || static_cast<uint32_t>(y) >= c.height) return;
    size_t idx = (static_cast<size_t>(y) * c.width + static_cast<size_t>(x)) * 4;
    c.rgba[idx] = r;
    c.rgba[idx + 1] = g;
    c.rgba[idx + 2] = b;
    c.rgba[idx + 3] = a;
}

void lityx_rt_gfx_fill_rect(uint64_t id, int32_t x, int32_t y, int32_t w, int32_t h, uint8_t r, uint8_t g, uint8_t b, uint8_t a) {
    for (int32_t py = y; py < y + h; ++py) {
        for (int32_t px = x; px < x + w; ++px) {
            lityx_rt_gfx_set_pixel(id, px, py, r, g, b, a);
        }
    }
}

void lityx_rt_gfx_draw_line(uint64_t id, int32_t x0, int32_t y0, int32_t x1, int32_t y1, uint8_t r, uint8_t g, uint8_t b, uint8_t a) {
    int32_t dx = std::abs(x1 - x0), sx = x0 < x1 ? 1 : -1;
    int32_t dy = -std::abs(y1 - y0), sy = y0 < y1 ? 1 : -1;
    int32_t err = dx + dy;
    while (true) {
        lityx_rt_gfx_set_pixel(id, x0, y0, r, g, b, a);
        if (x0 == x1 && y0 == y1) break;
        int32_t e2 = 2 * err;
        if (e2 >= dy) { err += dy; x0 += sx; }
        if (e2 <= dx) { err += dx; y0 += sy; }
    }
}

void lityx_rt_gfx_draw_circle(uint64_t id, int32_t cx, int32_t cy, int32_t radius, uint8_t r, uint8_t g, uint8_t b, uint8_t a) {
    for (int32_t dy = -radius; dy <= radius; ++dy) {
        for (int32_t dx = -radius; dx <= radius; ++dx) {
            if (dx * dx + dy * dy <= radius * radius) {
                lityx_rt_gfx_set_pixel(id, cx + dx, cy + dy, r, g, b, a);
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

    // Build raw filtered scanlines (filter byte 0 per row)
    std::vector<uint8_t> raw;
    size_t row_bytes = static_cast<size_t>(copy.width) * 4;
    raw.reserve(copy.height * (1 + row_bytes));
    for (uint32_t y = 0; y < copy.height; ++y) {
        raw.push_back(0);
        const uint8_t* row = copy.rgba.data() + static_cast<size_t>(y) * row_bytes;
        raw.insert(raw.end(), row, row + row_bytes);
    }

    // Wrap raw scanlines in valid zlib stored blocks (no external zlib dependency required)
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

    // Adler-32 checksum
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
    ihdr.push_back(8); // bit depth
    ihdr.push_back(6); // RGBA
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

} // extern "C"
