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
- **`std.math`**: `abs`, `fabs`, `min`, `max`, `clamp`, `sqrt`, `pow`, `sin`, `cos`, `tan`, `floor`, `ceil`, `round`, `PI`, `E`, `TAU`
- **`std.mem`**: `alloc`, `alloc_aligned`, `realloc`, `free`, `copy`, `zero`, `volatile_read`, `volatile_write`
- **`std.sys`**: Low-level CPU/MMIO/Port I/O primitives (`rdtsc`, `port_in8`, `port_out8`, `cpu_halt`, `cpu_pause`)
- **`std.hw`**: Hardware & sensor telemetry — CPU name/cores/threads/arch/freq/temp, RAM total/used/free, SSD/NVMe model & capacity, GPU name/VRAM/temp, Cooler fan RPM
- **`std.os`**: OS name/arch/hostname/uptime/pid, environment variables, `os.exec(cmd)` and `os.exec_output(cmd)`
- **`std.fs`**: `read_text`, `write_text`, `write_bytes`, `exists`, `mkdir`, `remove`, `file_size`
- **`std.time`**: `now_ns`, `now_ms`, `sleep_ms`, `Instant`
- **`std.gfx`**: Pixel-level RGBA canvas (`create`, `clear`, `set_pixel`, `get_pixel`, `fill_rect`, `draw_line`, `draw_circle`, `save_png`, `destroy`)
