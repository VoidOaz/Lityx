'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const zlib = require('zlib');
const cp = require('child_process');
const http = require('http');
const crypto = require('crypto');

const VERSION = '2.0.0';

function printHelp(cmd) {
  console.log(`Lityx Programming Language Compiler v${VERSION}
A low-level, English-based native language powered by Rust, C++, and LLVM.

USAGE:
    ${cmd} <COMMAND> [OPTIONS]

COMMANDS:
    ${cmd} run <file.lx>              Compile and execute a Lityx source file
    ${cmd} runai <model.lai>          Launch LAI Studio desktop AI app with a trained .lai model
    ${cmd} build <file.lx> [-o out]   Build native binary (requires Rust+LLVM toolchain)
    ${cmd} check <file.lx>            Run lexer, parser, and semantic/package checks
    ${cmd} emit-ir <file.lx>          Emit LLVM IR (.ll) for the module
    ${cmd} ast <file.lx>              Dump the parsed Abstract Syntax Tree
    ${cmd} tokens <file.lx>           Dump the lexer token stream
    ${cmd} version                    Print compiler and runtime version
    ${cmd}                            Show this complete list of available commands

ALIASES:
    Both \`lityx\` and \`lx\` can be used interchangeably.`);
}

// ============================================================================
// 1. LEXER & LANGUAGE METADATA
// ============================================================================
const KEYWORDS = new Set([
  'package', 'import', 'from', 'as', 'public', 'export',
  'let', 'var', 'const', 'func', 'struct', 'union', 'enum', 'type', 'impl', 'extern',
  'if', 'else', 'while', 'for', 'in', 'loop', 'match', 'case', 'default',
  'break', 'continue', 'return', 'defer', 'unsafe', 'asm', 'volatile',
  'sizeof', 'alignof', 'cast', 'new', 'delete', 'null', 'self',
  'and', 'or', 'not', 'true', 'false', 'mut', 'void',
]);

const PRIMITIVES = [
  'i8', 'i16', 'i32', 'i64', 'isize',
  'u8', 'u16', 'u32', 'u64', 'usize', 'byte',
  'f32', 'f64', 'bool', 'char', 'str', 'void',
];

const STDLIB_DOCS = {
  'std.io': {
    print: { sig: 'func print(text: str) -> void', doc: 'Write a string to stdout without trailing newline.' },
    println: { sig: 'func println(text: str) -> void', doc: 'Write a string to stdout followed by a newline.' },
    eprint: { sig: 'func eprint(text: str) -> void', doc: 'Write a string to stderr.' },
    print_int: { sig: 'func print_int(value: i64) -> void', doc: 'Print a 64-bit integer to stdout.' },
    print_float: { sig: 'func print_float(value: f64) -> void', doc: 'Print a 64-bit floating-point number to stdout.' },
    read_line: { sig: 'func read_line() -> str', doc: 'Read a line from stdin (trimmed of trailing newline).' },
    flush: { sig: 'func flush() -> void', doc: 'Flush stdout output buffer.' },
  },
  'std.math': {
    PI: { sig: 'const PI: f64', doc: 'Archimedes constant pi (~3.141592653589793).' },
    E: { sig: 'const E: f64', doc: 'Euler number e (~2.718281828459045).' },
    TAU: { sig: 'const TAU: f64', doc: 'Full circle constant 2*pi (~6.283185307179586).' },
    abs: { sig: 'func abs(x: i64) -> i64', doc: 'Absolute value of a signed 64-bit integer.' },
    fabs: { sig: 'func fabs(x: f64) -> f64', doc: 'Absolute value of a 64-bit float.' },
    min: { sig: 'func min(a: i64, b: i64) -> i64', doc: 'Minimum of two integers.' },
    max: { sig: 'func max(a: i64, b: i64) -> i64', doc: 'Maximum of two integers.' },
    clamp: { sig: 'func clamp(x: i64, low: i64, high: i64) -> i64', doc: 'Clamp integer x to [low, high].' },
    fmin: { sig: 'func fmin(a: f64, b: f64) -> f64', doc: 'Minimum of two floats.' },
    fmax: { sig: 'func fmax(a: f64, b: f64) -> f64', doc: 'Maximum of two floats.' },
    fclamp: { sig: 'func fclamp(x: f64, low: f64, high: f64) -> f64', doc: 'Clamp float x to [low, high].' },
    sqrt: { sig: 'func sqrt(x: f64) -> f64', doc: 'Square root of x.' },
    pow: { sig: 'func pow(base: f64, exp: f64) -> f64', doc: 'Raise base to exp.' },
    sin: { sig: 'func sin(x: f64) -> f64', doc: 'Sine of x (radians).' },
    cos: { sig: 'func cos(x: f64) -> f64', doc: 'Cosine of x (radians).' },
    tan: { sig: 'func tan(x: f64) -> f64', doc: 'Tangent of x (radians).' },
    asin: { sig: 'func asin(x: f64) -> f64', doc: 'Arcsine of x.' },
    acos: { sig: 'func acos(x: f64) -> f64', doc: 'Arccosine of x.' },
    atan2: { sig: 'func atan2(y: f64, x: f64) -> f64', doc: 'Two-argument arctangent of y / x.' },
    floor: { sig: 'func floor(x: f64) -> f64', doc: 'Largest integer <= x.' },
    ceil: { sig: 'func ceil(x: f64) -> f64', doc: 'Smallest integer >= x.' },
    round: { sig: 'func round(x: f64) -> f64', doc: 'Nearest integer to x.' },
    log: { sig: 'func log(x: f64) -> f64', doc: 'Natural logarithm ln(x).' },
    log2: { sig: 'func log2(x: f64) -> f64', doc: 'Base-2 logarithm.' },
    log10: { sig: 'func log10(x: f64) -> f64', doc: 'Base-10 logarithm.' },
    exp: { sig: 'func exp(x: f64) -> f64', doc: 'Exponential e^x.' },
  },
  'std.mem': {
    alloc: { sig: 'func alloc(bytes: usize) -> *mut u8', doc: 'Allocate 16-byte aligned heap memory.' },
    alloc_aligned: { sig: 'func alloc_aligned(bytes: usize, align: usize) -> *mut u8', doc: 'Allocate memory with custom power-of-2 alignment.' },
    realloc: { sig: 'func realloc(ptr: *mut u8, new_bytes: usize) -> *mut u8', doc: 'Resize a heap allocation.' },
    free: { sig: 'func free(ptr: *mut u8) -> void', doc: 'Free a heap allocation.' },
    copy: { sig: 'func copy(dst: *mut u8, src: *u8, bytes: usize) -> void', doc: 'Copy bytes from src to dst.' },
    zero: { sig: 'func zero(dst: *mut u8, bytes: usize) -> void', doc: 'Zero-fill bytes starting at dst.' },
  },
  'std.time': {
    Instant: { sig: 'struct Instant { nanos: u64 }', doc: 'Monotonic high-resolution timestamp. Use Instant::now(), .elapsed_ns(), .elapsed_ms().' },
    now_ns: { sig: 'func now_ns() -> u64', doc: 'Current monotonic clock time in nanoseconds.' },
    now_ms: { sig: 'func now_ms() -> u64', doc: 'Current monotonic clock time in milliseconds.' },
    sleep_ms: { sig: 'func sleep_ms(ms: u64) -> void', doc: 'Sleep current thread for ms milliseconds.' },
  },
  'std.hw': {
    cpu_name: { sig: 'func cpu_name() -> str', doc: 'Host CPU model string.' },
    cpu_cores: { sig: 'func cpu_cores() -> u32', doc: 'Physical/logical core count.' },
    cpu_threads: { sig: 'func cpu_threads() -> u32', doc: 'Hardware thread count.' },
    cpu_arch: { sig: 'func cpu_arch() -> str', doc: 'CPU target architecture.' },
    cpu_freq_mhz: { sig: 'func cpu_freq_mhz() -> u64', doc: 'CPU frequency in MHz.' },
    cpu_temp_c: { sig: 'func cpu_temp_c() -> f64', doc: 'CPU thermal sensor reading in Celsius.' },
    ram_total_mb: { sig: 'func ram_total_mb() -> u64', doc: 'Total system RAM in MiB.' },
    ram_free_mb: { sig: 'func ram_free_mb() -> u64', doc: 'Free system RAM in MiB.' },
    ram_used_mb: { sig: 'func ram_used_mb() -> u64', doc: 'Used system RAM in MiB.' },
    ssd_model: { sig: 'func ssd_model() -> str', doc: 'Primary storage device model.' },
    ssd_total_gb: { sig: 'func ssd_total_gb() -> f64', doc: 'Total storage capacity in GiB.' },
    ssd_free_gb: { sig: 'func ssd_free_gb() -> f64', doc: 'Available storage space in GiB.' },
    gpu_name: { sig: 'func gpu_name() -> str', doc: 'Display adapter / GPU identifier.' },
    gpu_vram_mb: { sig: 'func gpu_vram_mb() -> u64', doc: 'Dedicated GPU VRAM in MiB.' },
    gpu_temp_c: { sig: 'func gpu_temp_c() -> f64', doc: 'GPU temperature in Celsius.' },
    cooler_fan_rpm: { sig: 'func cooler_fan_rpm() -> u32', doc: 'Primary cooler fan speed in RPM.' },
  },
  'std.os': {
    name: { sig: 'func name() -> str', doc: 'Operating system name.' },
    arch: { sig: 'func arch() -> str', doc: 'Operating system architecture.' },
    hostname: { sig: 'func hostname() -> str', doc: 'System host name.' },
    arg_count: { sig: 'func arg_count() -> i32', doc: 'Number of CLI arguments.' },
    arg: { sig: 'func arg(index: i32) -> str', doc: 'CLI argument at index.' },
    exec: { sig: 'func exec(cmd: str) -> i32', doc: 'Execute a shell command and return exit code.' },
    exec_output: { sig: 'func exec_output(cmd: str) -> str', doc: 'Execute a shell command and capture stdout.' },
    env_get: { sig: 'func env_get(key: str) -> str', doc: 'Read environment variable value.' },
    exit: { sig: 'func exit(code: i32) -> void', doc: 'Terminate process with exit status.' },
  },
  'std.fs': {
    exists: { sig: 'func exists(path: str) -> bool', doc: 'Return true if file or directory exists.' },
    write_text: { sig: 'func write_text(path: str, data: str) -> bool', doc: 'Write UTF-8 text to a file.' },
    write_bytes: { sig: 'func write_bytes(path: str, ptr: *u8, len: usize) -> bool', doc: 'Write raw bytes to a file.' },
    read_text: { sig: 'func read_text(path: str) -> str', doc: 'Read entire file contents as text.' },
    mkdir: { sig: 'func mkdir(path: str) -> bool', doc: 'Create directory and any missing parent directories.' },
    remove: { sig: 'func remove(path: str) -> bool', doc: 'Delete a file.' },
    file_size: { sig: 'func file_size(path: str) -> u64', doc: 'Return file size in bytes.' },
  },
  'std.gfx': {
    Canvas: { sig: 'struct Canvas { id: u64, width: u32, height: u32 }', doc: 'RGBA pixel canvas handle.' },
    create: { sig: 'func create(width: u32, height: u32) -> Canvas', doc: 'Allocate a new RGBA pixel canvas.' },
    clear: { sig: 'func clear(c: Canvas, r: u8, g: u8, b: u8, a: u8) -> void', doc: 'Fill canvas with an RGBA color.' },
    set_pixel: { sig: 'func set_pixel(c: Canvas, x: i32, y: i32, r: u8, g: u8, b: u8, a: u8) -> void', doc: 'Set a single pixel at (x, y).' },
    get_pixel: { sig: 'func get_pixel(c: Canvas, x: i32, y: i32) -> u32', doc: 'Read packed RGBA pixel (0xRRGGBBAA) at (x, y).' },
    fill_rect: { sig: 'func fill_rect(c: Canvas, x: i32, y: i32, w: i32, h: i32, r: u8, g: u8, b: u8, a: u8) -> void', doc: 'Fill a rectangle.' },
    draw_line: { sig: 'func draw_line(c: Canvas, x0: i32, y0: i32, x1: i32, y1: i32, r: u8, g: u8, b: u8, a: u8) -> void', doc: 'Draw a line via Bresenham.' },
    draw_circle: { sig: 'func draw_circle(c: Canvas, cx: i32, cy: i32, radius: i32, r: u8, g: u8, b: u8, a: u8) -> void', doc: 'Draw a filled circle.' },
    save_png: { sig: 'func save_png(c: Canvas, path: str) -> bool', doc: 'Encode canvas and save as PNG.' },
    destroy: { sig: 'func destroy(c: Canvas) -> void', doc: 'Free canvas pixel buffer.' },
  },
  'std.sys': {
    rdtsc: { sig: 'func rdtsc() -> u64', doc: 'Read CPU timestamp counter.' },
    cpu_pause: { sig: 'func cpu_pause() -> void', doc: 'Emit spin-wait pause hint.' },
    cpu_halt: { sig: 'func cpu_halt() -> void', doc: 'Halt CPU until next interrupt (bare-metal).' },
    cli: { sig: 'func cli() -> void', doc: 'Clear interrupt flag (bare-metal).' },
    sti: { sig: 'func sti() -> void', doc: 'Set interrupt flag (bare-metal).' },
    volatile_read_u8: { sig: 'func volatile_read_u8(addr: usize) -> u8', doc: 'Volatile MMIO 8-bit read.' },
    volatile_write_u8: { sig: 'func volatile_write_u8(addr: usize, val: u8) -> void', doc: 'Volatile MMIO 8-bit write.' },
    volatile_read_u32: { sig: 'func volatile_read_u32(addr: usize) -> u32', doc: 'Volatile MMIO 32-bit read.' },
    volatile_write_u32: { sig: 'func volatile_write_u32(addr: usize, val: u32) -> void', doc: 'Volatile MMIO 32-bit write.' },
    volatile_read_u64: { sig: 'func volatile_read_u64(addr: usize) -> u64', doc: 'Volatile MMIO 64-bit read.' },
    volatile_write_u64: { sig: 'func volatile_write_u64(addr: usize, val: u64) -> void', doc: 'Volatile MMIO 64-bit write.' },
  },
  'std.str': {
    len: { sig: 'func len(s: str) -> usize', doc: 'Byte length of UTF-8 string.' },
    is_empty: { sig: 'func is_empty(s: str) -> bool', doc: 'Return true if string length is 0.' },
    eq: { sig: 'func eq(a: str, b: str) -> bool', doc: 'Byte-exact string equality check.' },
    concat: { sig: 'func concat(a: str, b: str) -> str', doc: 'Concatenate two strings.' },
    contains: { sig: 'func contains(haystack: str, needle: str) -> bool', doc: 'Check if haystack contains needle.' },
    starts_with: { sig: 'func starts_with(s: str, prefix: str) -> bool', doc: 'Check string prefix.' },
    ends_with: { sig: 'func ends_with(s: str, suffix: str) -> bool', doc: 'Check string suffix.' },
    index_of: { sig: 'func index_of(haystack: str, needle: str) -> i64', doc: 'First byte index of needle, or -1.' },
    slice: { sig: 'func slice(s: str, start: usize, end: usize) -> str', doc: 'Substring over [start, end).' },
    to_upper: { sig: 'func to_upper(s: str) -> str', doc: 'Convert ASCII characters to uppercase.' },
    to_lower: { sig: 'func to_lower(s: str) -> str', doc: 'Convert ASCII characters to lowercase.' },
    trim: { sig: 'func trim(s: str) -> str', doc: 'Trim leading and trailing whitespace.' },
    from_int: { sig: 'func from_int(val: i64) -> str', doc: 'Format signed integer as decimal string.' },
    from_float: { sig: 'func from_float(val: f64) -> str', doc: 'Format float as string.' },
    to_int: { sig: 'func to_int(s: str) -> i64', doc: 'Parse decimal integer from string.' },
    to_float: { sig: 'func to_float(s: str) -> f64', doc: 'Parse float from string.' },
  },
  'std.rand': {
    seed: { sig: 'func seed(s: u64) -> void', doc: 'Seed the PRNG state.' },
    next_u64: { sig: 'func next_u64() -> u64', doc: 'Generate next pseudo-random 64-bit unsigned integer.' },
    range_i64: { sig: 'func range_i64(min_val: i64, max_val: i64) -> i64', doc: 'Random integer in [min_val, max_val).' },
    next_f64: { sig: 'func next_f64() -> f64', doc: 'Random float in [0.0, 1.0).' },
  },
  'std.ai': {
    AiModel: { sig: 'struct AiModel { id: u64 }', doc: 'Handle to a native Lityx Transformer neural model (.lai).' },
    create: { sig: 'func create(name: str) -> AiModel', doc: 'Create an auto-configured neural language model.' },
    create_sized: { sig: 'func create_sized(name: str, preset: str) -> AiModel', doc: 'Create a neural model with size preset ("auto", "nano", "micro", "small", "medium", "large", "xl").' },
    set_epochs: { sig: 'func set_epochs(m: AiModel, epochs: i64) -> void', doc: 'Override automatic epoch count (0 = auto).' },
    set_precision: { sig: 'func set_precision(m: AiModel, precision: str) -> void', doc: 'Set saved .lai tensor precision ("f32" or "f16").' },
    set_system: { sig: 'func set_system(m: AiModel, system_prompt: str) -> void', doc: 'Set system instruction stored in .lai v2 metadata.' },
    train: { sig: 'func train(m: AiModel, dataset_path: str, out_lai_path: str) -> bool', doc: 'Train the model from a .json or .jsonl dataset and write a .lai file with live ETA.' },
    train_file: { sig: 'func train_file(dataset_path: str, out_lai_path: str) -> bool', doc: 'One-line auto-configured training from .json/.jsonl to .lai.' },
    load: { sig: 'func load(lai_path: str) -> AiModel', doc: 'Load a trained .lai neural model from disk.' },
    ask: { sig: 'func ask(m: AiModel, prompt: str) -> str', doc: 'Generate a response locally from the trained neural model.' },
    ask_opts: { sig: 'func ask_opts(m: AiModel, prompt: str, max_tokens: i64, temperature: f64) -> str', doc: 'Generate a response with custom max_tokens and sampling temperature.' },
    info: { sig: 'func info(m: AiModel) -> str', doc: 'Return architecture and training metadata for the model.' },
    free: { sig: 'func free(m: AiModel) -> void', doc: 'Release model memory.' },
  },
};

function tokenize(src) {
  const tokens = [];
  let pos = 0;
  let line = 1;
  let col = 1;
  let parenDepth = 0;

  const advance = () => {
    const ch = src[pos++];
    if (ch === '\n') { line++; col = 1; } else { col++; }
    return ch;
  };

  const readEscape = () => {
    const esc = advance();
    if (esc === 'n') return '\n';
    if (esc === 'r') return '\r';
    if (esc === 't') return '\t';
    if (esc === '\\') return '\\';
    if (esc === '"') return '"';
    if (esc === "'") return "'";
    if (esc === '0') return '\0';
    if (esc === 'x') {
      const hex = src.slice(pos, pos + 2);
      if (/^[0-9a-fA-F]{2}$/.test(hex)) {
        advance(); advance();
        return String.fromCharCode(parseInt(hex, 16));
      }
      return 'x';
    }
    if (esc === 'u' && src[pos] === '{') {
      advance();
      let hex = '';
      while (pos < src.length && src[pos] !== '}') hex += advance();
      if (src[pos] === '}') advance();
      const cpVal = parseInt(hex, 16);
      if (!Number.isNaN(cpVal) && cpVal <= 0x10FFFF) {
        return String.fromCodePoint(cpVal);
      }
      return '\uFFFD';
    }
    return esc;
  };

  while (pos < src.length) {
    const ch = src[pos];
    if (ch === ' ' || ch === '\t' || ch === '\r') {
      advance();
      continue;
    }
    if (ch === '\n') {
      const l = line, c = col;
      advance();
      const prev = tokens[tokens.length - 1];
      if (parenDepth === 0 && prev && prev.type !== 'NEWLINE' && prev.type !== '{') {
        tokens.push({ type: 'NEWLINE', value: '\n', line: l, col: c });
      }
      continue;
    }
    if (ch === '/' && src[pos + 1] === '/') {
      while (pos < src.length && src[pos] !== '\n') advance();
      continue;
    }
    if (ch === '/' && src[pos + 1] === '*') {
      const sl = line, sc = col;
      advance(); advance();
      let depth = 1;
      while (pos < src.length && depth > 0) {
        if (src[pos] === '/' && src[pos + 1] === '*') { advance(); advance(); depth++; }
        else if (src[pos] === '*' && src[pos + 1] === '/') { advance(); advance(); depth--; }
        else advance();
      }
      if (depth > 0) {
        const err = new Error(`E0001 (${sl}:${sc}): Unterminated block comment`);
        err.code = 'E0001'; err.line = sl; err.col = sc;
        throw err;
      }
      continue;
    }
    if (ch === '"') {
      const l = line, c = col;
      advance();
      let str = '';
      while (pos < src.length && src[pos] !== '"') {
        if (src[pos] === '\\') {
          advance();
          if (pos < src.length) str += readEscape();
        } else {
          str += advance();
        }
      }
      if (pos >= src.length) {
        const err = new Error(`E0002 (${l}:${c}): Unterminated string literal`);
        err.code = 'E0002'; err.line = l; err.col = c;
        throw err;
      }
      advance();
      tokens.push({ type: 'STRING', value: str, line: l, col: c });
      continue;
    }
    if (ch === "'") {
      const l = line, c = col;
      advance();
      if (pos >= src.length) {
        const err = new Error(`E0003 (${l}:${c}): Unterminated char literal`);
        err.code = 'E0003'; err.line = l; err.col = c;
        throw err;
      }
      let val = advance();
      if (val === '\\' && pos < src.length) {
        val = readEscape();
      }
      if (src[pos] !== "'") {
        const err = new Error(`E0003 (${l}:${c}): Unterminated or multi-char literal`);
        err.code = 'E0003'; err.line = l; err.col = c;
        throw err;
      }
      advance();
      tokens.push({ type: 'CHAR', value: val, line: l, col: c });
      continue;
    }
    if (/[0-9]/.test(ch)) {
      const l = line, c = col;
      let raw = '';
      if (ch === '0' && /[xXbBoO]/.test(src[pos + 1] || '')) {
        raw += advance() + advance();
        while (pos < src.length && /[0-9a-fA-F_]/.test(src[pos])) raw += advance();
        const clean = raw.replace(/_/g, '');
        const radix = clean[1].toLowerCase() === 'x' ? 16 : clean[1].toLowerCase() === 'b' ? 2 : 8;
        tokens.push({ type: 'INT', value: parseInt(clean.slice(2), radix), line: l, col: c });
      } else {
        let isFloat = false;
        while (pos < src.length && /[0-9_]/.test(src[pos])) raw += advance();
        if (src[pos] === '.' && /[0-9]/.test(src[pos + 1] || '')) {
          isFloat = true;
          raw += advance();
          while (pos < src.length && /[0-9_]/.test(src[pos])) raw += advance();
        }
        if ((src[pos] === 'e' || src[pos] === 'E') &&
            (/[0-9]/.test(src[pos + 1] || '') || ((src[pos + 1] === '+' || src[pos + 1] === '-') && /[0-9]/.test(src[pos + 2] || '')))) {
          isFloat = true;
          raw += advance();
          if (src[pos] === '+' || src[pos] === '-') raw += advance();
          while (pos < src.length && /[0-9_]/.test(src[pos])) raw += advance();
        }
        const clean = raw.replace(/_/g, '');
        tokens.push({
          type: isFloat ? 'FLOAT' : 'INT',
          value: isFloat ? parseFloat(clean) : parseInt(clean, 10),
          line: l,
          col: c,
        });
      }
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      const l = line, c = col;
      let id = '';
      while (pos < src.length && /[A-Za-z0-9_]/.test(src[pos])) id += advance();
      tokens.push({
        type: KEYWORDS.has(id) ? id.toUpperCase() : 'IDENT',
        value: id,
        line: l,
        col: c,
      });
      continue;
    }

    const l = line, c = col;
    const three = src.slice(pos, pos + 3);
    if (three === '..=' || three === '<<=' || three === '>>=') {
      advance(); advance(); advance();
      tokens.push({ type: three, value: three, line: l, col: c });
      continue;
    }
    const two = src.slice(pos, pos + 2);
    if (['::', '..', '->', '=>', '==', '!=', '<=', '>=', '<<', '>>', '&&', '||', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^='].includes(two)) {
      advance(); advance();
      tokens.push({ type: two, value: two, line: l, col: c });
      continue;
    }

    const one = advance();
    if (one === '(' || one === '[') parenDepth++;
    if (one === ')' || one === ']') parenDepth = Math.max(0, parenDepth - 1);
    tokens.push({ type: one, value: one, line: l, col: c });
  }

  if (tokens.length && tokens[tokens.length - 1].type !== 'NEWLINE') {
    tokens.push({ type: 'NEWLINE', value: '\n', line, col });
  }
  tokens.push({ type: 'EOF', value: '', line, col });
  return tokens;
}

// ============================================================================
// 2. PARSER
// ============================================================================
function parseError(code, tok, msg) {
  const err = new Error(`${code} (${tok.line}:${tok.col}): ${msg}`);
  err.code = code;
  err.line = tok.line;
  err.col = tok.col;
  return err;
}

class Parser {
  constructor(tokens) {
    this.tokens = tokens;
    this.pos = 0;
  }
  peek(off = 0) { return this.tokens[this.pos + off] || this.tokens[this.tokens.length - 1]; }
  peekNonNewline(step = 1) {
    let idx = this.pos;
    let seen = 0;
    while (idx < this.tokens.length) {
      if (this.tokens[idx].type !== 'NEWLINE') {
        if (seen === step) return this.tokens[idx];
        seen++;
      }
      idx++;
    }
    return this.tokens[this.tokens.length - 1];
  }
  advance() {
    const t = this.peek();
    if (t.type !== 'EOF') this.pos++;
    return t;
  }
  skipSeps() {
    while (this.peek().type === 'NEWLINE' || this.peek().type === ';') this.advance();
  }
  expectEnd() {
    if (['NEWLINE', ';', '}', 'EOF'].includes(this.peek().type)) {
      this.skipSeps();
    } else {
      throw parseError('E0101', this.peek(), `Expected end of statement, found '${this.peek().value}'`);
    }
  }
  consume(type, msg) {
    if (this.peek().type === type) return this.advance();
    throw parseError('E0103', this.peek(), `${msg}; found '${this.peek().value}'`);
  }
  parseDotted() {
    const first = this.consume('IDENT', 'Expected identifier');
    const parts = [first.value];
    while (this.peek().type === '.') {
      this.advance();
      parts.push(this.consume('IDENT', 'Expected path segment').value);
    }
    return { parts, line: first.line, col: first.col };
  }
  parseModule() {
    this.skipSeps();
    if (this.peek().type !== 'PACKAGE') {
      throw parseError('E0104', this.peek(), "Every Lityx file must start with a 'package' declaration");
    }
    this.advance();
    const pkg = this.parseDotted();
    this.expectEnd();

    const imports = [];
    while (this.peek().type === 'IMPORT' || this.peek().type === 'FROM') {
      const startTok = this.advance();
      if (startTok.type === 'IMPORT') {
        const modPath = this.parseDotted().parts;
        let alias = null;
        if (this.peek().type === 'AS') {
          this.advance();
          alias = this.consume('IDENT', 'Expected import alias').value;
        }
        this.expectEnd();
        imports.push({ path: modPath, alias, symbols: null, line: startTok.line, col: startTok.col });
      } else {
        const modPath = this.parseDotted().parts;
        this.consume('IMPORT', "Expected 'import'");
        const syms = [this.consume('IDENT', 'Expected symbol').value];
        while (this.peek().type === ',') {
          this.advance();
          syms.push(this.consume('IDENT', 'Expected symbol').value);
        }
        this.expectEnd();
        imports.push({ path: modPath, alias: null, symbols: syms, line: startTok.line, col: startTok.col });
      }
      this.skipSeps();
    }

    const items = [];
    while (this.peek().type !== 'EOF') {
      items.push(this.parseTopLevel());
      this.skipSeps();
    }
    return { kind: 'Module', package: pkg.parts, packageLine: pkg.line, packageCol: pkg.col, imports, items };
  }

  parseAttributes() {
    const attrs = [];
    while (this.peek().type === '@') {
      this.advance();
      const name = this.consume('IDENT', 'Expected attribute name').value;
      let arg = null;
      if (this.peek().type === '(') {
        this.advance();
        if (this.peek().type !== ')') arg = this.advance().value;
        this.consume(')', 'Expected )');
      }
      attrs.push({ name, arg });
      this.skipSeps();
    }
    return attrs;
  }

  parseType() {
    if (this.peek().type === 'VOID') { this.advance(); return { kind: 'Void' }; }
    if (this.peek().type === '*') {
      this.advance();
      const mutable = this.peek().type === 'MUT' ? (this.advance(), true) : false;
      return { kind: 'Pointer', mutable, inner: this.parseType() };
    }
    if (this.peek().type === '[') {
      this.advance();
      if (this.peek().type === ']') {
        this.advance();
        return { kind: 'Slice', inner: this.parseType() };
      }
      const size = this.consume('INT', 'Expected array size').value;
      this.consume(']', 'Expected ]');
      return { kind: 'Array', size, inner: this.parseType() };
    }
    return { kind: 'Named', name: this.consume('IDENT', 'Expected type name').value };
  }

  parseParams() {
    this.consume('(', 'Expected (');
    const params = [];
    while (this.peek().type !== ')' && this.peek().type !== 'EOF') {
      const tok = this.peek();
      const name = tok.type === 'SELF' ? (this.advance(), 'self') : this.consume('IDENT', 'Expected parameter').value;
      this.consume(':', 'Expected :');
      const ty = this.parseType();
      params.push({ name, ty, line: tok.line, col: tok.col });
      if (this.peek().type === ',') this.advance(); else break;
    }
    this.consume(')', 'Expected )');
    return params;
  }

  parseBlock() {
    const open = this.consume('{', 'Expected {');
    this.skipSeps();
    const stmts = [];
    while (this.peek().type !== '}' && this.peek().type !== 'EOF') {
      stmts.push(this.parseStmt());
      this.skipSeps();
    }
    this.consume('}', 'Expected }');
    return { kind: 'Block', stmts, line: open.line, col: open.col };
  }

  parseTopLevel() {
    const attrs = this.parseAttributes();
    const isPublic = (this.peek().type === 'PUBLIC' || this.peek().type === 'EXPORT') ? (this.advance(), true) : false;
    const t = this.peek().type;
    if (t === 'FUNC') return this.parseFunc(isPublic, attrs);
    if (t === 'EXTERN') {
      const tok = this.advance();
      if (this.peek().type === 'STRING') this.advance();
      this.consume('FUNC', 'Expected func');
      const name = this.consume('IDENT', 'Expected extern func name').value;
      const params = this.parseParams();
      let ret = null;
      if (this.peek().type === '->') { this.advance(); ret = this.parseType(); }
      this.expectEnd();
      return { kind: 'ExternFunc', name, params, ret, line: tok.line, col: tok.col };
    }
    if (t === 'STRUCT' || t === 'UNION') {
      const tok = this.advance();
      const kind = tok.type === 'STRUCT' ? 'Struct' : 'Union';
      const nameTok = this.consume('IDENT', `Expected ${kind} name`);
      this.consume('{', 'Expected {');
      this.skipSeps();
      const fields = [];
      while (this.peek().type !== '}' && this.peek().type !== 'EOF') {
        const fname = this.consume('IDENT', 'Expected field').value;
        this.consume(':', 'Expected :');
        const ty = this.parseType();
        fields.push({ name: fname, ty });
        if (this.peek().type === ',') this.advance();
        this.skipSeps();
      }
      this.consume('}', 'Expected }');
      return { kind, attrs, isPublic, name: nameTok.value, fields, line: nameTok.line, col: nameTok.col };
    }
    if (t === 'ENUM') {
      this.advance();
      const nameTok = this.consume('IDENT', 'Expected enum name');
      this.consume('{', 'Expected {');
      this.skipSeps();
      const variants = [];
      while (this.peek().type !== '}' && this.peek().type !== 'EOF') {
        const vname = this.consume('IDENT', 'Expected variant').value;
        let payload = null;
        if (this.peek().type === '(') {
          this.advance();
          payload = this.parseType();
          this.consume(')', 'Expected )');
        }
        variants.push({ name: vname, payload });
        if (this.peek().type === ',') this.advance();
        this.skipSeps();
      }
      this.consume('}', 'Expected }');
      return { kind: 'Enum', isPublic, name: nameTok.value, variants, line: nameTok.line, col: nameTok.col };
    }
    if (t === 'IMPL') {
      this.advance();
      const targetTok = this.consume('IDENT', 'Expected type name');
      this.consume('{', 'Expected {');
      this.skipSeps();
      const methods = [];
      while (this.peek().type !== '}' && this.peek().type !== 'EOF') {
        const mattrs = this.parseAttributes();
        const mpub = (this.peek().type === 'PUBLIC' || this.peek().type === 'EXPORT') ? (this.advance(), true) : false;
        methods.push(this.parseFunc(mpub, mattrs));
        this.skipSeps();
      }
      this.consume('}', 'Expected }');
      return { kind: 'Impl', target: targetTok.value, methods, line: targetTok.line, col: targetTok.col };
    }
    if (t === 'TYPE') {
      this.advance();
      const nameTok = this.consume('IDENT', 'Expected type name');
      this.consume('=', 'Expected =');
      const target = this.parseType();
      this.expectEnd();
      return { kind: 'TypeAlias', isPublic, name: nameTok.value, target, line: nameTok.line, col: nameTok.col };
    }
    if (t === 'CONST') {
      this.advance();
      const nameTok = this.consume('IDENT', 'Expected const name');
      this.consume(':', 'Expected :');
      const ty = this.parseType();
      this.consume('=', 'Expected =');
      const value = this.parseExpr(0);
      this.expectEnd();
      return { kind: 'Const', isPublic, name: nameTok.value, ty, value, line: nameTok.line, col: nameTok.col };
    }
    return this.parseStmt();
  }

  parseFunc(isPublic, attrs) {
    this.consume('FUNC', 'Expected func');
    const nameTok = this.consume('IDENT', 'Expected function name');
    const params = this.parseParams();
    let ret = null;
    if (this.peek().type === '->') {
      this.advance();
      ret = this.parseType();
    }
    const body = this.parseBlock();
    return { kind: 'Func', attrs, isPublic, name: nameTok.value, params, ret, body, line: nameTok.line, col: nameTok.col };
  }

  parseStmt() {
    const tok = this.peek();
    const t = tok.type;
    if (t === 'LET' || t === 'VAR') {
      const mutable = this.advance().type === 'VAR';
      const name = this.consume('IDENT', 'Expected variable name').value;
      let ty = null;
      if (this.peek().type === ':') { this.advance(); ty = this.parseType(); }
      this.consume('=', 'Expected =');
      const init = this.parseExpr(0);
      this.expectEnd();
      return { kind: 'Let', mutable, name, ty, init, line: tok.line, col: tok.col };
    }
    if (t === 'RETURN') {
      this.advance();
      const val = ['NEWLINE', ';', '}', 'EOF'].includes(this.peek().type) ? null : this.parseExpr(0);
      this.expectEnd();
      return { kind: 'Return', val, line: tok.line, col: tok.col };
    }
    if (t === 'IF') return this.parseIf();
    if (t === 'WHILE') {
      this.advance();
      const cond = this.parseExpr(0);
      const body = this.parseBlock();
      return { kind: 'While', cond, body, line: tok.line, col: tok.col };
    }
    if (t === 'FOR') {
      this.advance();
      const varName = this.consume('IDENT', 'Expected loop variable').value;
      this.consume('IN', "Expected 'in'");
      const iterable = this.parseExpr(0);
      const body = this.parseBlock();
      return { kind: 'For', varName, iterable, body, line: tok.line, col: tok.col };
    }
    if (t === 'LOOP') {
      this.advance();
      return { kind: 'Loop', body: this.parseBlock(), line: tok.line, col: tok.col };
    }
    if (t === 'MATCH') {
      this.advance();
      const scrutinee = this.parseExpr(0);
      this.consume('{', 'Expected {');
      this.skipSeps();
      const arms = [];
      while (this.peek().type !== '}' && this.peek().type !== 'EOF') {
        let pattern = null;
        if (this.peek().type === 'CASE') { this.advance(); pattern = this.parseExpr(0); }
        else this.consume('DEFAULT', "Expected 'case' or 'default'");
        this.consume('=>', 'Expected =>');
        const body = this.peek().type === '{' ? this.parseBlock() : this.parseStmt();
        arms.push({ pattern, body });
        this.skipSeps();
      }
      this.consume('}', 'Expected }');
      return { kind: 'Match', scrutinee, arms, line: tok.line, col: tok.col };
    }
    if (t === 'DEFER') {
      this.advance();
      return { kind: 'Defer', stmt: this.parseStmt(), line: tok.line, col: tok.col };
    }
    if (t === 'UNSAFE') {
      this.advance();
      return { kind: 'Unsafe', body: this.parseBlock(), line: tok.line, col: tok.col };
    }
    if (t === '{') {
      return this.parseBlock();
    }
    if (t === 'ASM') {
      this.advance();
      const volatile = this.peek().type === 'VOLATILE' ? (this.advance(), true) : false;
      this.consume('{', 'Expected {');
      this.skipSeps();
      const instructions = [];
      while (this.peek().type !== '}' && this.peek().type !== 'EOF') {
        instructions.push(this.consume('STRING', 'Expected asm instruction string').value);
        this.skipSeps();
      }
      this.consume('}', 'Expected }');
      return { kind: 'Asm', volatile, instructions, line: tok.line, col: tok.col };
    }
    if (t === 'BREAK') { this.advance(); this.expectEnd(); return { kind: 'Break', line: tok.line, col: tok.col }; }
    if (t === 'CONTINUE') { this.advance(); this.expectEnd(); return { kind: 'Continue', line: tok.line, col: tok.col }; }

    const expr = this.parseExpr(0);
    if (['=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<=', '>>='].includes(this.peek().type)) {
      const op = this.advance().type;
      const value = this.parseExpr(0);
      this.expectEnd();
      return { kind: 'Assign', target: expr, op, value, line: tok.line, col: tok.col };
    }
    this.expectEnd();
    return { kind: 'Expr', expr, line: tok.line, col: tok.col };
  }

  parseIf() {
    const tok = this.consume('IF', 'Expected if');
    const cond = this.parseExpr(0);
    const thenBlock = this.parseBlock();
    let elseBlock = null;
    if (this.peek().type === 'ELSE') {
      this.advance();
      if (this.peek().type === 'IF') {
        const innerIf = this.parseIf();
        elseBlock = { kind: 'Block', stmts: [innerIf], line: innerIf.line, col: innerIf.col };
      } else {
        elseBlock = this.parseBlock();
      }
    }
    return { kind: 'If', cond, thenBlock, elseBlock, line: tok.line, col: tok.col };
  }

  parseExpr(minPrec) {
    let left = this.parseUnary();
    while (true) {
      if ((this.peek().type === '..' || this.peek().type === '..=') && minPrec <= 1) {
        const inclusive = this.advance().type === '..=';
        const right = this.parseExpr(2);
        left = { kind: 'Range', start: left, end: right, inclusive, line: left.line, col: left.col };
        continue;
      }
      const prec = this.binPrec(this.peek().type);
      if (prec === 0 || prec < minPrec) break;
      const op = this.advance().value;
      const right = this.parseExpr(prec + 1);
      left = { kind: 'Binary', op, left, right, line: left.line, col: left.col };
    }
    return left;
  }

  binPrec(t) {
    if (t === 'OR' || t === '||') return 2;
    if (t === 'AND' || t === '&&') return 3;
    if (['==', '!=', '<', '<=', '>', '>='].includes(t)) return 4;
    if (t === '|') return 5;
    if (t === '^') return 6;
    if (t === '&') return 7;
    if (t === '<<' || t === '>>') return 8;
    if (t === '+' || t === '-') return 9;
    if (t === '*' || t === '/' || t === '%') return 10;
    return 0;
  }

  parseUnary() {
    const t = this.peek();
    if (t.type === '&') {
      this.advance();
      if (this.peek().type === 'MUT') {
        this.advance();
        return { kind: 'Unary', op: '&mut', operand: this.parseUnary(), line: t.line, col: t.col };
      }
      return { kind: 'Unary', op: '&', operand: this.parseUnary(), line: t.line, col: t.col };
    }
    if (['-', 'NOT', '!', '~', '*'].includes(t.type)) {
      const op = this.advance().value;
      return { kind: 'Unary', op, operand: this.parseUnary(), line: t.line, col: t.col };
    }
    return this.parsePostfix();
  }

  parsePostfix() {
    let expr = this.parsePrimary();
    while (true) {
      if (this.peek().type === '(') {
        this.advance();
        const args = [];
        while (this.peek().type !== ')' && this.peek().type !== 'EOF') {
          args.push(this.parseExpr(0));
          if (this.peek().type === ',') this.advance(); else break;
        }
        this.consume(')', 'Expected )');
        expr = { kind: 'Call', callee: expr, args, line: expr.line, col: expr.col };
      } else if (this.peek().type === '.') {
        this.advance();
        const field = this.consume('IDENT', 'Expected field').value;
        expr = { kind: 'Field', object: expr, field, line: expr.line, col: expr.col };
      } else if (this.peek().type === '::' && expr.kind === 'Ident') {
        const segs = [expr.name];
        while (this.peek().type === '::') {
          this.advance();
          segs.push(this.consume('IDENT', 'Expected path segment').value);
        }
        expr = { kind: 'Path', segments: segs, line: expr.line, col: expr.col };
      } else if (this.peek().type === '[') {
        this.advance();
        const index = this.parseExpr(0);
        this.consume(']', 'Expected ]');
        expr = { kind: 'Index', object: expr, index, line: expr.line, col: expr.col };
      } else break;
    }
    return expr;
  }

  parsePrimary() {
    const t = this.peek();
    if (t.type === 'INT') { this.advance(); return { kind: 'Int', value: t.value, line: t.line, col: t.col }; }
    if (t.type === 'FLOAT') { this.advance(); return { kind: 'Float', value: t.value, line: t.line, col: t.col }; }
    if (t.type === 'TRUE') { this.advance(); return { kind: 'Bool', value: true, line: t.line, col: t.col }; }
    if (t.type === 'FALSE') { this.advance(); return { kind: 'Bool', value: false, line: t.line, col: t.col }; }
    if (t.type === 'CHAR') { this.advance(); return { kind: 'Char', value: t.value, line: t.line, col: t.col }; }
    if (t.type === 'STRING') { this.advance(); return { kind: 'Str', value: t.value, line: t.line, col: t.col }; }
    if (t.type === 'NULL') { this.advance(); return { kind: 'Null', line: t.line, col: t.col }; }
    if (t.type === 'SELF') { this.advance(); return { kind: 'Ident', name: 'self', line: t.line, col: t.col }; }
    if (t.type === 'CAST') {
      this.advance();
      this.consume('<', 'Expected <');
      const targetTy = this.parseType();
      this.consume('>', 'Expected >');
      this.consume('(', 'Expected (');
      const expr = this.parseExpr(0);
      this.consume(')', 'Expected )');
      return { kind: 'Cast', targetTy, expr, line: t.line, col: t.col };
    }
    if (t.type === 'SIZEOF' || t.type === 'ALIGNOF') {
      const k = this.advance().type === 'SIZEOF' ? 'SizeOf' : 'AlignOf';
      this.consume('(', 'Expected (');
      const ty = this.parseType();
      this.consume(')', 'Expected )');
      return { kind: k, ty, line: t.line, col: t.col };
    }
    if (t.type === 'IDENT') {
      this.advance();
      if (this.peek().type === '{' && this.peekNonNewline(1).type === 'IDENT' && this.peekNonNewline(2).type === ':') {
        this.advance();
        this.skipSeps();
        const fields = {};
        while (this.peek().type !== '}' && this.peek().type !== 'EOF') {
          const fname = this.consume('IDENT', 'Expected field').value;
          this.consume(':', 'Expected :');
          fields[fname] = this.parseExpr(0);
          if (this.peek().type === ',') this.advance();
          this.skipSeps();
        }
        this.consume('}', 'Expected }');
        return { kind: 'StructInit', name: t.value, fields, line: t.line, col: t.col };
      }
      return { kind: 'Ident', name: t.value, line: t.line, col: t.col };
    }
    if (t.type === '(') {
      this.advance();
      const inner = this.parseExpr(0);
      this.consume(')', 'Expected )');
      return inner;
    }
    if (t.type === '[') {
      this.advance();
      if (this.peek().type === ']') {
        this.advance();
        return { kind: 'ArrayInit', elems: [], line: t.line, col: t.col };
      }
      const first = this.parseExpr(0);
      if (this.peek().type === ';') {
        this.advance();
        const count = this.consume('INT', 'Expected repeat count').value;
        this.consume(']', 'Expected ]');
        return { kind: 'ArrayRepeat', value: first, count, line: t.line, col: t.col };
      }
      const elems = [first];
      while (this.peek().type === ',') {
        this.advance();
        if (this.peek().type === ']') break;
        elems.push(this.parseExpr(0));
      }
      this.consume(']', 'Expected ]');
      return { kind: 'ArrayInit', elems, line: t.line, col: t.col };
    }
    throw parseError('E0109', t, `Unexpected token '${t.value}'`);
  }
}

// ============================================================================
// 3. SEMANTIC CHECKER & TYPE SIZE ENGINE
// ============================================================================
function computeTypeMetrics(ty, structMap) {
  if (!ty) return { size: 8, align: 8 };
  if (ty.kind === 'Void') return { size: 0, align: 1 };
  if (ty.kind === 'Pointer') return { size: 8, align: 8 };
  if (ty.kind === 'Slice') return { size: 16, align: 8 };
  if (ty.kind === 'Array') {
    const inner = computeTypeMetrics(ty.inner, structMap);
    return { size: inner.size * ty.size, align: inner.align };
  }
  if (ty.kind === 'Named') {
    switch (ty.name) {
      case 'i8': case 'u8': case 'byte': case 'bool': return { size: 1, align: 1 };
      case 'i16': case 'u16': return { size: 2, align: 2 };
      case 'i32': case 'u32': case 'f32': case 'char': return { size: 4, align: 4 };
      case 'i64': case 'u64': case 'isize': case 'usize': case 'f64': return { size: 8, align: 8 };
      case 'str': return { size: 16, align: 8 };
      default: {
        const s = structMap.get(ty.name);
        if (!s) return { size: 8, align: 8 };
        const packed = (s.attrs || []).some((a) => a.name === 'packed');
        if (s.kind === 'Union') {
          let maxSz = 1, maxAl = 1;
          for (const f of s.fields) {
            const m = computeTypeMetrics(f.ty, structMap);
            maxSz = Math.max(maxSz, m.size);
            if (!packed) maxAl = Math.max(maxAl, m.align);
          }
          const aligned = Math.ceil(maxSz / maxAl) * maxAl;
          return { size: aligned, align: packed ? 1 : maxAl };
        }
        let offset = 0, maxAl = 1;
        for (const f of s.fields) {
          const m = computeTypeMetrics(f.ty, structMap);
          const al = packed ? 1 : m.align;
          maxAl = Math.max(maxAl, al);
          offset = Math.ceil(offset / al) * al + m.size;
        }
        const total = Math.ceil(offset / maxAl) * maxAl;
        return { size: total, align: packed ? 1 : maxAl };
      }
    }
  }
  return { size: 8, align: 8 };
}

function checkModule(mod, absFile) {
  const diags = [];
  if (absFile) {
    try {
      validatePackagePath(mod, absFile);
    } catch (e) {
      diags.push({
        code: 'E0212',
        message: e.message.replace(/^E\d+:\s*/, ''),
        line: mod.packageLine || 1,
        col: mod.packageCol || 1,
        severity: 'error',
      });
    }
  }

  const structs = new Map();
  const enums = new Map();
  const functions = new Map([
    ['print', { params: 1 }],
    ['println', { params: 1 }],
    ['eprint', { params: 1 }],
  ]);
  const scopes = [new Map()];
  let inLoop = false;
  let inUnsafe = false;

  const pushScope = () => scopes.push(new Map());
  const popScope = () => scopes.pop();
  const defineVar = (name, mutable) => scopes[scopes.length - 1].set(name, { mutable });
  const lookupVar = (name) => {
    for (let i = scopes.length - 1; i >= 0; i--) {
      if (scopes[i].has(name)) return scopes[i].get(name);
    }
    return null;
  };

  for (const imp of mod.imports) {
    const joined = imp.path.join('.');
    const ns = imp.alias || imp.path[imp.path.length - 1];
    const lib = STDLIB_DOCS[joined];
    if (lib) {
      if (imp.symbols) {
        for (const sym of imp.symbols) {
          if (sym in lib) functions.set(sym, { params: -1 });
        }
      } else {
        defineVar(ns, false);
        if (joined === 'std.time') structs.set('Instant', { kind: 'Struct', fields: [{ name: 'nanos' }] });
        if (joined === 'std.gfx') structs.set('Canvas', { kind: 'Struct', fields: [{ name: 'id' }, { name: 'width' }, { name: 'height' }] });
        if (joined === 'std.ai') structs.set('AiModel', { kind: 'Struct', fields: [{ name: 'id' }] });
      }
    }
  }

  for (const item of mod.items) {
    if (item.kind === 'Struct' || item.kind === 'Union') structs.set(item.name, item);
    else if (item.kind === 'Enum') enums.set(item.name, new Set(item.variants.map((v) => v.name)));
    else if (item.kind === 'Func' || item.kind === 'ExternFunc') functions.set(item.name, { params: item.params.length });
    else if (item.kind === 'Const') defineVar(item.name, false);
  }

  for (const item of mod.items) {
    if (item.kind === 'Impl' && !structs.has(item.target)) {
      diags.push({
        code: 'E0214',
        message: `Cannot implement methods for unknown type '${item.target}'`,
        line: item.line || 1,
        col: item.col || 1,
        severity: 'error',
      });
    }
  }

  const checkExpr = (e) => {
    if (!e) return;
    switch (e.kind) {
      case 'Ident':
        if (!lookupVar(e.name) && !functions.has(e.name) && !structs.has(e.name) && !enums.has(e.name)) {
          diags.push({ code: 'E0208', message: `Undefined identifier '${e.name}'`, line: e.line || 1, col: e.col || 1, severity: 'error' });
        }
        break;
      case 'Path': {
        const [ty, mem] = e.segments;
        if (enums.has(ty) && !enums.get(ty).has(mem)) {
          diags.push({ code: 'E0218', message: `Enum '${ty}' has no variant '${mem}'`, line: e.line || 1, col: e.col || 1, severity: 'error' });
        }
        break;
      }
      case 'Unary':
        if (e.op === '*' && !inUnsafe) {
          diags.push({ code: 'E0207', message: "Dereferencing a raw pointer requires an 'unsafe' block", line: e.line || 1, col: e.col || 1, severity: 'error' });
        }
        checkExpr(e.operand);
        break;
      case 'Binary':
        checkExpr(e.left); checkExpr(e.right);
        break;
      case 'Cast':
        checkExpr(e.expr);
        break;
      case 'StructInit': {
        const st = structs.get(e.name);
        if (!st) {
          diags.push({ code: 'E0208', message: `Unknown struct '${e.name}'`, line: e.line || 1, col: e.col || 1, severity: 'error' });
        } else {
          const validFields = new Set(st.fields.map((f) => f.name));
          for (const k of Object.keys(e.fields)) {
            if (!validFields.has(k)) {
              diags.push({ code: 'E0215', message: `Struct '${e.name}' has no field '${k}'`, line: e.line || 1, col: e.col || 1, severity: 'error' });
            }
            checkExpr(e.fields[k]);
          }
          if (st.kind === 'Struct') {
            for (const f of st.fields) {
              if (!(f.name in e.fields)) {
                diags.push({ code: 'E0202', message: `Missing field '${f.name}' in initialization of '${e.name}'`, line: e.line || 1, col: e.col || 1, severity: 'error' });
              }
            }
          }
        }
        break;
      }
      case 'ArrayInit':
        for (const el of e.elems) checkExpr(el);
        break;
      case 'ArrayRepeat':
        checkExpr(e.value);
        break;
      case 'Range':
        checkExpr(e.start); checkExpr(e.end);
        break;
      case 'Field':
        checkExpr(e.object);
        break;
      case 'Index':
        checkExpr(e.object); checkExpr(e.index);
        break;
      case 'Call':
        if (e.callee.kind === 'Ident') {
          const sig = functions.get(e.callee.name);
          if (!sig) {
            diags.push({ code: 'E0208', message: `Undefined function '${e.callee.name}'`, line: e.line || 1, col: e.col || 1, severity: 'error' });
          } else if (sig.params >= 0 && e.args.length !== sig.params) {
            diags.push({ code: 'E0204', message: `Function '${e.callee.name}' expects ${sig.params} argument(s), got ${e.args.length}`, line: e.line || 1, col: e.col || 1, severity: 'error' });
          }
        } else if (e.callee.kind !== 'Path') {
          checkExpr(e.callee);
        }
        for (const a of e.args) checkExpr(a);
        break;
    }
  };

  const checkBlock = (b) => {
    pushScope();
    for (const s of b.stmts) checkStmt(s);
    popScope();
  };

  const checkStmt = (s) => {
    switch (s.kind) {
      case 'Let':
        checkExpr(s.init);
        defineVar(s.name, s.mutable);
        break;
      case 'Assign': {
        checkExpr(s.value);
        if (s.target.kind === 'Ident') {
          const v = lookupVar(s.target.name);
          if (!v) {
            diags.push({ code: 'E0208', message: `Undefined variable '${s.target.name}'`, line: s.line || 1, col: s.col || 1, severity: 'error' });
          } else if (!v.mutable) {
            diags.push({ code: 'E0205', message: `Cannot assign to immutable binding '${s.target.name}' (declare with 'var')`, line: s.line || 1, col: s.col || 1, severity: 'error' });
          }
        } else {
          checkExpr(s.target);
        }
        break;
      }
      case 'Expr':
        checkExpr(s.expr);
        break;
      case 'Return':
        if (s.val) checkExpr(s.val);
        break;
      case 'If':
        checkExpr(s.cond);
        checkBlock(s.thenBlock);
        if (s.elseBlock) checkBlock(s.elseBlock);
        break;
      case 'While': {
        checkExpr(s.cond);
        const prev = inLoop; inLoop = true;
        checkBlock(s.body);
        inLoop = prev;
        break;
      }
      case 'For': {
        checkExpr(s.iterable);
        const prev = inLoop; inLoop = true;
        pushScope();
        defineVar(s.varName, false);
        checkBlock(s.body);
        popScope();
        inLoop = prev;
        break;
      }
      case 'Loop': {
        const prev = inLoop; inLoop = true;
        checkBlock(s.body);
        inLoop = prev;
        break;
      }
      case 'Match':
        checkExpr(s.scrutinee);
        for (const arm of s.arms) {
          if (arm.pattern) checkExpr(arm.pattern);
          if (arm.body.kind === 'Block') checkBlock(arm.body);
          else checkStmt(arm.body);
        }
        break;
      case 'Defer':
        checkStmt(s.stmt);
        break;
      case 'Block':
        checkBlock(s);
        break;
      case 'Unsafe': {
        const prev = inUnsafe; inUnsafe = true;
        checkBlock(s.body);
        inUnsafe = prev;
        break;
      }
      case 'Asm':
        if (!inUnsafe) {
          diags.push({ code: 'E0207', message: "Inline assembly requires an 'unsafe' block", line: s.line || 1, col: s.col || 1, severity: 'error' });
        }
        break;
      case 'Break':
      case 'Continue':
        if (!inLoop) {
          diags.push({ code: 'E0206', message: `'${s.kind.toLowerCase()}' is only valid inside a loop`, line: s.line || 1, col: s.col || 1, severity: 'error' });
        }
        break;
    }
  };

  for (const item of mod.items) {
    if (item.kind === 'Func') {
      pushScope();
      for (const p of item.params) defineVar(p.name, true);
      checkBlock(item.body);
      popScope();
    } else if (item.kind === 'Impl') {
      for (const m of item.methods) {
        pushScope();
        for (const p of m.params) defineVar(p.name, true);
        checkBlock(m.body);
        popScope();
      }
    } else if (item.kind === 'Const') {
      checkExpr(item.value);
    } else if (!['Struct', 'Union', 'Enum', 'TypeAlias', 'ExternFunc'].includes(item.kind)) {
      checkStmt(item);
    }
  }

  return diags;
}

// ============================================================================
// 4. HARDWARE / OS / PNG GRAPHICS NATIVE PROVIDERS
// ============================================================================
function runCmdSafe(cmd) {
  try {
    return cp.execSync(cmd, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 2500 }).trim();
  } catch {
    return '';
  }
}

function getHardwareProvider() {
  const plat = os.platform();
  let psCache = null;
  const queryWin = () => {
    if (psCache) return psCache;
    if (plat !== 'win32') return {};
    const script = [
      '$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1 Name,NumberOfCores,NumberOfLogicalProcessors,MaxClockSpeed',
      '$disk = Get-CimInstance Win32_DiskDrive | Select-Object -First 1 Model,Size',
      '$log = Get-CimInstance Win32_LogicalDisk -Filter "DeviceID=\'C:\'" | Select-Object -First 1 Size,FreeSpace',
      '$gpu = Get-CimInstance Win32_VideoController | Select-Object -First 1 Name,AdapterRAM',
      '$fan = Get-CimInstance Win32_Fan | Select-Object -First 1 DesiredSpeed',
      '$therm = Get-CimInstance -Namespace root/wmi MSAcpi_ThermalZoneTemperature -ErrorAction SilentlyContinue | Select-Object -First 1 CurrentTemperature',
      '[PSCustomObject]@{cpu=$cpu;disk=$disk;log=$log;gpu=$gpu;fan=$fan;therm=$therm} | ConvertTo-Json -Compress'
    ].join('; ');
    const out = runCmdSafe(`powershell -NoProfile -Command "${script.replace(/"/g, '\\"')}"`);
    try { psCache = JSON.parse(out) || {}; } catch { psCache = {}; }
    return psCache;
  };

  return {
    cpu_name: () => (os.cpus()[0] && os.cpus()[0].model.trim()) || queryWin().cpu?.Name || 'Host CPU',
    cpu_cores: () => queryWin().cpu?.NumberOfCores || os.cpus().length || 1,
    cpu_threads: () => queryWin().cpu?.NumberOfLogicalProcessors || os.cpus().length || 1,
    cpu_arch: () => os.arch(),
    cpu_freq_mhz: () => (os.cpus()[0] && os.cpus()[0].speed) || queryWin().cpu?.MaxClockSpeed || 0,
    cpu_temp_c: () => {
      if (plat === 'linux') {
        try {
          for (const d of fs.readdirSync('/sys/class/thermal')) {
            const p = `/sys/class/thermal/${d}/temp`;
            if (fs.existsSync(p)) return Number(fs.readFileSync(p, 'utf8').trim()) / 1000;
          }
        } catch {}
      }
      const t = queryWin().therm?.CurrentTemperature;
      return t ? (t - 2732) / 10 : 0;
    },
    ram_total_mb: () => Math.round(os.totalmem() / 1048576),
    ram_free_mb: () => Math.round(os.freemem() / 1048576),
    ram_used_mb: () => Math.round((os.totalmem() - os.freemem()) / 1048576),
    ssd_model: () => {
      if (plat === 'win32') return queryWin().disk?.Model || 'NVMe / SSD Drive';
      if (plat === 'linux') {
        try {
          for (const d of fs.readdirSync('/sys/block')) {
            const p = `/sys/block/${d}/device/model`;
            if (fs.existsSync(p)) return fs.readFileSync(p, 'utf8').trim();
          }
        } catch {}
      }
      return 'System Storage Drive';
    },
    ssd_total_gb: () => {
      if (plat === 'win32') {
        const s = queryWin().log?.Size || queryWin().disk?.Size;
        if (s) return Number((s / 1073741824).toFixed(2));
      }
      try {
        const st = fs.statfsSync('.');
        return Number(((st.blocks * st.bsize) / 1073741824).toFixed(2));
      } catch { return 0; }
    },
    ssd_free_gb: () => {
      if (plat === 'win32') {
        const f = queryWin().log?.FreeSpace;
        if (f) return Number((f / 1073741824).toFixed(2));
      }
      try {
        const st = fs.statfsSync('.');
        return Number(((st.bavail * st.bsize) / 1073741824).toFixed(2));
      } catch { return 0; }
    },
    gpu_name: () => {
      if (plat === 'win32') return queryWin().gpu?.Name || 'Host GPU';
      const nvsmi = runCmdSafe('nvidia-smi --query-gpu=name --format=csv,noheader');
      if (nvsmi) return nvsmi.split('\n')[0].trim();
      if (plat === 'linux') {
        try {
          for (const d of fs.readdirSync('/sys/class/drm')) {
            const vp = `/sys/class/drm/${d}/device/vendor`;
            const dp = `/sys/class/drm/${d}/device/device`;
            if (fs.existsSync(vp) && fs.existsSync(dp)) {
              return `PCI GPU (${fs.readFileSync(vp, 'utf8').trim()}:${fs.readFileSync(dp, 'utf8').trim()})`;
            }
          }
        } catch {}
      }
      return 'Host Display Adapter';
    },
    gpu_vram_mb: () => {
      if (plat === 'win32' && queryWin().gpu?.AdapterRAM) {
        return Math.round(queryWin().gpu.AdapterRAM / 1048576);
      }
      const nv = runCmdSafe('nvidia-smi --query-gpu=memory.total --format=csv,noheader,nounits');
      return nv ? parseInt(nv, 10) : 0;
    },
    gpu_temp_c: () => {
      const nv = runCmdSafe('nvidia-smi --query-gpu=temperature.gpu --format=csv,noheader,nounits');
      return nv ? parseFloat(nv) : 0;
    },
    cooler_fan_rpm: () => {
      if (plat === 'linux') {
        try {
          for (const d of fs.readdirSync('/sys/class/hwmon')) {
            const fp = `/sys/class/hwmon/${d}/fan1_input`;
            if (fs.existsSync(fp)) return parseInt(fs.readFileSync(fp, 'utf8').trim(), 10);
          }
        } catch {}
      }
      return queryWin().fan?.DesiredSpeed || 0;
    },
  };
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc(height * (1 + stride));
  for (let y = 0; y < height; y++) {
    const rowOff = y * (1 + stride);
    raw[rowOff] = 0;
    rgba.copy(raw, rowOff + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const idat = zlib.deflateSync(raw);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// ============================================================================
// 5. EXECUTION ENGINE (DIRECT AST EVALUATOR FOR VSIX BUNDLED RUNTIME)
// ============================================================================
class ReturnSignal { constructor(v) { this.value = v; } }
class BreakSignal {}
class ContinueSignal {}

function findRuntimeDir(startDir) {
  const candidates = [];
  let cur = startDir ? path.resolve(startDir) : process.cwd();
  for (let i = 0; i < 8; i++) {
    candidates.push(path.join(cur, 'runtime'));
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  candidates.push(path.resolve(__dirname, '..', '..', 'runtime'));
  candidates.push(path.resolve(__dirname, '..', 'runtime'));
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'lityx_ai.cpp')) && fs.existsSync(path.join(dir, 'lityx_ai_main.cpp'))) {
      return dir;
    }
  }
  return null;
}

function findCxxCompiler() {
  const candidates = process.platform === 'win32' ? ['g++', 'clang++'] : ['g++', 'clang++', 'c++'];
  for (const cc of candidates) {
    const res = cp.spawnSync(cc, ['--version'], { encoding: 'utf8' });
    if (res.status === 0) return cc;
  }
  return null;
}

function ensureNativeAiBinary(baseDir, throwOnError = true) {
  const rtDir = findRuntimeDir(baseDir);
  if (!rtDir) {
    if (throwOnError) throw new Error('Lityx C++ AI engine source (runtime/lityx_ai.cpp) not found.');
    return null;
  }
  const srcMain = path.join(rtDir, 'lityx_ai_main.cpp');
  const srcEngine = path.join(rtDir, 'lityx_ai.cpp');
  const srcHdr = path.join(rtDir, 'lityx_ai.hpp');
  const mtimeKey = [srcMain, srcEngine, srcHdr]
    .map((p) => {
      try { return Math.trunc(fs.statSync(p).mtimeMs) + ':' + fs.statSync(p).size; } catch { return '0'; }
    })
    .join('_')
    .replace(/[^a-zA-Z0-9_]/g, '') + `_${process.platform}_${process.arch}_avx2fma_v3`;

  const binExt = process.platform === 'win32' ? '.exe' : '';
  let hash = 2166136261;
  for (let i = 0; i < mtimeKey.length; i++) {
    hash = ((hash ^ mtimeKey.charCodeAt(i)) * 16777619) >>> 0;
  }
  const cachedBin = path.join(os.tmpdir(), `lityx-ai-engine-${hash.toString(16)}${binExt}`);
  if (fs.existsSync(cachedBin)) {
    return cachedBin;
  }

  const cc = findCxxCompiler();
  if (!cc) {
    if (throwOnError) {
      throw new Error('A C++17 compiler (g++ or clang++) is required to compile Lityx native AI training engine.');
    }
    return null;
  }

  const linkerFlags = [];
  if (process.platform === 'linux') {
    linkerFlags.push('-pthread', '-ldl', '-lm');
  } else if (process.platform === 'darwin') {
    linkerFlags.push('-pthread', '-lm');
  } else if (process.platform === 'win32' && cc !== 'cl') {
    linkerFlags.push('-pthread');
  }

  const optProfiles = [
    ['-std=c++17', '-O3', '-march=native', '-fno-math-errno', '-ffp-contract=fast', '-funroll-loops', '-fomit-frame-pointer'],
    ['-std=c++17', '-O3', '-fno-math-errno', '-ffp-contract=fast', '-funroll-loops', '-fomit-frame-pointer'],
    ['-std=c++17', '-O3'],
  ];

  let lastBuild = null;
  for (const flags of optProfiles) {
    const args = [...flags, srcEngine, srcMain, '-o', cachedBin, ...linkerFlags];
    lastBuild = cp.spawnSync(cc, args, { encoding: 'utf8' });
    if (lastBuild.status === 0) {
      return cachedBin;
    }
  }

  if (throwOnError) {
    throw new Error(`Failed to compile Lityx C++ AI engine:\n${(lastBuild && (lastBuild.stderr || lastBuild.stdout)) || 'unknown compiler error'}`);
  }
  return null;
}

// Pure-JS LAI1/LAI2 Binary Loader & Causal Transformer KV-Cache Inference Engine
// Ensures `lx runai <model.lai>` works anywhere even without a local C++ compiler.
function f16ToFloat(h) {
  const sign = (h & 0x8000) << 16;
  let exp = (h >>> 10) & 0x1f;
  let mant = h & 0x3ff;
  let out = 0;
  if (exp === 0) {
    if (mant === 0) {
      out = sign;
    } else {
      exp = 1;
      while ((mant & 0x400) === 0) {
        mant <<= 1;
        exp--;
      }
      mant &= 0x3ff;
      out = sign | ((exp + 127 - 15) << 23) | (mant << 13);
    }
  } else if (exp === 31) {
    out = sign | 0x7f800000 | (mant << 13);
  } else {
    out = sign | ((exp + 127 - 15) << 23) | (mant << 13);
  }
  const buf = Buffer.allocUnsafe(4);
  buf.writeUInt32LE(out >>> 0, 0);
  return buf.readFloatLE(0);
}

class LaiJsModel {
  static load(filePath) {
    const buf = fs.readFileSync(filePath);
    if (buf.length < 64) throw new Error('File too small to be a valid .lai model');
    let off = 0;
    let hash = 14695981039346656037n;
    const FNV_PRIME = 1099511628211n;
    const MASK64 = 0xFFFFFFFFFFFFFFFFn;
    const updateHash = (start, end) => {
      for (let i = start; i < end; i++) {
        hash = ((hash ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
      }
    };
    const readBytes = (len) => {
      if (off + len > buf.length) throw new Error('Unexpected EOF reading .lai');
      const slice = buf.subarray(off, off + len);
      updateHash(off, off + len);
      off += len;
      return slice;
    };
    const readU8 = () => { const s = readBytes(1); return s[0]; };
    const readU16 = () => readBytes(2).readUInt16LE(0);
    const readU32 = () => readBytes(4).readUInt32LE(0);
    const readF32 = () => readBytes(4).readFloatLE(0);
    const readF64 = () => readBytes(8).readDoubleLE(0);
    const readU64 = () => Number(readBytes(8).readBigUInt64LE(0));
    const readStr = () => {
      const len = readU32();
      if (len > 16777216) throw new Error('Corrupt string length in .lai');
      return readBytes(len).toString('utf8');
    };
    const readTensor = (expected) => {
      const count = readU64();
      const dtype = readU8();
      if (count !== expected) throw new Error(`Tensor size mismatch: expected ${expected}, got ${count}`);
      const arr = new Float32Array(expected);
      if (dtype === 0) {
        const raw = readBytes(expected * 4);
        for (let i = 0; i < expected; i++) arr[i] = raw.readFloatLE(i * 4);
      } else if (dtype === 1) {
        const raw = readBytes(expected * 2);
        for (let i = 0; i < expected; i++) arr[i] = f16ToFloat(raw.readUInt16LE(i * 2));
      } else {
        throw new Error(`Unsupported tensor dtype ${dtype}`);
      }
      return arr;
    };

    const magic = readBytes(4).toString('ascii');
    if (magic !== 'LAI1' && magic !== 'LAI2') throw new Error(`Invalid .lai magic '${magic}'`);
    const version = readU32();
    const flags = readU32();
    const precision = (flags & 1) ? 'f16' : 'f32';
    const name = readStr();
    const preset = readStr();
    let systemPrompt = '';
    if (magic === 'LAI2') {
      systemPrompt = readStr();
      readU64(); // created_unix_sec
      readF32(); // def_temp
      readU32(); // def_topk
      readF32(); // def_topp
      readF32(); // def_rep
    }
    const cfg = {
      vocab_size: readU32(),
      d_model: readU32(),
      n_layers: readU32(),
      n_heads: readU32(),
      d_ff: readU32(),
      max_seq_len: readU32(),
      rope_theta: readF32(),
      norm_eps: readF32(),
    };
    const metrics = {
      epochs_trained: readU64(),
      steps_trained: readU64(),
      dataset_rows: readU64(),
      total_params: readU64(),
      final_loss: readF64(),
      elapsed_sec: readF64(),
    };
    const vsz = readU32();
    const msz = readU32();
    if (vsz !== cfg.vocab_size) throw new Error('Vocab size mismatch');
    const idToBytes = [];
    for (let i = 0; i < vsz; i++) {
      const tlen = readU16();
      idToBytes.push(Buffer.from(readBytes(tlen)));
    }
    const mergeMap = new Map();
    for (let i = 0; i < msz; i++) {
      const left = readU32();
      const right = readU32();
      const mergedId = readU32();
      mergeMap.set(`${left}:${right}`, mergedId);
    }

    const tokEmb = readTensor(cfg.vocab_size * cfg.d_model);
    const rmsFinal = readTensor(cfg.d_model);
    const layers = [];
    for (let l = 0; l < cfg.n_layers; l++) {
      layers.push({
        rms_att: readTensor(cfg.d_model),
        wq: readTensor(cfg.d_model * cfg.d_model),
        wk: readTensor(cfg.d_model * cfg.d_model),
        wv: readTensor(cfg.d_model * cfg.d_model),
        wo: readTensor(cfg.d_model * cfg.d_model),
        rms_ffn: readTensor(cfg.d_model),
        w_gate: readTensor(cfg.d_ff * cfg.d_model),
        w_up: readTensor(cfg.d_ff * cfg.d_model),
        w_down: readTensor(cfg.d_model * cfg.d_ff),
      });
    }

    if (off + 8 > buf.length) throw new Error('Missing integrity checksum footer');
    const storedHash = buf.readBigUInt64LE(off);
    if (storedHash !== hash) throw new Error('Checksum mismatch (corrupted .lai file)');

    return new LaiJsModel({
      name, preset, version, precision, systemPrompt, cfg, metrics,
      idToBytes, mergeMap, tokEmb, rmsFinal, layers,
    });
  }

  constructor(data) {
    Object.assign(this, data);
    const hd = this.cfg.d_model / this.cfg.n_heads;
    const half = hd >> 1;
    this.ropeCos = new Float32Array(this.cfg.max_seq_len * half);
    this.ropeSin = new Float32Array(this.cfg.max_seq_len * half);
    for (let p = 0; p < this.cfg.max_seq_len; p++) {
      for (let i = 0; i < half; i++) {
        const freq = 1.0 / Math.pow(this.cfg.rope_theta, (2 * i) / hd);
        const angle = p * freq;
        this.ropeCos[p * half + i] = Math.cos(angle);
        this.ropeSin[p * half + i] = Math.sin(angle);
      }
    }
  }

  describe() {
    return `LityxModel{name="${this.name}", preset="${this.preset}", format="lai-v${this.version}", precision="${this.precision}", layers=${this.cfg.n_layers}, d_model=${this.cfg.d_model}, heads=${this.cfg.n_heads}, vocab=${this.cfg.vocab_size}, params=${this.metrics.total_params}, epochs=${this.metrics.epochs_trained}, loss=${this.metrics.final_loss.toFixed(4)}}`;
  }

  encode(text) {
    const raw = Buffer.from(String(text), 'utf8');
    const out = [];
    let pos = 0;
    while (pos < raw.length) {
      const start = pos;
      if (raw[pos] === 0x20) {
        pos++;
        while (pos < raw.length && raw[pos] !== 0x20 && raw[pos] !== 0x0a) pos++;
      } else if (raw[pos] === 0x0a) {
        pos++;
      } else {
        while (pos < raw.length && raw[pos] !== 0x20 && raw[pos] !== 0x0a) pos++;
      }
      const chunk = [];
      for (let k = start; k < pos; k++) chunk.push(6 + raw[k]);
      while (chunk.length >= 2 && this.mergeMap.size > 0) {
        let bestM = 0xffffffff;
        let bestI = -1;
        for (let i = 0; i + 1 < chunk.length; i++) {
          const m = this.mergeMap.get(`${chunk[i]}:${chunk[i + 1]}`);
          if (m !== undefined && m < bestM) {
            bestM = m;
            bestI = i;
          }
        }
        if (bestI < 0) break;
        chunk[bestI] = bestM;
        chunk.splice(bestI + 1, 1);
      }
      for (const t of chunk) out.push(t);
    }
    return out;
  }

  matmulNtRow(x, W, out, N, K) {
    for (let n = 0; n < N; n++) {
      const base = n * K;
      let acc = 0.0;
      for (let k = 0; k < K; k++) acc += x[k] * W[base + k];
      out[n] = acc;
    }
  }

  encodeConversationPrompt(history, maxCtxTokens) {
    const cleaned = [];
    for (const t of (Array.isArray(history) ? history : [])) {
      const content = String((t && t.content) || '').trim();
      const role = String((t && t.role) || 'user').trim().toLowerCase();
      if (content) cleaned.push({ role, content });
    }
    if (cleaned.length === 0) return [1, 3, 4];

    const turnBlocks = [];
    for (let i = 0; i < cleaned.length; i++) {
      const t = cleaned[i];
      const toks = this.encode(t.content);
      if (t.role === 'assistant' || t.role === 'bot' || t.role === 'model') {
        const blk = [4, ...toks];
        if (i + 1 < cleaned.length) blk.push(5); // TOK_SEP
        turnBlocks.push(blk);
      } else if (t.role === 'system') {
        turnBlocks.push([5, ...toks, 5]);
      } else {
        turnBlocks.push([3, ...toks]);
      }
    }

    const budget = Math.max(16, maxCtxTokens || Math.floor(this.cfg.max_seq_len / 2));
    const selectedRev = [];
    let used = 2; // BOS + trailing BOT
    for (let i = turnBlocks.length - 1; i >= 0; i--) {
      const sz = turnBlocks[i].length;
      if (used + sz <= budget || selectedRev.length === 0) {
        selectedRev.push(i);
        used += sz;
      } else {
        break;
      }
    }

    let seq = [1]; // BOS
    for (let ri = selectedRev.length - 1; ri >= 0; ri--) {
      seq.push(...turnBlocks[selectedRev[ri]]);
    }
    if (seq[seq.length - 1] !== 4) seq.push(4);
    if (seq.length > budget) {
      seq = [1, ...seq.slice(seq.length - (budget - 1))];
    }
    return seq;
  }

  generate(prompt, maxNewTokens = 128, temperature = 0.25, topK = 16, topP = 0.90, repeatPenalty = 1.12) {
    const pToks = this.encode(prompt);
    let ids = [1, 3, ...pToks, 4]; // BOS, USER, ..., BOT
    if (ids.length >= this.cfg.max_seq_len) ids = ids.slice(0, this.cfg.max_seq_len - 1);
    return this.generateFromIds(ids, maxNewTokens, temperature, topK, topP, repeatPenalty);
  }

  generateFromIds(promptIds, maxNewTokens = 128, temperature = 0.25, topK = 16, topP = 0.90, repeatPenalty = 1.12) {
    const D = this.cfg.d_model;
    const H = this.cfg.n_heads;
    const HD = D / H;
    const HALF = HD >> 1;
    const F = this.cfg.d_ff;
    const V = this.cfg.vocab_size;
    const attnScale = 1.0 / Math.sqrt(HD);

    let ids = Array.isArray(promptIds) ? promptIds.slice() : [1, 3, 4];
    if (ids.length >= this.cfg.max_seq_len) ids = ids.slice(0, this.cfg.max_seq_len - 1);

    const kCache = Array.from({ length: this.cfg.n_layers }, () => new Float32Array(this.cfg.max_seq_len * D));
    const vCache = Array.from({ length: this.cfg.n_layers }, () => new Float32Array(this.cfg.max_seq_len * D));
    const x = new Float32Array(D);
    const xb = new Float32Array(D);
    const q = new Float32Array(D);
    const k = new Float32Array(D);
    const v = new Float32Array(D);
    const ctx = new Float32Array(D);
    const attnOut = new Float32Array(D);
    const gate = new Float32Array(F);
    const up = new Float32Array(F);
    const ffnIn = new Float32Array(F);
    const ffnOut = new Float32Array(D);
    const scores = new Float32Array(this.cfg.max_seq_len);
    const logits = new Float32Array(V);

    const step = (tokId, pos) => {
      const tid = tokId < V ? tokId : 0;
      x.set(this.tokEmb.subarray(tid * D, tid * D + D));
      const cOff = pos * HALF;
      for (let l = 0; l < this.cfg.n_layers; l++) {
        const lw = this.layers[l];
        let sq = 0;
        for (let d = 0; d < D; d++) sq += x[d] * x[d];
        const inv1 = 1.0 / Math.sqrt(sq / D + this.cfg.norm_eps);
        for (let d = 0; d < D; d++) xb[d] = x[d] * inv1 * lw.rms_att[d];

        this.matmulNtRow(xb, lw.wq, q, D, D);
        this.matmulNtRow(xb, lw.wk, k, D, D);
        this.matmulNtRow(xb, lw.wv, v, D, D);

        for (let h = 0; h < H; h++) {
          const hOff = h * HD;
          for (let i = 0; i < HALF; i++) {
            const c = this.ropeCos[cOff + i];
            const s = this.ropeSin[cOff + i];
            const q0 = q[hOff + 2 * i], q1 = q[hOff + 2 * i + 1];
            q[hOff + 2 * i] = q0 * c - q1 * s;
            q[hOff + 2 * i + 1] = q0 * s + q1 * c;
            const k0 = k[hOff + 2 * i], k1 = k[hOff + 2 * i + 1];
            k[hOff + 2 * i] = k0 * c - k1 * s;
            k[hOff + 2 * i + 1] = k0 * s + k1 * c;
          }
        }

        kCache[l].set(k, pos * D);
        vCache[l].set(v, pos * D);
        ctx.fill(0);

        for (let h = 0; h < H; h++) {
          const hOff = h * HD;
          let maxS = -1e30;
          for (let sPos = 0; sPos <= pos; sPos++) {
            const kOff = sPos * D + hOff;
            let dot = 0;
            for (let d = 0; d < HD; d++) dot += q[hOff + d] * kCache[l][kOff + d];
            const sc = dot * attnScale;
            scores[sPos] = sc;
            if (sc > maxS) maxS = sc;
          }
          let sumE = 0;
          for (let sPos = 0; sPos <= pos; sPos++) {
            scores[sPos] = Math.exp(scores[sPos] - maxS);
            sumE += scores[sPos];
          }
          const invS = 1.0 / (sumE + 1e-12);
          for (let sPos = 0; sPos <= pos; sPos++) {
            const p = scores[sPos] * invS;
            const vOff = sPos * D + hOff;
            for (let d = 0; d < HD; d++) ctx[hOff + d] += p * vCache[l][vOff + d];
          }
        }

        this.matmulNtRow(ctx, lw.wo, attnOut, D, D);
        for (let d = 0; d < D; d++) x[d] += attnOut[d];

        let sq2 = 0;
        for (let d = 0; d < D; d++) sq2 += x[d] * x[d];
        const inv2 = 1.0 / Math.sqrt(sq2 / D + this.cfg.norm_eps);
        for (let d = 0; d < D; d++) xb[d] = x[d] * inv2 * lw.rms_ffn[d];

        this.matmulNtRow(xb, lw.w_gate, gate, F, D);
        this.matmulNtRow(xb, lw.w_up, up, F, D);
        for (let i = 0; i < F; i++) {
          const g = gate[i];
          const sig = 1.0 / (1.0 + Math.exp(-Math.max(-30, Math.min(30, g))));
          ffnIn[i] = g * sig * up[i];
        }
        this.matmulNtRow(ffnIn, lw.w_down, ffnOut, D, F);
        for (let d = 0; d < D; d++) x[d] += ffnOut[d];
      }

      let sqf = 0;
      for (let d = 0; d < D; d++) sqf += x[d] * x[d];
      const invf = 1.0 / Math.sqrt(sqf / D + this.cfg.norm_eps);
      for (let d = 0; d < D; d++) xb[d] = x[d] * invf * this.rmsFinal[d];
      this.matmulNtRow(xb, this.tokEmb, logits, V, D);
    };

    let pos = 0;
    for (const tid of ids) step(tid, pos++);

    const generated = [];
    const outChunks = [];
    const limit = Math.min(maxNewTokens, this.cfg.max_seq_len - pos);
    for (let sIdx = 0; sIdx < limit; sIdx++) {
      logits[0] = logits[1] = logits[3] = logits[4] = logits[5] = -1e9;
      if (repeatPenalty > 1.0) {
        for (const prev of generated) {
          logits[prev] = logits[prev] > 0 ? logits[prev] / repeatPenalty : logits[prev] * repeatPenalty;
        }
      }

      let nextId = 2;
      if (temperature <= 0.01) {
        let bestVal = -Infinity;
        for (let vIdx = 0; vIdx < V; vIdx++) {
          if (logits[vIdx] > bestVal) { bestVal = logits[vIdx]; nextId = vIdx; }
        }
      } else {
        const cand = new Array(V);
        for (let vIdx = 0; vIdx < V; vIdx++) cand[vIdx] = [logits[vIdx] / temperature, vIdx];
        cand.sort((a, b) => b[0] - a[0]);
        const k = Math.min(topK > 0 ? topK : V, V);
        cand.length = k;
        const maxL = cand[0][0];
        let sumE = 0;
        for (let i = 0; i < cand.length; i++) {
          cand[i][0] = Math.exp(cand[i][0] - maxL);
          sumE += cand[i][0];
        }
        for (let i = 0; i < cand.length; i++) cand[i][0] /= (sumE + 1e-12);
        let cum = 0;
        let cut = cand.length;
        for (let i = 0; i < cand.length; i++) {
          cum += cand[i][0];
          if (cum >= topP) { cut = i + 1; break; }
        }
        cand.length = cut;
        let renorm = 0;
        for (let i = 0; i < cand.length; i++) renorm += cand[i][0];
        const r = Math.random() * renorm;
        let acc = 0;
        nextId = cand[cand.length - 1][1];
        for (let i = 0; i < cand.length; i++) {
          acc += cand[i][0];
          if (r <= acc) { nextId = cand[i][1]; break; }
        }
      }

      if (nextId === 2 || nextId === 3) break;
      generated.push(nextId);
      if (nextId >= 6 && nextId < this.idToBytes.length) outChunks.push(this.idToBytes[nextId]);
      if (pos >= this.cfg.max_seq_len) break;
      step(nextId, pos++);
    }
    return Buffer.concat(outChunks).toString('utf8').trim();
  }

  generatePlannedStream(prompt, onThink, onStreamStart, onPiece, maxNewTokens = 128, temperature = 0.25, topK = 16, topP = 0.90, repeatPenalty = 1.12) {
    if (onThink) onThink('Baglam ve istem analiz ediliyor...');
    const stripped = String(prompt || '').trim().replace(/[.!?]+$/, '').trim();
    const folded = stripped
      .replace(/ç/g, 'c').replace(/Ç/g, 'C')
      .replace(/ğ/g, 'g').replace(/Ğ/g, 'G')
      .replace(/ı/g, 'i').replace(/İ/g, 'I')
      .replace(/ö/g, 'o').replace(/Ö/g, 'O')
      .replace(/ş/g, 's').replace(/Ş/g, 'S')
      .replace(/ü/g, 'u').replace(/Ü/g, 'U');
    const fillers = new Set(['nedir', 'nasil', 'neden', 'ne', 'ise', 'yarar', 'midir', 'mi', 'mu', 'bir', 'tur', 'hangi', 'onemlidir', 'onemi']);
    const words = folded.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    const core = words.filter((w) => !fillers.has(w)).join(' ');
    const perspectives = [...new Set([String(prompt || '').trim(), stripped.toLowerCase(), folded, core].filter(Boolean))];
    if (perspectives.length === 0) perspectives.push(String(prompt || ''));

    if (onThink) onThink('Coklu sinir agi dusunce dallari degerlendiriliyor...');
    const candidates = [];
    const temps = [0.02, Math.max(0.12, temperature)];
    for (let pi = 0; pi < perspectives.length; pi++) {
      for (const t of temps) {
        const txt = this.generate(perspectives[pi], maxNewTokens, t, topK, topP, repeatPenalty);
        if (!txt) continue;
        const rWords = txt.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
        let hits = 0;
        for (const pw of words) {
          if (pw.length < 3 || fillers.has(pw)) continue;
          if (rWords.some((rw) => rw === pw || rw.startsWith(pw))) hits++;
        }
        const score = hits * 2.0 + Math.min(1.5, txt.length / 50.0) - pi * 0.1;
        candidates.push({ txt, score });
      }
    }
    candidates.sort((a, b) => b.score - a.score);
    const bestText = candidates.length > 0 ? candidates[0].txt : this.generate(prompt, maxNewTokens, temperature, topK, topP, repeatPenalty);

    if (onStreamStart) onStreamStart();
    if (onPiece && bestText) {
      const wordsOut = bestText.split(/(\s+)/);
      for (const w of wordsOut) {
        if (w) onPiece(w);
      }
    }
    return bestText;
  }

  generateChatPlannedStream(history, prompt, onThink, onStreamStart, onPiece, maxNewTokens = 128, temperature = 0.25, topK = 16, topP = 0.90, repeatPenalty = 1.12) {
    const cleanHist = (Array.isArray(history) ? history : [])
      .map((t) => ({ role: String((t && t.role) || 'user'), content: String((t && t.content) || '').trim() }))
      .filter((t) => t.content.length > 0);
    const trimmedPrompt = String(prompt || '').trim();
    if (trimmedPrompt) {
      const last = cleanHist[cleanHist.length - 1];
      if (!last || last.role.toLowerCase() !== 'user' || last.content !== trimmedPrompt) {
        cleanHist.push({ role: 'user', content: trimmedPrompt });
      }
    }
    if (cleanHist.length <= 1) {
      return this.generatePlannedStream(trimmedPrompt, onThink, onStreamStart, onPiece, maxNewTokens, temperature, topK, topP, repeatPenalty);
    }

    if (onThink) onThink('Sohbet gecmisi ve mevcut istem analiz ediliyor...');
    const ctxBudget = Math.max(32, this.cfg.max_seq_len - Math.min(maxNewTokens, Math.floor(this.cfg.max_seq_len / 2)));
    const mtIds = this.encodeConversationPrompt(cleanHist, ctxBudget);
    const soloIds = [1, 3, ...this.encode(trimmedPrompt), 4];
    const idVariants = [mtIds, soloIds];

    if (onThink) onThink('Coklu sohbet baglami ve dusunce dallari karsilastiriliyor...');
    const fillers = new Set(['nedir', 'nasil', 'neden', 'ne', 'ise', 'yarar', 'midir', 'mi', 'mu', 'bir', 'tur', 'hangi', 'onemlidir', 'onemi']);
    const folded = trimmedPrompt
      .replace(/ç/g, 'c').replace(/Ç/g, 'C').replace(/ğ/g, 'g').replace(/Ğ/g, 'G')
      .replace(/ı/g, 'i').replace(/İ/g, 'I').replace(/ö/g, 'o').replace(/Ö/g, 'O')
      .replace(/ş/g, 's').replace(/Ş/g, 'S').replace(/ü/g, 'u').replace(/Ü/g, 'U');
    const words = folded.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

    const candidates = [];
    for (let vi = 0; vi < idVariants.length; vi++) {
      for (const t of [0.02, Math.max(0.14, temperature)]) {
        const txt = this.generateFromIds(idVariants[vi], maxNewTokens, t, topK, topP, repeatPenalty);
        if (!txt) continue;
        const rWords = txt.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
        let hits = 0;
        for (const pw of words) {
          if (pw.length < 3 || fillers.has(pw)) continue;
          if (rWords.some((rw) => rw === pw || rw.startsWith(pw))) hits++;
        }
        const mtBonus = (vi === 0 && hits > 0) ? 0.5 : 0;
        const score = hits * 2.0 + Math.min(1.5, txt.length / 50.0) + mtBonus;
        candidates.push({ txt, score });
      }
    }
    candidates.sort((a, b) => b.score - a.score);
    const bestText = candidates.length > 0 ? candidates[0].txt : this.generateFromIds(mtIds, maxNewTokens, temperature, topK, topP, repeatPenalty);

    if (onStreamStart) onStreamStart();
    if (onPiece && bestText) {
      for (const w of bestText.split(/(\s+)/)) {
        if (w) onPiece(w);
      }
    }
    return bestText;
  }
}

function executeModule(mod, baseDir) {
  const globalScope = new Map();
  const functions = new Map();
  const structs = new Map();
  const enums = new Map();
  const impls = new Map();
  const canvases = new Map();
  const aiModels = new Map();
  let nextAiId = 1;
  let nextCanvasId = 1;
  let randState = 0x853c49e6748fea9bn;
  const nextRandU64 = () => {
    randState = BigInt.asUintN(64, randState + 0x9e3779b97f4a7c15n);
    let z = randState;
    z = BigInt.asUintN(64, (z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n);
    z = BigInt.asUintN(64, (z ^ (z >> 27n)) * 0x94d049bb133111ebn);
    return BigInt.asUintN(64, z ^ (z >> 31n));
  };
  const hw = getHardwareProvider();

  const stdlib = {
    io: {
      print: (v) => process.stdout.write(String(v)),
      println: (v) => console.log(v),
      eprint: (v) => process.stderr.write(String(v)),
      print_int: (v) => console.log(Math.trunc(Number(v))),
      print_float: (v) => console.log(Number(v)),
      read_line: () => {
        try {
          const buf = Buffer.alloc(4096);
          const n = fs.readSync(0, buf, 0, 4096, null);
          return buf.toString('utf8', 0, n).replace(/\r?\n$/, '');
        } catch { return ''; }
      },
      flush: () => {},
    },
    math: {
      PI: Math.PI, E: Math.E, TAU: Math.PI * 2,
      abs: (x) => Math.abs(x), fabs: (x) => Math.abs(x),
      min: (a, b) => Math.min(a, b), max: (a, b) => Math.max(a, b),
      clamp: (x, lo, hi) => Math.max(lo, Math.min(hi, x)),
      fmin: (a, b) => Math.min(a, b), fmax: (a, b) => Math.max(a, b),
      fclamp: (x, lo, hi) => Math.max(lo, Math.min(hi, x)),
      sqrt: (x) => Math.sqrt(x), pow: (b, e) => Math.pow(b, e),
      sin: (x) => Math.sin(x), cos: (x) => Math.cos(x), tan: (x) => Math.tan(x),
      asin: (x) => Math.asin(x), acos: (x) => Math.acos(x), atan2: (y, x) => Math.atan2(y, x),
      floor: (x) => Math.floor(x), ceil: (x) => Math.ceil(x), round: (x) => Math.round(x),
      log: (x) => Math.log(x), log2: (x) => Math.log2(x), log10: (x) => Math.log10(x), exp: (x) => Math.exp(x),
    },
    time: {
      now_ms: () => Date.now(),
      now_ns: () => Number(process.hrtime.bigint()),
      sleep_ms: (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(ms)),
    },
    mem: {
      alloc: (bytes) => Buffer.alloc(Number(bytes)),
      alloc_aligned: (bytes) => Buffer.alloc(Number(bytes)),
      realloc: (buf, bytes) => {
        const next = Buffer.alloc(Number(bytes));
        if (Buffer.isBuffer(buf)) buf.copy(next, 0, 0, Math.min(buf.length, next.length));
        return next;
      },
      free: () => {},
      zero: (buf, len) => { if (Buffer.isBuffer(buf)) buf.fill(0, 0, Number(len)); },
      copy: (dst, src, len) => { if (Buffer.isBuffer(dst) && Buffer.isBuffer(src)) src.copy(dst, 0, 0, Number(len)); },
    },
    sys: {
      rdtsc: () => Number(process.hrtime.bigint() & 0xFFFFFFFFFFFFFn),
      cpu_pause: () => {},
      cpu_halt: () => {},
      cli: () => {},
      sti: () => {},
    },
    hw,
    os: {
      name: () => os.type(),
      arch: () => os.arch(),
      hostname: () => os.hostname(),
      arg_count: () => Math.max(0, process.argv.length - 4),
      arg: (idx) => process.argv[4 + Number(idx)] || '',
      exit: (c) => process.exit(Number(c) || 0),
      env_get: (k) => process.env[String(k)] || '',
      exec: (cmd) => {
        try {
          cp.execSync(String(cmd), { stdio: 'inherit', cwd: baseDir });
          return 0;
        } catch (err) {
          return typeof err.status === 'number' ? err.status : 1;
        }
      },
      exec_output: (cmd) => {
        try {
          return cp.execSync(String(cmd), { encoding: 'utf8', cwd: baseDir });
        } catch (err) {
          return (err.stdout || '').toString();
        }
      },
    },
    fs: {
      exists: (p) => fs.existsSync(path.resolve(baseDir, String(p))),
      write_text: (p, d) => { fs.writeFileSync(path.resolve(baseDir, String(p)), String(d), 'utf8'); return true; },
      write_bytes: (p, buf, len) => {
        const data = Buffer.isBuffer(buf) ? buf.subarray(0, Number(len)) : Buffer.from(String(buf));
        fs.writeFileSync(path.resolve(baseDir, String(p)), data);
        return true;
      },
      read_text: (p) => fs.readFileSync(path.resolve(baseDir, String(p)), 'utf8'),
      mkdir: (p) => { fs.mkdirSync(path.resolve(baseDir, String(p)), { recursive: true }); return true; },
      remove: (p) => { fs.unlinkSync(path.resolve(baseDir, String(p))); return true; },
      file_size: (p) => fs.statSync(path.resolve(baseDir, String(p))).size,
    },
    str: {
      len: (s) => Buffer.byteLength(String(s), 'utf8'),
      is_empty: (s) => String(s).length === 0,
      eq: (a, b) => String(a) === String(b),
      concat: (a, b) => String(a) + String(b),
      contains: (h, n) => String(h).includes(String(n)),
      starts_with: (s, p) => String(s).startsWith(String(p)),
      ends_with: (s, x) => String(s).endsWith(String(x)),
      index_of: (h, n) => String(h).indexOf(String(n)),
      slice: (s, a, b) => String(s).slice(Number(a), Number(b)),
      to_upper: (s) => String(s).toUpperCase(),
      to_lower: (s) => String(s).toLowerCase(),
      trim: (s) => String(s).trim(),
      from_int: (v) => String(Math.trunc(Number(v))),
      from_float: (v) => String(Number(v)),
      to_int: (s) => { const n = parseInt(String(s), 10); return Number.isNaN(n) ? 0 : n; },
      to_float: (s) => { const n = parseFloat(String(s)); return Number.isNaN(n) ? 0.0 : n; },
    },
    rand: {
      seed: (s) => { const v = BigInt(Math.trunc(Number(s))); randState = v !== 0n ? v : 0x853c49e6748fea9bn; },
      next_u64: () => Number(nextRandU64() & 0x1FFFFFFFFFFFFFn),
      range_i64: (lo, hi) => {
        const minV = Math.trunc(Number(lo)), maxV = Math.trunc(Number(hi));
        if (maxV <= minV) return minV;
        return minV + Number(nextRandU64() % BigInt(maxV - minV));
      },
      next_f64: () => Number(nextRandU64() >> 11n) / 9007199254740992.0,
    },
    gfx: {
      create: (w, h) => {
        const id = nextCanvasId++;
        const width = Number(w), height = Number(h);
        if (width <= 0 || height <= 0) return { __struct: 'Canvas', id: 0, width: 0, height: 0 };
        canvases.set(id, { width, height, rgba: Buffer.alloc(width * height * 4, 0) });
        return { __struct: 'Canvas', id, width, height };
      },
      clear: (c, r, g, b, a) => {
        const cv = canvases.get(c.id);
        if (!cv) return;
        for (let i = 0; i < cv.rgba.length; i += 4) {
          cv.rgba[i] = r & 255; cv.rgba[i + 1] = g & 255; cv.rgba[i + 2] = b & 255; cv.rgba[i + 3] = a & 255;
        }
      },
      set_pixel: (c, x, y, r, g, b, a) => {
        const cv = canvases.get(c.id);
        if (!cv) return;
        const px = x | 0, py = y | 0;
        if (px < 0 || py < 0 || px >= cv.width || py >= cv.height) return;
        const idx = (py * cv.width + px) * 4;
        cv.rgba[idx] = r & 255; cv.rgba[idx + 1] = g & 255; cv.rgba[idx + 2] = b & 255; cv.rgba[idx + 3] = a & 255;
      },
      get_pixel: (c, x, y) => {
        const cv = canvases.get(c.id);
        if (!cv) return 0;
        const px = x | 0, py = y | 0;
        if (px < 0 || py < 0 || px >= cv.width || py >= cv.height) return 0;
        const idx = (py * cv.width + px) * 4;
        return ((cv.rgba[idx] << 24) | (cv.rgba[idx + 1] << 16) | (cv.rgba[idx + 2] << 8) | cv.rgba[idx + 3]) >>> 0;
      },
      fill_rect: (c, x, y, w, h, r, g, b, a) => {
        for (let py = y | 0; py < (y | 0) + (h | 0); py++) {
          for (let px = x | 0; px < (x | 0) + (w | 0); px++) {
            stdlib.gfx.set_pixel(c, px, py, r, g, b, a);
          }
        }
      },
      draw_line: (c, x0, y0, x1, y1, r, g, b, a) => {
        let px0 = x0 | 0, py0 = y0 | 0, px1 = x1 | 0, py1 = y1 | 0;
        const dx = Math.abs(px1 - px0), sx = px0 < px1 ? 1 : -1;
        const dy = -Math.abs(py1 - py0), sy = py0 < py1 ? 1 : -1;
        let err = dx + dy;
        while (true) {
          stdlib.gfx.set_pixel(c, px0, py0, r, g, b, a);
          if (px0 === px1 && py0 === py1) break;
          const e2 = 2 * err;
          if (e2 >= dy) { err += dy; px0 += sx; }
          if (e2 <= dx) { err += dx; py0 += sy; }
        }
      },
      draw_circle: (c, cx, cy, rad, r, g, b, a) => {
        const cr = rad | 0, ccx = cx | 0, ccy = cy | 0;
        for (let dy = -cr; dy <= cr; dy++) {
          for (let dx = -cr; dx <= cr; dx++) {
            if (dx * dx + dy * dy <= cr * cr) stdlib.gfx.set_pixel(c, ccx + dx, ccy + dy, r, g, b, a);
          }
        }
      },
      save_png: (c, outPath) => {
        const cv = canvases.get(c.id);
        if (!cv || cv.width === 0 || cv.height === 0) return false;
        const abs = path.resolve(baseDir, String(outPath));
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, encodePng(cv.width, cv.height, cv.rgba));
        return true;
      },
      destroy: (c) => { canvases.delete(c.id); },
    },
    ai: {
      create: (name) => {
        const id = nextAiId++;
        aiModels.set(id, { name: String(name || 'lityx-ai'), preset: 'auto', epochs: 0, precision: 'f32', system: '', laiPath: null, jsModel: null });
        return { __struct: 'AiModel', id };
      },
      create_sized: (name, preset) => {
        const id = nextAiId++;
        aiModels.set(id, { name: String(name || 'lityx-ai'), preset: String(preset || 'auto'), epochs: 0, precision: 'f32', system: '', laiPath: null, jsModel: null });
        return { __struct: 'AiModel', id };
      },
      set_epochs: (m, epochs) => {
        const state = aiModels.get(m.id);
        if (state) state.epochs = Math.max(0, Math.trunc(Number(epochs)));
      },
      set_precision: (m, prec) => {
        const state = aiModels.get(m.id);
        if (state) state.precision = String(prec).toLowerCase() === 'f16' ? 'f16' : 'f32';
      },
      set_system: (m, sys) => {
        const state = aiModels.get(m.id);
        if (state) state.system = String(sys || '');
      },
      train: (m, datasetPath, outLaiPath) => {
        const state = aiModels.get(m.id);
        if (!state) return false;
        const absDataset = path.resolve(baseDir, String(datasetPath));
        const absOut = path.resolve(baseDir, String(outLaiPath));
        if (!fs.existsSync(absDataset)) {
          console.error(`error: dataset file not found: ${absDataset}`);
          return false;
        }
        const bin = ensureNativeAiBinary(baseDir, true);
        const args = [
          'train',
          '--dataset', absDataset,
          '--out', absOut,
          '--name', state.name,
          '--size', state.preset,
          '--precision', state.precision,
        ];
        if (state.system) args.push('--system', state.system);
        if (state.epochs > 0) args.push('--epochs', String(state.epochs));
        const res = cp.spawnSync(bin, args, { stdio: 'inherit', cwd: baseDir });
        if (res.status === 0) {
          state.laiPath = absOut;
          state.jsModel = null;
          return true;
        }
        return false;
      },
      train_file: (datasetPath, outLaiPath) => {
        const absDataset = path.resolve(baseDir, String(datasetPath));
        const absOut = path.resolve(baseDir, String(outLaiPath));
        if (!fs.existsSync(absDataset)) {
          console.error(`error: dataset file not found: ${absDataset}`);
          return false;
        }
        const bin = ensureNativeAiBinary(baseDir, true);
        const res = cp.spawnSync(bin, ['train', '--dataset', absDataset, '--out', absOut], { stdio: 'inherit', cwd: baseDir });
        return res.status === 0;
      },
      load: (laiPath) => {
        const absLai = path.resolve(baseDir, String(laiPath));
        if (!fs.existsSync(absLai)) {
          throw new Error(`Model file not found: ${absLai}`);
        }
        const id = nextAiId++;
        aiModels.set(id, { name: path.basename(absLai, '.lai'), preset: 'auto', epochs: 0, precision: 'f32', system: '', laiPath: absLai, jsModel: null });
        return { __struct: 'AiModel', id };
      },
      ask: (m, prompt) => stdlib.ai.ask_opts(m, prompt, 128, 0.25),
      ask_opts: (m, prompt, maxTokens, temp) => {
        const state = aiModels.get(m.id);
        if (!state || !state.laiPath) return '';
        const bin = ensureNativeAiBinary(baseDir, false);
        if (bin) {
          const res = cp.spawnSync(bin, [
            'ask', '--model', state.laiPath, '--prompt', String(prompt),
            '--max-tokens', String(Math.max(1, Math.trunc(Number(maxTokens) || 128))),
            '--temp', String(Math.max(0, Math.min(2, Number(temp) ?? 0.25))),
          ], { encoding: 'utf8', cwd: baseDir });
          if (res.status === 0) return (res.stdout || '').trim();
        }
        if (!state.jsModel) state.jsModel = LaiJsModel.load(state.laiPath);
        return state.jsModel.generate(String(prompt), Number(maxTokens) || 128, Number(temp) ?? 0.25);
      },
      info: (m) => {
        const state = aiModels.get(m.id);
        if (!state || !state.laiPath) return '';
        const bin = ensureNativeAiBinary(baseDir, false);
        if (bin) {
          const res = cp.spawnSync(bin, ['info', '--model', state.laiPath], { encoding: 'utf8', cwd: baseDir });
          if (res.status === 0) return (res.stdout || '').trim();
        }
        if (!state.jsModel) state.jsModel = LaiJsModel.load(state.laiPath);
        return state.jsModel.describe();
      },
      free: (m) => { aiModels.delete(m.id); },
    },
  };

  globalScope.set('print', stdlib.io.print);
  globalScope.set('println', stdlib.io.println);
  globalScope.set('eprint', stdlib.io.eprint);

  for (const imp of mod.imports) {
    const joined = imp.path.join('.');
    const ns = imp.alias || imp.path[imp.path.length - 1];
    if (joined.startsWith('std.')) {
      const modName = joined.slice(4);
      const lib = stdlib[modName];
      if (lib) {
        if (imp.symbols) {
          for (const sym of imp.symbols) if (sym in lib) globalScope.set(sym, lib[sym]);
        } else {
          globalScope.set(ns, lib);
        }
      }
    }
  }

  const lookup = (env, name) => {
    for (let i = env.length - 1; i >= 0; i--) {
      if (env[i].has(name)) return env[i].get(name);
    }
    throw new Error(`E0208: Undefined identifier '${name}'`);
  };
  const assignVar = (env, name, val) => {
    for (let i = env.length - 1; i >= 0; i--) {
      if (env[i].has(name)) { env[i].set(name, val); return; }
    }
    throw new Error(`E0208: Undefined variable '${name}'`);
  };

  const applyAssign = (cur, op, rhs) => {
    switch (op) {
      case '=': return rhs;
      case '+=': return cur + rhs;
      case '-=': return cur - rhs;
      case '*=': return cur * rhs;
      case '/=': return (Number.isInteger(cur) && Number.isInteger(rhs)) ? Math.trunc(cur / rhs) : cur / rhs;
      case '%=': return cur % rhs;
      case '&=': return cur & rhs;
      case '|=': return cur | rhs;
      case '^=': return cur ^ rhs;
      case '<<=': return cur << rhs;
      case '>>=': return cur >> rhs;
      default: return rhs;
    }
  };

  const callFunc = (fnNode, args) => {
    const local = new Map();
    fnNode.params.forEach((p, idx) => local.set(p.name, args[idx]));
    try {
      evalBlock(fnNode.body, [globalScope, local]);
    } catch (sig) {
      if (sig instanceof ReturnSignal) return sig.value;
      throw sig;
    }
    return undefined;
  };

  const evalBlock = (block, env) => {
    const scope = new Map();
    const nextEnv = env.slice();
    nextEnv.push(scope);
    let defers = null;
    for (let i = 0; i < block.stmts.length; i++) {
      const s = block.stmts[i];
      if (s.kind === 'Defer') {
        if (!defers) defers = [];
        defers.push(s.stmt);
        continue;
      }
      if (defers) {
        try {
          evalStmt(s, nextEnv);
        } catch (err) {
          for (let j = defers.length - 1; j >= 0; j--) evalStmt(defers[j], nextEnv);
          throw err;
        }
      } else {
        evalStmt(s, nextEnv);
      }
    }
    if (defers) {
      for (let j = defers.length - 1; j >= 0; j--) evalStmt(defers[j], nextEnv);
    }
  };

  const evalStmt = (s, env) => {
    const scope = env[env.length - 1];
    switch (s.kind) {
      case 'Let': scope.set(s.name, evalExpr(s.init, env)); return;
      case 'Assign': {
        const rhs = evalExpr(s.value, env);
        if (s.target.kind === 'Ident') {
          const cur = s.op === '=' ? 0 : lookup(env, s.target.name);
          assignVar(env, s.target.name, applyAssign(cur, s.op, rhs));
        } else if (s.target.kind === 'Field') {
          const obj = evalExpr(s.target.object, env);
          obj[s.target.field] = applyAssign(obj[s.target.field], s.op, rhs);
        } else if (s.target.kind === 'Index') {
          const arr = evalExpr(s.target.object, env);
          const idx = evalExpr(s.target.index, env);
          arr[idx] = applyAssign(arr[idx], s.op, rhs);
        }
        return;
      }
      case 'Expr': evalExpr(s.expr, env); return;
      case 'Return': throw new ReturnSignal(s.val ? evalExpr(s.val, env) : undefined);
      case 'If': {
        if (evalExpr(s.cond, env)) evalBlock(s.thenBlock, env);
        else if (s.elseBlock) evalBlock(s.elseBlock, env);
        return;
      }
      case 'While': {
        while (evalExpr(s.cond, env)) {
          try { evalBlock(s.body, env); }
          catch (sig) {
            if (sig instanceof BreakSignal) break;
            if (sig instanceof ContinueSignal) continue;
            throw sig;
          }
        }
        return;
      }
      case 'For': {
        const iter = evalExpr(s.iterable, env);
        for (const v of iter) {
          const loopScope = new Map([[s.varName, v]]);
          try { evalBlock(s.body, [...env, loopScope]); }
          catch (sig) {
            if (sig instanceof BreakSignal) break;
            if (sig instanceof ContinueSignal) continue;
            throw sig;
          }
        }
        return;
      }
      case 'Loop': {
        while (true) {
          try { evalBlock(s.body, env); }
          catch (sig) {
            if (sig instanceof BreakSignal) break;
            if (sig instanceof ContinueSignal) continue;
            throw sig;
          }
        }
        return;
      }
      case 'Match': {
        const val = evalExpr(s.scrutinee, env);
        for (const arm of s.arms) {
          if (arm.pattern === null || evalExpr(arm.pattern, env) === val) {
            if (arm.body.kind === 'Block') evalBlock(arm.body, env);
            else evalStmt(arm.body, env);
            break;
          }
        }
        return;
      }
      case 'Block': evalBlock(s, env); return;
      case 'Unsafe': evalBlock(s.body, env); return;
      case 'Asm': return;
      case 'Break': throw new BreakSignal();
      case 'Continue': throw new ContinueSignal();
    }
  };

  const evalExpr = (e, env) => {
    switch (e.kind) {
      case 'Int': case 'Float': case 'Bool': case 'Char': case 'Str': return e.value;
      case 'Null': return null;
      case 'Ident': return lookup(env, e.name);
      case 'Path': {
        const joined = e.segments.join('::');
        if (enums.has(e.segments[0])) {
          const v = enums.get(e.segments[0]).get(e.segments[1]);
          if (v !== undefined) return v;
        }
        if (joined === 'Instant::now') {
          return { __struct: 'Instant', nanos: Number(process.hrtime.bigint()) };
        }
        throw new Error(`E0208: Undefined path '${joined}'`);
      }
      case 'ArrayInit': return e.elems.map((el) => evalExpr(el, env));
      case 'ArrayRepeat': {
        const val = evalExpr(e.value, env);
        return Array.from({ length: e.count }, () => val);
      }
      case 'StructInit': {
        const obj = { __struct: e.name };
        for (const [k, v] of Object.entries(e.fields)) obj[k] = evalExpr(v, env);
        return obj;
      }
      case 'Range': {
        const a = evalExpr(e.start, env), b = evalExpr(e.end, env);
        const arr = [];
        for (let i = a; e.inclusive ? i <= b : i < b; i++) arr.push(i);
        return arr;
      }
      case 'Cast': return evalExpr(e.expr, env);
      case 'SizeOf': return computeTypeMetrics(e.ty, structs).size;
      case 'AlignOf': return computeTypeMetrics(e.ty, structs).align;
      case 'Unary': {
        if (e.op === '&' || e.op === '&mut') return evalExpr(e.operand, env);
        const v = evalExpr(e.operand, env);
        if (e.op === '-') return -v;
        if (e.op === 'not' || e.op === '!') return !v;
        if (e.op === '~') return ~v;
        return v;
      }
      case 'Binary': {
        if (e.op === 'and' || e.op === '&&') return Boolean(evalExpr(e.left, env) && evalExpr(e.right, env));
        if (e.op === 'or' || e.op === '||') return Boolean(evalExpr(e.left, env) || evalExpr(e.right, env));
        const l = evalExpr(e.left, env), r = evalExpr(e.right, env);
        switch (e.op) {
          case '+': return l + r;
          case '-': return l - r;
          case '*': return l * r;
          case '/': return (Number.isInteger(l) && Number.isInteger(r)) ? Math.trunc(l / r) : l / r;
          case '%': return l % r;
          case '==': return l === r;
          case '!=': return l !== r;
          case '<': return l < r;
          case '<=': return l <= r;
          case '>': return l > r;
          case '>=': return l >= r;
          case '&': return l & r;
          case '|': return l | r;
          case '^': return l ^ r;
          case '<<': return l << r;
          case '>>': return l >> r;
        }
      }
      case 'Field': {
        const obj = evalExpr(e.object, env);
        return obj[e.field];
      }
      case 'Index': return evalExpr(e.object, env)[evalExpr(e.index, env)];
      case 'Call': {
        const args = e.args.map((a) => evalExpr(a, env));
        if (e.callee.kind === 'Path') {
          const joined = e.callee.segments.join('::');
          if (joined === 'Instant::now') {
            return { __struct: 'Instant', nanos: Number(process.hrtime.bigint()) };
          }
          if (e.callee.segments.length === 2 && impls.has(e.callee.segments[0])) {
            const m = impls.get(e.callee.segments[0]).get(e.callee.segments[1]);
            if (m) return callFunc(m, args);
          }
        }
        if (e.callee.kind === 'Field') {
          const obj = evalExpr(e.callee.object, env);
          if (obj && obj.__struct === 'Instant') {
            if (e.callee.field === 'elapsed_ns') return Number(process.hrtime.bigint()) - obj.nanos;
            if (e.callee.field === 'elapsed_ms') return (Number(process.hrtime.bigint()) - obj.nanos) / 1e6;
          }
          if (obj && obj.__struct && impls.has(obj.__struct)) {
            const m = impls.get(obj.__struct).get(e.callee.field);
            if (m) return callFunc(m, [obj, ...args]);
          }
          const fn = obj && obj[e.callee.field];
          if (typeof fn === 'function') return fn(...args);
          throw new Error(`E0215: Method '${e.callee.field}' not found`);
        }
        const fn = evalExpr(e.callee, env);
        if (typeof fn === 'function') return fn(...args);
        if (fn && fn.kind === 'Func') return callFunc(fn, args);
        throw new Error('E0216: Target is not callable');
      }
    }
  };

  const topStmts = [];
  for (const item of mod.items) {
    if (item.kind === 'Func') {
      functions.set(item.name, item);
      globalScope.set(item.name, item);
    } else if (item.kind === 'Struct' || item.kind === 'Union') {
      structs.set(item.name, item);
    } else if (item.kind === 'Enum') {
      const m = new Map();
      item.variants.forEach((v, idx) => m.set(v.name, idx));
      enums.set(item.name, m);
    } else if (item.kind === 'Impl') {
      if (!impls.has(item.target)) impls.set(item.target, new Map());
      for (const m of item.methods) impls.get(item.target).set(m.name, m);
    } else if (item.kind === 'Const') {
      globalScope.set(item.name, evalExpr(item.value, [globalScope]));
    } else if (item.kind !== 'TypeAlias' && item.kind !== 'ExternFunc') {
      topStmts.push(item);
    }
  }

  for (const s of topStmts) evalStmt(s, [globalScope]);

  if (functions.has('main')) {
    const code = callFunc(functions.get('main'), []);
    if (typeof code === 'number' && code !== 0) process.exit(code);
  }
}

function findLityxProjectRoot(filePath) {
  let dir = path.dirname(filePath);
  while (true) {
    if (fs.existsSync(path.join(dir, 'lityx.toml'))) {
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

function validatePackagePath(mod, absFile) {
  const stem = path.basename(absFile, path.extname(absFile));
  const actual = mod.package;
  const projectRoot = findLityxProjectRoot(absFile);

  if (projectRoot) {
    const rel = path.relative(projectRoot, absFile);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
      const noExt = rel.slice(0, -path.extname(rel).length);
      const expected = noExt.split(path.sep).filter(Boolean);
      if (actual.join('.') !== expected.join('.')) {
        throw new Error(
          `E0212: Package '${actual.join('.')}' does not match file path '${rel}'. Expected 'package ${expected.join('.')}'.`
        );
      }
      return;
    }
  }

  const dirParts = path.dirname(absFile).split(path.sep).filter(Boolean);
  const fullSuffixCandidate = [...dirParts, stem];
  if (actual.length === 0 || actual[actual.length - 1] !== stem) {
    throw new Error(
      `E0212: Package '${actual.join('.')}' must end with file name '${stem}'. Expected 'package ${stem}'.`
    );
  }
  if (actual.length > fullSuffixCandidate.length) {
    throw new Error(
      `E0212: Package '${actual.join('.')}' has more path segments than directory depth. Expected 'package ${stem}'.`
    );
  }
  const offset = fullSuffixCandidate.length - actual.length;
  for (let i = 0; i < actual.length; i++) {
    if (actual[i] !== fullSuffixCandidate[offset + i]) {
      const matchedTrailing = dirParts.slice(Math.max(0, dirParts.length - (actual.length - 1)));
      const suggestion = [...matchedTrailing, stem].join('.');
      throw new Error(
        `E0212: Package '${actual.join('.')}' does not match folder structure. Expected 'package ${suggestion}' or 'package ${stem}'.`
      );
    }
  }
}

function mapLlvmType(ty) {
  if (!ty || ty.kind === 'Void') return 'void';
  if (ty.kind === 'Pointer') return 'ptr';
  if (ty.kind === 'Slice') return '%lityx.str';
  if (ty.kind === 'Array') return `[${ty.size} x ${mapLlvmType(ty.inner)}]`;
  if (ty.kind === 'Named') {
    switch (ty.name) {
      case 'i8': case 'u8': case 'byte': return 'i8';
      case 'i16': case 'u16': return 'i16';
      case 'i32': case 'u32': case 'char': return 'i32';
      case 'i64': case 'u64': case 'isize': case 'usize': return 'i64';
      case 'f32': return 'float';
      case 'f64': return 'double';
      case 'bool': return 'i1';
      case 'str': return '%lityx.str';
      default: return `%${ty.name}`;
    }
  }
  return 'i64';
}

function emitBasicLlvmIr(mod) {
  const pkg = mod.package.join('.');
  const lines = [
    `; ModuleID = '${pkg}'`,
    `source_filename = "${pkg}.lx"`,
    '',
    '%lityx.str = type { ptr, i64 }',
  ];
  for (const item of mod.items) {
    if (item.kind === 'Struct') {
      const packed = (item.attrs || []).some((a) => a.name === 'packed');
      const ftys = item.fields.map((f) => mapLlvmType(f.ty)).join(', ');
      lines.push(`%${item.name} = type ${packed ? `<{ ${ftys} }>` : `{ ${ftys} }`}`);
    }
  }
  lines.push('');
  lines.push('declare void @lityx_rt_println_slice(%lityx.str)');
  lines.push('declare void @lityx_rt_print_i64(i64)');
  lines.push('declare void @lityx_rt_print_f64(double)');
  lines.push('');

  let hasMain = false;
  for (const item of mod.items) {
    if (item.kind === 'Func') {
      if (item.name === 'main') hasMain = true;
      const ret = mapLlvmType(item.ret);
      const params = item.params.map((p) => `${mapLlvmType(p.ty)} %${p.name}`).join(', ');
      lines.push(`define ${ret} @${item.name}(${params}) {`);
      lines.push('entry:');
      lines.push(ret === 'void' ? '  ret void' : ret === 'double' ? '  ret double 0.0' : `  ret ${ret} 0`);
      lines.push('}');
      lines.push('');
    }
  }
  if (!hasMain) {
    lines.push('define i32 @main() {');
    lines.push('entry:');
    lines.push('  ret i32 0');
    lines.push('}');
  }
  return lines.join('\n') + '\n';
}

// ============================================================================
// 6. ENTRYPOINT
// ============================================================================
function fmtBytesShort(bytes) {
  if (bytes >= 1073741824) return `${(bytes / 1073741824).toFixed(2)} GB`;
  if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(2)} KB`;
  return `${bytes} B`;
}

function findDesktopAppBrowser() {
  const platform = process.platform;
  if (platform === 'win32') {
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    const pfx86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const local = process.env.LOCALAPPDATA || '';
    const candidates = [
      path.join(pfx86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      local ? path.join(local, 'Microsoft', 'Edge', 'Application', 'msedge.exe') : '',
      path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(pfx86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      local ? path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe') : '',
      path.join(pf, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
      local ? path.join(local, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe') : '',
    ].filter(Boolean);
    for (const p of candidates) {
      if (fs.existsSync(p)) return { bin: p, mode: 'chromium-app' };
    }
    for (const exe of ['msedge.exe', 'chrome.exe', 'brave.exe']) {
      const w = cp.spawnSync('where', [exe], { encoding: 'utf8' });
      if (w.status === 0 && (w.stdout || '').trim()) {
        return { bin: w.stdout.trim().split(/\r?\n/)[0], mode: 'chromium-app' };
      }
    }
    return { bin: null, mode: 'shell' };
  }

  if (platform === 'darwin') {
    const macCandidates = [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    ];
    for (const p of macCandidates) {
      if (fs.existsSync(p)) return { bin: p, mode: 'chromium-app' };
    }
    return { bin: null, mode: 'shell' };
  }

  for (const cmd of ['google-chrome', 'chromium', 'chromium-browser', 'microsoft-edge', 'brave-browser']) {
    const whichRes = cp.spawnSync('which', [cmd], { encoding: 'utf8' });
    if (whichRes.status === 0 && (whichRes.stdout || '').trim()) {
      return { bin: whichRes.stdout.trim().split(/\r?\n/)[0], mode: 'chromium-app' };
    }
  }
  return { bin: null, mode: 'shell' };
}

async function launchLaiStudio(absModel, options = {}) {
  const fsize = fs.statSync(absModel).size;
  const modelFileName = path.basename(absModel);
  const aiBin = ensureNativeAiBinary(path.dirname(absModel), false);

  let backendLabel = 'Native C++ Engine';
  let worker = null;
  let jsModel = null;
  let meta = null;
  let activeStream = null;
  let askQueue = Promise.resolve();

  const startWorker = () => new Promise((resolve, reject) => {
    const child = cp.spawn(aiBin, ['worker', '--model', absModel], {
      stdio: ['pipe', 'pipe', 'pipe'],
      cwd: process.cwd(),
    });
    let buf = '';
    let settled = false;
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      buf += chunk;
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).replace(/\r$/, '');
        buf = buf.slice(idx + 1);
        if (!settled) {
          settled = true;
          if (line.startsWith('READY\t')) {
            const parts = line.split('\t');
            resolve({
              child,
              info: {
                name: parts[1] || path.basename(absModel, '.lai'),
                nLayers: Number(parts[2] || 0),
                dModel: Number(parts[3] || 0),
                nHeads: Number(parts[4] || 0),
                vocab: Number(parts[5] || 0),
                params: Number(parts[6] || 0),
                fmtVer: parts[7] || '2',
                precision: parts[8] || 'f32',
                loss: parts[9] || '0.0',
                epochs: parts[10] || '0',
              },
            });
          } else {
            const msg = line.startsWith('ERR\t') ? Buffer.from(line.slice(4), 'base64').toString('utf8') : line;
            reject(new Error(msg || 'Worker failed to start'));
          }
        } else if (activeStream) {
          if (line.startsWith('THINK\t')) {
            const phase = Buffer.from(line.slice(6), 'base64').toString('utf8');
            activeStream.onThink(phase);
          } else if (line === 'STREAM_START') {
            activeStream.onStart();
          } else if (line.startsWith('TOK\t')) {
            const piece = Buffer.from(line.slice(4), 'base64').toString('utf8');
            activeStream.onToken(piece);
          } else if (line.startsWith('DONE\t')) {
            const s = activeStream;
            activeStream = null;
            s.onDone(Number(line.slice(5) || 0));
          } else if (line.startsWith('ERR\t')) {
            const s = activeStream;
            activeStream = null;
            s.onError(new Error(Buffer.from(line.slice(4), 'base64').toString('utf8')));
          } else if (line.startsWith('OK\t')) {
            const s = activeStream;
            activeStream = null;
            s.onDoneText(Buffer.from(line.slice(3), 'base64').toString('utf8'));
          }
        }
      }
    });
    child.on('error', (err) => {
      if (!settled) { settled = true; reject(err); }
      else if (activeStream) { const s = activeStream; activeStream = null; s.onError(err); }
    });
    child.on('exit', (code) => {
      if (!settled) { settled = true; reject(new Error(`Worker exited (${code})`)); }
      else if (activeStream) { const s = activeStream; activeStream = null; s.onError(new Error(`Worker exited (${code})`)); }
    });
  });

  if (aiBin) {
    try {
      const started = await startWorker();
      worker = started.child;
      meta = started.info;
    } catch {
      worker = null;
    }
  }

  if (!worker) {
    backendLabel = 'Pure-JS Lityx Engine';
    jsModel = LaiJsModel.load(absModel);
    meta = {
      name: jsModel.name,
      nLayers: jsModel.cfg.n_layers,
      dModel: jsModel.cfg.d_model,
      nHeads: jsModel.cfg.n_heads,
      vocab: jsModel.cfg.vocab_size,
      params: jsModel.metrics.total_params,
      fmtVer: String(jsModel.version),
      precision: jsModel.precision,
      loss: jsModel.metrics.final_loss.toFixed(4),
      epochs: String(jsModel.metrics.epochs_trained),
    };
  }

  // Persistent chat history store scoped to this .lai model path
  const storeDir = path.join(os.homedir(), '.lityx');
  const storeFile = path.join(storeDir, 'lai_studio_history.json');
  const modelKey = absModel.toLowerCase();

  const loadChats = () => {
    try {
      if (!fs.existsSync(storeFile)) return [];
      const raw = JSON.parse(fs.readFileSync(storeFile, 'utf8'));
      return Array.isArray(raw[modelKey]) ? raw[modelKey] : [];
    } catch {
      return [];
    }
  };

  const saveChats = (chats) => {
    try {
      fs.mkdirSync(storeDir, { recursive: true });
      let all = {};
      if (fs.existsSync(storeFile)) {
        try { all = JSON.parse(fs.readFileSync(storeFile, 'utf8')) || {}; } catch { all = {}; }
      }
      all[modelKey] = Array.isArray(chats) ? chats.slice(0, 100) : [];
      fs.writeFileSync(storeFile, JSON.stringify(all, null, 2), 'utf8');
    } catch {}
  };

  const studioHtmlPath = path.join(__dirname, 'lai-studio.html');
  if (!fs.existsSync(studioHtmlPath)) {
    throw new Error(`LAI Studio UI asset not found: ${studioHtmlPath}`);
  }
  const studioHtml = fs.readFileSync(studioHtmlPath, 'utf8');
  const authToken = crypto.randomBytes(16).toString('hex');

  const sseClients = new Set();
  let seenUiConnection = false;
  let lastHeartbeatAt = Date.now();
  let shuttingDown = false;
  let appChild = null;
  let tempProfileDir = null;

  const shutdownAll = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    for (const res of sseClients) {
      try { res.end(); } catch {}
    }
    sseClients.clear();
    if (worker) {
      try { worker.stdin.write('QUIT\n'); worker.stdin.end(); } catch {}
      setTimeout(() => { try { worker.kill(); } catch {} }, 250);
    }
    if (tempProfileDir) {
      setTimeout(() => {
        try { fs.rmSync(tempProfileDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); } catch {}
      }, 350);
    }
    try { server.close(); } catch {}
    setTimeout(() => process.exit(0), 300);
  };

  const readJsonBody = (req) => new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (c) => {
      body += c;
      if (body.length > 4 * 1024 * 1024) reject(new Error('Body too large'));
    });
    req.on('end', () => {
      try { resolve(body ? JSON.parse(body) : {}); }
      catch { resolve({}); }
    });
    req.on('error', reject);
  });

  const streamPlannedAsk = (prompt, history, callbacks) => {
    const cleanHistory = Array.isArray(history)
      ? history
          .filter((m) => m && typeof m.content === 'string' && m.content.trim().length > 0)
          .slice(-8)
          .map((m) => ({ role: String(m.role || 'user'), content: String(m.content).trim() }))
      : [];
    const task = async () => {
      if (worker) {
        await new Promise((resolve, reject) => {
          activeStream = {
            onThink: callbacks.onThink,
            onStart: callbacks.onStart,
            onToken: callbacks.onToken,
            onDone: (ms) => { callbacks.onDone(ms); resolve(); },
            onDoneText: (txt) => { callbacks.onStart(); if (txt) callbacks.onToken(txt); callbacks.onDone(0); resolve(); },
            onError: (err) => reject(err),
          };
          if (cleanHistory.length > 0) {
            const payload = JSON.stringify({ prompt, history: cleanHistory });
            const b64 = Buffer.from(payload, 'utf8').toString('base64');
            worker.stdin.write(`STREAM_CHAT\t${b64}\t0.25\t16\t128\n`);
          } else {
            const b64 = Buffer.from(prompt, 'utf8').toString('base64');
            worker.stdin.write(`STREAM_PLAN\t${b64}\t0.25\t16\t128\n`);
          }
        });
      } else {
        const t0 = Date.now();
        jsModel.generateChatPlannedStream(
          cleanHistory,
          prompt,
          callbacks.onThink,
          callbacks.onStart,
          callbacks.onToken,
          128, 0.25, 16, 0.90, 1.12
        );
        callbacks.onDone(Date.now() - t0);
      }
    };
    const next = askQueue.then(task, task);
    askQueue = next.catch(() => {});
    return next;
  };

  const server = http.createServer(async (req, res) => {
    const parsedUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const reqToken = parsedUrl.searchParams.get('token');
    if (reqToken !== authToken) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }

    if (req.method === 'GET' && parsedUrl.pathname === '/') {
      seenUiConnection = true;
      lastHeartbeatAt = Date.now();
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(studioHtml);
      return;
    }

    if (req.method === 'GET' && parsedUrl.pathname === '/api/meta') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({
        fileName: modelFileName,
        modelPath: absModel,
        fileSize: fmtBytesShort(fsize),
        backendLabel,
        ...meta,
      }));
      return;
    }

    if (req.method === 'GET' && parsedUrl.pathname === '/api/chats') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ chats: loadChats() }));
      return;
    }

    if (req.method === 'POST' && parsedUrl.pathname === '/api/chats') {
      const body = await readJsonBody(req);
      saveChats(body.chats);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (req.method === 'GET' && parsedUrl.pathname === '/api/events') {
      seenUiConnection = true;
      lastHeartbeatAt = Date.now();
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
      });
      res.write('event: ready\ndata: {}\n\n');
      sseClients.add(res);
      req.on('close', () => {
        sseClients.delete(res);
      });
      return;
    }

    if (req.method === 'POST' && parsedUrl.pathname === '/api/heartbeat') {
      seenUiConnection = true;
      lastHeartbeatAt = Date.now();
      res.writeHead(204);
      res.end();
      return;
    }

    if (req.method === 'POST' && parsedUrl.pathname === '/api/shutdown') {
      res.writeHead(204);
      res.end();
      shutdownAll();
      return;
    }

    if (req.method === 'POST' && parsedUrl.pathname === '/api/chat') {
      seenUiConnection = true;
      lastHeartbeatAt = Date.now();
      const body = await readJsonBody(req);
      const prompt = String(body.prompt || '').trim();
      const history = Array.isArray(body.history) ? body.history : [];
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
      });

      const sendEvent = (ev, obj) => {
        if (!res.writableEnded) {
          res.write(`event: ${ev}\ndata: ${JSON.stringify(obj)}\n\n`);
        }
      };

      if (!prompt) {
        sendEvent('error', { message: 'Boş mesaj gönderilemez.' });
        res.end();
        return;
      }

      try {
        await streamPlannedAsk(prompt, history, {
          onThink: (phase) => sendEvent('think', { phase }),
          onStart: () => sendEvent('start', {}),
          onToken: (piece) => sendEvent('token', { piece }),
          onDone: (ms) => sendEvent('done', { ms }),
        });
      } catch (err) {
        sendEvent('error', { message: err && err.message ? err.message : 'Model hatası' });
      }
      if (!res.writableEnded) res.end();
      return;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const appUrl = `http://127.0.0.1:${port}/?token=${authToken}`;

  console.log(`LAI Studio baslatildi (${modelFileName} | ${backendLabel}) -> ${appUrl}`);

  if (!options.noLaunch) {
    const browser = findDesktopAppBrowser();
    if (browser.mode === 'chromium-app' && browser.bin) {
      tempProfileDir = path.join(os.tmpdir(), `lityx-lai-studio-${process.pid}-${Date.now()}`);
      try { fs.mkdirSync(tempProfileDir, { recursive: true }); } catch {}
      const spawnedAt = Date.now();
      appChild = cp.spawn(
        browser.bin,
        [
          `--app=${appUrl}`,
          `--user-data-dir=${tempProfileDir}`,
          '--window-size=1220,820',
          '--no-first-run',
          '--no-default-browser-check',
          '--disable-extensions',
        ],
        { stdio: 'ignore', detached: false }
      );
      appChild.on('exit', () => {
        const aliveMs = Date.now() - spawnedAt;
        if (seenUiConnection || aliveMs > 1500) {
          shutdownAll();
        }
      });
    } else if (process.platform === 'win32') {
      cp.spawn('cmd', ['/c', 'start', '', appUrl], { stdio: 'ignore', detached: true }).unref();
    } else if (process.platform === 'darwin') {
      cp.spawn('open', [appUrl], { stdio: 'ignore', detached: true }).unref();
    } else if (process.env.DISPLAY || process.env.WAYLAND_DISPLAY) {
      cp.spawn('xdg-open', [appUrl], { stdio: 'ignore', detached: true }).unref();
    }
  }

  // Watchdog: once UI has connected, shut down model if window is closed without beacon
  const watchdog = setInterval(() => {
    if (shuttingDown) {
      clearInterval(watchdog);
      return;
    }
    if (seenUiConnection && sseClients.size === 0 && (Date.now() - lastHeartbeatAt) > 4500) {
      clearInterval(watchdog);
      shutdownAll();
    }
  }, 1000);
  if (watchdog.unref) watchdog.unref();

  process.on('SIGINT', shutdownAll);
  process.on('SIGTERM', shutdownAll);
}

function main() {
  const invokedAs = process.argv[2] === 'lx' ? 'lx' : 'lityx';
  const args = process.argv.slice(3);

  if (args.length === 0 || ['help', '--help', '-h'].includes(args[0])) {
    printHelp(invokedAs);
    return;
  }

  const sub = args[0];
  if (sub === 'version' || sub === '--version' || sub === '-v') {
    console.log(`Lityx ${VERSION} (Rust/C++ LLVM Architecture + Native C++ AI Engine)`);
    return;
  }

  if (sub === 'runai') {
    const positional = [];
    let noLaunch = false;
    for (let i = 1; i < args.length; i++) {
      if (args[i] === '--no-launch') noLaunch = true;
      else positional.push(args[i]);
    }
    const modelArg = positional[0];
    if (!modelArg) {
      console.error(`error: missing <model.lai>\nUsage: ${invokedAs} runai <model.lai>`);
      process.exit(1);
    }
    if (!modelArg.endsWith('.lai')) {
      console.error(`error: Lityx AI models must use the '.lai' extension: ${modelArg}`);
      process.exit(1);
    }
    const absModel = path.resolve(process.cwd(), modelArg);
    if (!fs.existsSync(absModel)) {
      console.error(`error: model file not found: ${modelArg}`);
      process.exit(1);
    }
    launchLaiStudio(absModel, { noLaunch }).catch((err) => {
      console.error(`error: ${err.message}`);
      process.exit(1);
    });
    return;
  }

  const fileArg = args[1];
  if (!fileArg) {
    console.error(`error: missing <file.lx>\nUsage: ${invokedAs} ${sub} <file.lx>`);
    process.exit(1);
  }
  if (!fileArg.endsWith('.lx')) {
    console.error(`error: Lityx source files must use the '.lx' extension: ${fileArg}`);
    process.exit(1);
  }

  const absFile = path.resolve(process.cwd(), fileArg);
  if (!fs.existsSync(absFile)) {
    console.error(`error: file not found: ${fileArg}`);
    process.exit(1);
  }

  // Delegate to native Rust+LLVM binary if already built in workspace
  const root = findLityxProjectRoot(absFile) || process.cwd();
  const nativeCandidates = [
    path.join(root, 'target', 'release', process.platform === 'win32' ? `${invokedAs}.exe` : invokedAs),
    path.join(root, 'target', 'debug', process.platform === 'win32' ? `${invokedAs}.exe` : invokedAs),
  ];
  for (const bin of nativeCandidates) {
    if (fs.existsSync(bin)) {
      const res = cp.spawnSync(bin, args, { stdio: 'inherit' });
      process.exit(res.status ?? 0);
    }
  }

  try {
    const src = fs.readFileSync(absFile, 'utf8');
    const tokens = tokenize(src);
    if (sub === 'tokens') {
      for (const t of tokens) console.log(`${t.type} '${t.value}' (${t.line}:${t.col})`);
      return;
    }
    const mod = new Parser(tokens).parseModule();
    if (sub === 'ast') {
      console.log(JSON.stringify(mod, null, 2));
      return;
    }
    const diags = checkModule(mod, absFile);
    if (diags.length > 0) {
      for (const d of diags) {
        console.error(`error[${d.code}] (${d.line}:${d.col}): ${d.message}`);
      }
      process.exit(1);
    }
    if (sub === 'check') {
      console.log(`ok: '${fileArg}' passed syntax, semantic, and package checks`);
      return;
    }
    if (sub === 'emit-ir') {
      process.stdout.write(emitBasicLlvmIr(mod));
      return;
    }
    if (sub === 'run') {
      executeModule(mod, path.dirname(absFile));
      return;
    }
    if (sub === 'build') {
      console.error('note: native AOT binary emission requires Rust + LLVM 16+ (`cargo build --release --workspace`). Use `lityx run` for immediate execution.');
      process.exit(1);
    }
    console.error(`error: unknown command '${sub}'`);
    printHelp(invokedAs);
    process.exit(1);
  } catch (err) {
    console.error(`error: ${err.message}`);
    process.exit(1);
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  VERSION,
  KEYWORDS,
  PRIMITIVES,
  STDLIB_DOCS,
  tokenize,
  Parser,
  validatePackagePath,
  checkModule,
  executeModule,
  emitBasicLlvmIr,
};
