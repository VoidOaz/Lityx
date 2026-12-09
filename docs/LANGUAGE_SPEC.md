# Lityx Language Specification (v2.0 — Bare-Metal, Systems, Hardware & Graphics)

**Lityx** (`.lx`) is a low-level, English-based, statically typed, natively compiled systems and general-purpose programming language powered by **Rust**, **C++**, and **LLVM**. Lityx never transpiles to C or any other high-level language.

---

## 1. File Structure & Package Rule

Every `.lx` file starts with a `package` declaration matching its location relative to the project root:
- `<project_root>/maintest.lx` -> `package maintest`
- `<project_root>/core/modules/maintest.lx` -> `package core.modules.maintest`

Followed by `import` directives and declarations / top-level statements.

---

## 2. Bare-Metal & Assembly-Level Capabilities

### Inline Assembly (`asm` / `asm volatile`)
```lx
unsafe {
    asm volatile {
        "cli"
        "hlt"
    }
}
```

### Attributes & Register/Memory Layouts
- `@packed` — Zero-padding struct/union layout for hardware descriptors (IDT, GDT, PCIe, NVMe)
- `@align(N)` — Explicit byte alignment (e.g., `@align(4096)` for OS page tables)
- `@naked` — No compiler-generated prologue/epilogue (interrupt handlers, bootloaders)
- `@interrupt` — Hardware interrupt calling convention
- `@section(".text.boot")` — Linker section placement
- `@no_mangle` — Export exact ABI symbol name

### Unions & Bit-Level Operations
```lx
@packed
union Reg64 {
    qword: u64
    dwords: [2]u32
    bytes: [8]u8
}
```

### MMIO & Port I/O Intrinsics (`std.sys`)
- `volatile_read<T>(addr: usize) -> T`
- `volatile_write<T>(addr: usize, val: T) -> void`
- `port_in8(port: u16) -> u8` / `port_out8(port: u16, val: u8) -> void`
- `port_in16` / `port_out16` / `port_in32` / `port_out32`
- `rdtsc() -> u64`, `cpu_pause()`, `cpu_halt()`, `cli()`, `sti()`

---

## 3. Standard Library Modules

- **`std.io`**: `print`, `println`, `eprint`, `print_int`, `print_float`, `read_line`, `flush`
- **`std.math`**: `abs`, `fabs`, `min`, `max`, `clamp`, `fmin`, `fmax`, `fclamp`, `sqrt`, `pow`, `sin`, `cos`, `tan`, `asin`, `acos`, `atan2`, `floor`, `ceil`, `round`, `log`, `log2`, `log10`, `exp`, `PI`, `E`, `TAU`
- **`std.mem`**: `alloc`, `alloc_aligned`, `realloc`, `free`, `copy`, `zero`
- **`std.sys`**: Low-level CPU/MMIO primitives (`rdtsc`, `cpu_pause`, `cpu_halt`, `cli`, `sti`, `volatile_read_u8/u32/u64`, `volatile_write_u8/u32/u64`)
- **`std.hw`**: Hardware & sensor telemetry — CPU name/cores/threads/arch/freq/temp, RAM total/used/free, SSD/NVMe model & capacity, GPU name/VRAM/temp, Cooler fan RPM
- **`std.os`**: OS name/arch/hostname, CLI `arg_count`/`arg`, environment variables, `os.exec(cmd)`, `os.exec_output(cmd)`, and `exit`
- **`std.fs`**: `read_text`, `write_text`, `append_text`, `write_bytes`, `read_lines`, `list_dir`, `is_dir`, `copy_file`, `exists`, `mkdir`, `remove`, `file_size`
- **`std.time`**: `now_ns`, `now_ms`, `unix_ms`, `unix_sec`, `format_iso`, `sleep_ms`, `Instant` (`Instant::now()`, `.elapsed_ns()`, `.elapsed_ms()`)
- **`std.gfx`**: Pixel-level RGBA canvas (`create`, `clear`, `set_pixel`, `get_pixel`, `fill_rect`, `draw_rect`, `draw_line`, `draw_circle`, `draw_circle_outline`, `fill_triangle`, `draw_text`, `blit`, `blit_region`, `save_png`, `to_ansi`, `destroy`) — includes built-in UTF-8 bitmap font supporting Turkish (`Ç Ğ İ Ö Ş Ü ç ğ ı ö ş ü`)
- **`std.game`**: 2D game engine (`create_window`, `open_live`, `is_open`, `close`, `clear`, `fill_rect`, `draw_rect`, `draw_circle`, `draw_circle_outline`, `draw_line`, `fill_triangle`, `draw_text`, `blit`, `blit_region`, `present`, `fps`, `dt`, `key_down`, `inject_key`, `mouse_x`, `mouse_y`, `mouse_down`, `save_frame`, `render_ansi`, `aabb_overlap`, `circle_overlap`, `point_in_rect`, `lerp`, `clamp_f`, `dist`, `Vec2::new`, `Rect::new`)
- **`std.net`**: Computer-to-computer networking (`tcp_listen`, `tcp_accept`, `tcp_connect`, `tcp_send`, `tcp_recv`, `tcp_send_msg`, `tcp_recv_msg`, `tcp_close`, `port`, `udp_bind`, `udp_send`, `udp_recv`, `udp_last_peer`, `udp_close`, `http_get`, `http_post`, `http_status`, `resolve`, `local_ip`, `ping_tcp`)
- **`std.remote`**: Authorized & secure remote execution (`serve`, `port`, `allow_action`, `allow_command`, `set_file_root`, `poll`, `stop`, `connect`, `ping`, `sys_info`, `call`, `exec`, `send_file`, `recv_file`, `last_ok`, `last_error`, `close`)
  - Enforces **HMAC-SHA256** timing-safe signatures with `>= 8`-char shared secrets
  - Enforces **timestamp window (±30s) + per-nonce anti-replay cache**
  - Executes only explicitly registered `allow_action` callbacks or non-shell `allow_command` allowlist entries (`shell: false`, no shell metacharacters)
  - Confines file transfers (`send_file` / `recv_file`) inside an explicit `set_file_root` sandbox against `..` path traversal
- **`std.json`**: `parse`, `stringify`, `pretty`, `get`, `has`, `set`, `keys`
- **`std.map`**: `create`, `set`, `get`, `has`, `remove`, `keys`, `values`, `len`, `clear`
- **`std.str`**: UTF-8 string operations (`len`, `is_empty`, `eq`, `concat`, `contains`, `starts_with`, `ends_with`, `index_of`, `slice`, `to_upper`, `to_lower`, `trim`, `replace`, `split`, `join`, `repeat`, `pad_left`, `char_at`, `from_int`, `from_float`, `to_int`, `to_float`)
- **`std.rand`**: Seedable pseudo-random number generator (`seed`, `next_u64`, `range_i64`, `next_f64`)
- **`std.ai`**: Native C++ Transformer neural engine (`create`, `create_sized`, `set_epochs`, `set_precision`, `train`, `train_file`, `load`, `ask`, `info`, `free`) producing binary `.lai` models from `.json` / `.jsonl` datasets with automatic hyperparameter tuning and live ETA, runnable locally via `lx runai model.lai`.

---

## 4. Daily Programming Features & JIT Runtime Performance

- **Compiled Execution Engine**: The CLI uses a single-pass bytecode/JS JIT compiler (`lityx-runtime.js`) paired with persistent worker I/O and O(1) slot/register access instead of AST tree-walking.
- **Default Parameter Values**: `func greet(name: str, excited: bool = false) -> str`
- **Closures & Lambdas**:
  - Concise: `|x| x * 2`, `|a, b| a + b`, `|| 42`
  - Typed block: `func(x: i64) -> i64 { return x + 1 }`
- **F-Strings**: `f"Hello {name}, 2 + 2 = {2 + 2}"`
- **Tuples & Destructuring**:
  - `let pair = (10, "ok")` -> `pair.0`, `pair.1`
  - `let (x, status) = pair`
- **`if` / `else` Expressions**: `let tag = if score >= 50 { "pass" } else { "fail" }`
- **Null-Coalescing Operator (`??`)**: `let label = maybe_name ?? "default"`
- **Indexed `for` Loops**: `for idx, item in items { ... }`
- **Collection & String Methods**:
  - Arrays: `.len()`, `.push(v)`, `.pop()`, `.contains(v)`, `.join(sep)`, `.slice(a, b)`, `.map(fn)`, `.filter(fn)`
  - Strings: `.len()`, `.trim()`, `.to_upper()`, `.to_lower()`, `.contains(s)`, `.starts_with(s)`, `.ends_with(s)`, `.split(sep)`, `.replace(old, new)`, `.slice(a, b)`
  - Maps: `.len()`, `.has(k)`, `.get(k, def)`, `.set(k, v)`, `.keys()`, `.values()`, `.remove(k)`

