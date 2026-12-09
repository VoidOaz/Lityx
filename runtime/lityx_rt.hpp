#ifndef LITYX_RT_HPP
#define LITYX_RT_HPP

#include <cstddef>
#include <cstdint>

extern "C" {

#ifndef LITYX_STR_SLICE_DEFINED
#define LITYX_STR_SLICE_DEFINED
struct LityxStrSlice {
    const uint8_t* ptr;
    size_t len;
};
#endif

// std.io
void lityx_rt_print_slice(LityxStrSlice s);
void lityx_rt_println_slice(LityxStrSlice s);
void lityx_rt_print_str(const uint8_t* ptr, size_t len);
void lityx_rt_println_str(const uint8_t* ptr, size_t len);
void lityx_rt_eprint_str(const uint8_t* ptr, size_t len);
void lityx_rt_print_i64(int64_t val);
void lityx_rt_print_f64(double val);
void lityx_rt_print_bool(bool val);
LityxStrSlice lityx_rt_read_line();
void lityx_rt_flush_stdout();

// std.math
double lityx_rt_sqrt(double x);
double lityx_rt_pow(double base, double exp);
double lityx_rt_sin(double x);
double lityx_rt_cos(double x);
double lityx_rt_tan(double x);
double lityx_rt_asin(double x);
double lityx_rt_acos(double x);
double lityx_rt_atan2(double y, double x);
double lityx_rt_floor(double x);
double lityx_rt_ceil(double x);
double lityx_rt_round(double x);
double lityx_rt_log(double x);
double lityx_rt_log2(double x);
double lityx_rt_log10(double x);
double lityx_rt_exp(double x);

// std.mem
uint8_t* lityx_rt_alloc(size_t size, size_t align);
uint8_t* lityx_rt_realloc(uint8_t* ptr, size_t new_size);
void lityx_rt_free(uint8_t* ptr);
void lityx_rt_memcpy(uint8_t* dst, const uint8_t* src, size_t len);
void lityx_rt_memzero(uint8_t* dst, size_t len);

// std.time
uint64_t lityx_rt_now_ns();
uint64_t lityx_rt_now_ms();
void lityx_rt_sleep_ms(uint64_t ms);

// std.os & std.fs
void lityx_rt_init_args(int32_t argc, const char** argv);
void lityx_rt_exit(int32_t code);
int32_t lityx_rt_argc();
LityxStrSlice lityx_rt_arg(int32_t index);
LityxStrSlice lityx_rt_os_name();
LityxStrSlice lityx_rt_os_arch();
LityxStrSlice lityx_rt_os_hostname();
int32_t lityx_rt_os_exec(const uint8_t* cmd_ptr, size_t cmd_len);
LityxStrSlice lityx_rt_os_exec_output(const uint8_t* cmd_ptr, size_t cmd_len);
LityxStrSlice lityx_rt_os_env_get(const uint8_t* key_ptr, size_t key_len);

bool lityx_rt_fs_exists(const uint8_t* path_ptr, size_t path_len);
bool lityx_rt_fs_write_text(const uint8_t* path_ptr, size_t path_len, const uint8_t* data_ptr, size_t data_len);
bool lityx_rt_fs_write_bytes(const uint8_t* path_ptr, size_t path_len, const uint8_t* data_ptr, size_t data_len);
LityxStrSlice lityx_rt_fs_read_text(const uint8_t* path_ptr, size_t path_len);
bool lityx_rt_fs_mkdir(const uint8_t* path_ptr, size_t path_len);
bool lityx_rt_fs_remove(const uint8_t* path_ptr, size_t path_len);
uint64_t lityx_rt_fs_file_size(const uint8_t* path_ptr, size_t path_len);

// std.sys (Bare-metal CPU & Volatile MMIO)
uint64_t lityx_rt_rdtsc();
void lityx_rt_cpu_pause();
uint8_t lityx_rt_volatile_read_u8(size_t addr);
void lityx_rt_volatile_write_u8(size_t addr, uint8_t val);
uint32_t lityx_rt_volatile_read_u32(size_t addr);
void lityx_rt_volatile_write_u32(size_t addr, uint32_t val);
uint64_t lityx_rt_volatile_read_u64(size_t addr);
void lityx_rt_volatile_write_u64(size_t addr, uint64_t val);

// std.hw (CPU, RAM, SSD, GPU, Cooler/Fan Telemetry)
LityxStrSlice lityx_rt_hw_cpu_name();
uint32_t lityx_rt_hw_cpu_cores();
uint32_t lityx_rt_hw_cpu_threads();
LityxStrSlice lityx_rt_hw_cpu_arch();
uint64_t lityx_rt_hw_cpu_freq_mhz();
double lityx_rt_hw_cpu_temp_c();
uint64_t lityx_rt_hw_ram_total_mb();
uint64_t lityx_rt_hw_ram_free_mb();
uint64_t lityx_rt_hw_ram_used_mb();
LityxStrSlice lityx_rt_hw_ssd_model();
double lityx_rt_hw_ssd_total_gb();
double lityx_rt_hw_ssd_free_gb();
LityxStrSlice lityx_rt_hw_gpu_name();
uint64_t lityx_rt_hw_gpu_vram_mb();
double lityx_rt_hw_gpu_temp_c();
uint32_t lityx_rt_hw_cooler_fan_rpm();

// std.gfx (Pixel Canvas & Native PNG Encoder)
uint64_t lityx_rt_gfx_create(uint32_t width, uint32_t height);
void lityx_rt_gfx_clear(uint64_t id, uint8_t r, uint8_t g, uint8_t b, uint8_t a);
void lityx_rt_gfx_set_pixel(uint64_t id, int32_t x, int32_t y, uint8_t r, uint8_t g, uint8_t b, uint8_t a);
uint32_t lityx_rt_gfx_get_pixel(uint64_t id, int32_t x, int32_t y);
void lityx_rt_gfx_fill_rect(uint64_t id, int32_t x, int32_t y, int32_t w, int32_t h, uint8_t r, uint8_t g, uint8_t b, uint8_t a);
void lityx_rt_gfx_draw_line(uint64_t id, int32_t x0, int32_t y0, int32_t x1, int32_t y1, uint8_t r, uint8_t g, uint8_t b, uint8_t a);
void lityx_rt_gfx_draw_rect(uint64_t id, int32_t x, int32_t y, int32_t w, int32_t h, uint8_t r, uint8_t g, uint8_t b, uint8_t a);
void lityx_rt_gfx_draw_circle(uint64_t id, int32_t cx, int32_t cy, int32_t radius, uint8_t r, uint8_t g, uint8_t b, uint8_t a);
void lityx_rt_gfx_draw_circle_outline(uint64_t id, int32_t cx, int32_t cy, int32_t radius, uint8_t r, uint8_t g, uint8_t b, uint8_t a);
void lityx_rt_gfx_fill_triangle(uint64_t id, int32_t x0, int32_t y0, int32_t x1, int32_t y1, int32_t x2, int32_t y2, uint8_t r, uint8_t g, uint8_t b, uint8_t a);
void lityx_rt_gfx_blit(uint64_t dst_id, uint64_t src_id, int32_t dx, int32_t dy);
void lityx_rt_gfx_blit_region(uint64_t dst_id, uint64_t src_id, int32_t sx, int32_t sy, int32_t sw, int32_t sh, int32_t dx, int32_t dy);
void lityx_rt_gfx_draw_text(uint64_t id, int32_t x, int32_t y, LityxStrSlice text, uint8_t r, uint8_t g, uint8_t b, uint8_t a, int32_t scale);
bool lityx_rt_gfx_save_png(uint64_t id, const uint8_t* path_ptr, size_t path_len);
void lityx_rt_gfx_destroy(uint64_t id);

// std.game (2D Geometry & Collision Helpers)
bool lityx_rt_game_aabb_overlap(double x1, double y1, double w1, double h1, double x2, double y2, double w2, double h2);
bool lityx_rt_game_circle_overlap(double x1, double y1, double r1, double x2, double y2, double r2);
bool lityx_rt_game_point_in_rect(double px, double py, double rx, double ry, double rw, double rh);
double lityx_rt_game_lerp(double a, double b, double t);
double lityx_rt_game_clamp_f(double x, double lo, double hi);
double lityx_rt_game_dist(double x1, double y1, double x2, double y2);

// std.str (UTF-8 String Utilities)
size_t lityx_rt_str_len(LityxStrSlice s);
bool lityx_rt_str_eq(LityxStrSlice a, LityxStrSlice b);
LityxStrSlice lityx_rt_str_concat(LityxStrSlice a, LityxStrSlice b);
bool lityx_rt_str_contains(LityxStrSlice haystack, LityxStrSlice needle);
bool lityx_rt_str_starts_with(LityxStrSlice s, LityxStrSlice prefix);
bool lityx_rt_str_ends_with(LityxStrSlice s, LityxStrSlice suffix);
int64_t lityx_rt_str_index_of(LityxStrSlice haystack, LityxStrSlice needle);
LityxStrSlice lityx_rt_str_slice(LityxStrSlice s, size_t start, size_t end);
LityxStrSlice lityx_rt_str_to_upper(LityxStrSlice s);
LityxStrSlice lityx_rt_str_to_lower(LityxStrSlice s);
LityxStrSlice lityx_rt_str_trim(LityxStrSlice s);
LityxStrSlice lityx_rt_str_replace(LityxStrSlice s, LityxStrSlice from, LityxStrSlice to);
LityxStrSlice lityx_rt_str_repeat(LityxStrSlice s, int64_t count);
LityxStrSlice lityx_rt_str_from_i64(int64_t val);
LityxStrSlice lityx_rt_str_from_f64(double val);
int64_t lityx_rt_str_to_i64(LityxStrSlice s);
double lityx_rt_str_to_f64(LityxStrSlice s);

// std.net (TCP, UDP & DNS)
uint64_t lityx_rt_net_tcp_listen(LityxStrSlice host, uint16_t port);
uint64_t lityx_rt_net_tcp_accept(uint64_t srv_id, int32_t timeout_ms);
uint64_t lityx_rt_net_tcp_connect(LityxStrSlice host, uint16_t port, int32_t timeout_ms);
int64_t lityx_rt_net_tcp_send(uint64_t sock_id, LityxStrSlice data);
LityxStrSlice lityx_rt_net_tcp_recv(uint64_t sock_id, size_t max_bytes, int32_t timeout_ms);
bool lityx_rt_net_tcp_send_msg(uint64_t sock_id, LityxStrSlice msg);
LityxStrSlice lityx_rt_net_tcp_recv_msg(uint64_t sock_id, int32_t timeout_ms);
void lityx_rt_net_tcp_close(uint64_t id);
uint16_t lityx_rt_net_port(uint64_t id);
uint64_t lityx_rt_net_udp_bind(LityxStrSlice host, uint16_t port);
int64_t lityx_rt_net_udp_send(uint64_t sock_id, LityxStrSlice host, uint16_t port, LityxStrSlice data);
LityxStrSlice lityx_rt_net_udp_recv(uint64_t sock_id, int32_t timeout_ms);
void lityx_rt_net_udp_close(uint64_t id);
LityxStrSlice lityx_rt_net_resolve(LityxStrSlice hostname);
int64_t lityx_rt_net_ping_tcp(LityxStrSlice host, uint16_t port, int32_t timeout_ms);

// std.rand (Fast Deterministic & Seedable PRNG)
void lityx_rt_rand_seed(uint64_t seed);
uint64_t lityx_rt_rand_next_u64();
int64_t lityx_rt_rand_range_i64(int64_t min_val, int64_t max_val);
double lityx_rt_rand_next_f64();

} // extern "C"

#endif // LITYX_RT_HPP
