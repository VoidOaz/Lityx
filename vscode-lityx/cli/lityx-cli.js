'use strict';

const fs = require('fs');
const path = require('path');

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
    unix_ms: { sig: 'func unix_ms() -> i64', doc: 'Current Unix epoch timestamp in milliseconds.' },
    unix_sec: { sig: 'func unix_sec() -> i64', doc: 'Current Unix epoch timestamp in seconds.' },
    format_iso: { sig: 'func format_iso(ms?: i64) -> str', doc: 'Format timestamp as ISO-8601 UTC string.' },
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
    append_text: { sig: 'func append_text(path: str, data: str) -> bool', doc: 'Append UTF-8 text to a file.' },
    write_bytes: { sig: 'func write_bytes(path: str, ptr: *u8, len: usize) -> bool', doc: 'Write raw bytes to a file.' },
    read_text: { sig: 'func read_text(path: str) -> str', doc: 'Read entire file contents as text.' },
    read_lines: { sig: 'func read_lines(path: str) -> []str', doc: 'Read file split into lines.' },
    mkdir: { sig: 'func mkdir(path: str) -> bool', doc: 'Create directory and any missing parent directories.' },
    remove: { sig: 'func remove(path: str) -> bool', doc: 'Delete a file.' },
    file_size: { sig: 'func file_size(path: str) -> u64', doc: 'Return file size in bytes.' },
    list_dir: { sig: 'func list_dir(path: str) -> []str', doc: 'List file and directory names in a directory.' },
    is_dir: { sig: 'func is_dir(path: str) -> bool', doc: 'Return true if path is a directory.' },
    copy_file: { sig: 'func copy_file(src: str, dst: str) -> bool', doc: 'Copy a file from src to dst.' },
  },
  'std.gfx': {
    Canvas: { sig: 'struct Canvas { id: u64, width: u32, height: u32 }', doc: 'RGBA pixel canvas handle.' },
    create: { sig: 'func create(width: u32, height: u32) -> Canvas', doc: 'Allocate a new RGBA pixel canvas.' },
    clear: { sig: 'func clear(c: Canvas, r: u8, g: u8, b: u8, a?: u8) -> void', doc: 'Fill canvas with an RGBA color.' },
    set_pixel: { sig: 'func set_pixel(c: Canvas, x: i32, y: i32, r: u8, g: u8, b: u8, a?: u8) -> void', doc: 'Set a single pixel at (x, y).' },
    get_pixel: { sig: 'func get_pixel(c: Canvas, x: i32, y: i32) -> u32', doc: 'Read packed RGBA pixel (0xRRGGBBAA) at (x, y).' },
    fill_rect: { sig: 'func fill_rect(c: Canvas, x: i32, y: i32, w: i32, h: i32, r: u8, g: u8, b: u8, a?: u8) -> void', doc: 'Fill a rectangle.' },
    draw_rect: { sig: 'func draw_rect(c: Canvas, x: i32, y: i32, w: i32, h: i32, r: u8, g: u8, b: u8, a?: u8) -> void', doc: 'Draw a rectangle outline.' },
    draw_line: { sig: 'func draw_line(c: Canvas, x0: i32, y0: i32, x1: i32, y1: i32, r: u8, g: u8, b: u8, a?: u8) -> void', doc: 'Draw a line via Bresenham.' },
    draw_circle: { sig: 'func draw_circle(c: Canvas, cx: i32, cy: i32, radius: i32, r: u8, g: u8, b: u8, a?: u8) -> void', doc: 'Draw a filled circle.' },
    draw_circle_outline: { sig: 'func draw_circle_outline(c: Canvas, cx: i32, cy: i32, radius: i32, r: u8, g: u8, b: u8, a?: u8) -> void', doc: 'Draw a circle outline.' },
    fill_triangle: { sig: 'func fill_triangle(c: Canvas, x0: i32, y0: i32, x1: i32, y1: i32, x2: i32, y2: i32, r: u8, g: u8, b: u8, a?: u8) -> void', doc: 'Draw a filled triangle.' },
    blit: { sig: 'func blit(dst: Canvas, src: Canvas, dx: i32, dy: i32) -> void', doc: 'Alpha-composite sprite Canvas onto dst.' },
    blit_region: { sig: 'func blit_region(dst: Canvas, src: Canvas, sx: i32, sy: i32, sw: i32, sh: i32, dx: i32, dy: i32) -> void', doc: 'Blit a rectangular tile region from sprite sheet.' },
    draw_text: { sig: 'func draw_text(c: Canvas, x: i32, y: i32, text: str, r: u8, g: u8, b: u8, a?: u8, scale?: i32) -> void', doc: 'Render crisp 5x7 bitmap text onto Canvas.' },
    to_ansi: { sig: 'func to_ansi(c: Canvas) -> str', doc: 'Render Canvas as 24-bit ANSI half-block terminal string.' },
    save_png: { sig: 'func save_png(c: Canvas, path: str) -> bool', doc: 'Encode canvas and save as PNG.' },
    destroy: { sig: 'func destroy(c: Canvas) -> void', doc: 'Free canvas pixel buffer.' },
  },
  'std.game': {
    Window: { sig: 'struct Window { id: u64, width: u32, height: u32 }', doc: '2D game window and framebuffer.' },
    Vec2: { sig: 'struct Vec2 { x: f64, y: f64 }', doc: '2D floating-point vector.' },
    Rect: { sig: 'struct Rect { x: f64, y: f64, w: f64, h: f64 }', doc: 'Axis-aligned 2D rectangle.' },
    create_window: { sig: 'func create_window(title: str, width: i32, height: i32, target_fps?: i32) -> Window', doc: 'Create a 2D game window with target FPS.' },
    open_live: { sig: 'func open_live(win: Window, port?: i32) -> str', doc: 'Open a live browser HTML5 canvas viewer for the game window and return its URL.' },
    is_open: { sig: 'func is_open(win: Window) -> bool', doc: 'Return true while the window is open.' },
    close: { sig: 'func close(win: Window) -> void', doc: 'Close the game window and release its framebuffer.' },
    clear: { sig: 'func clear(win: Window, r: u8, g: u8, b: u8, a?: u8) -> void', doc: 'Clear window framebuffer.' },
    fill_rect: { sig: 'func fill_rect(win: Window, x: i32, y: i32, w: i32, h: i32, r: u8, g: u8, b: u8, a?: u8) -> void', doc: 'Draw a filled rectangle.' },
    draw_rect: { sig: 'func draw_rect(win: Window, x: i32, y: i32, w: i32, h: i32, r: u8, g: u8, b: u8, a?: u8) -> void', doc: 'Draw a rectangle outline.' },
    draw_circle: { sig: 'func draw_circle(win: Window, cx: i32, cy: i32, rad: i32, r: u8, g: u8, b: u8, a?: u8) -> void', doc: 'Draw a filled circle.' },
    draw_circle_outline: { sig: 'func draw_circle_outline(win: Window, cx: i32, cy: i32, rad: i32, r: u8, g: u8, b: u8, a?: u8) -> void', doc: 'Draw a circle outline.' },
    draw_line: { sig: 'func draw_line(win: Window, x0: i32, y0: i32, x1: i32, y1: i32, r: u8, g: u8, b: u8, a?: u8) -> void', doc: 'Draw a line.' },
    fill_triangle: { sig: 'func fill_triangle(win: Window, x0: i32, y0: i32, x1: i32, y1: i32, x2: i32, y2: i32, r: u8, g: u8, b: u8, a?: u8) -> void', doc: 'Draw a filled triangle.' },
    draw_text: { sig: 'func draw_text(win: Window, x: i32, y: i32, text: str, r: u8, g: u8, b: u8, a?: u8, scale?: i32) -> void', doc: 'Draw bitmap text on the window.' },
    blit: { sig: 'func blit(win: Window, sprite: Canvas, x: i32, y: i32) -> void', doc: 'Draw a sprite Canvas onto the window.' },
    blit_region: { sig: 'func blit_region(win: Window, sprite: Canvas, sx: i32, sy: i32, sw: i32, sh: i32, dx: i32, dy: i32) -> void', doc: 'Draw a sprite-sheet region onto the window.' },
    present: { sig: 'func present(win: Window) -> void', doc: 'Present frame, poll input, and pace frame loop.' },
    fps: { sig: 'func fps(win: Window) -> f64', doc: 'Measured frames per second.' },
    dt: { sig: 'func dt(win: Window) -> f64', doc: 'Delta time in seconds since last frame.' },
    key_down: { sig: 'func key_down(win: Window, key: str) -> bool', doc: 'Check if key is currently pressed.' },
    inject_key: { sig: 'func inject_key(win: Window, key: str, down: bool) -> void', doc: 'Set simulated key state for testing.' },
    mouse_x: { sig: 'func mouse_x(win: Window) -> i64', doc: 'Current mouse X coordinate.' },
    mouse_y: { sig: 'func mouse_y(win: Window) -> i64', doc: 'Current mouse Y coordinate.' },
    mouse_down: { sig: 'func mouse_down(win: Window) -> bool', doc: 'Check if mouse button is pressed.' },
    save_frame: { sig: 'func save_frame(win: Window, path: str) -> bool', doc: 'Save current frame to PNG.' },
    render_ansi: { sig: 'func render_ansi(win: Window) -> str', doc: 'Render frame as ANSI terminal string.' },
    aabb_overlap: { sig: 'func aabb_overlap(x1: f64, y1: f64, w1: f64, h1: f64, x2: f64, y2: f64, w2: f64, h2: f64) -> bool', doc: 'Test axis-aligned bounding box collision.' },
    circle_overlap: { sig: 'func circle_overlap(x1: f64, y1: f64, r1: f64, x2: f64, y2: f64, r2: f64) -> bool', doc: 'Test circle-circle collision.' },
    point_in_rect: { sig: 'func point_in_rect(px: f64, py: f64, rx: f64, ry: f64, rw: f64, rh: f64) -> bool', doc: 'Test whether point lies inside rectangle.' },
    lerp: { sig: 'func lerp(a: f64, b: f64, t: f64) -> f64', doc: 'Linear interpolation.' },
    clamp_f: { sig: 'func clamp_f(x: f64, lo: f64, hi: f64) -> f64', doc: 'Clamp float to [lo, hi].' },
    dist: { sig: 'func dist(x1: f64, y1: f64, x2: f64, y2: f64) -> f64', doc: 'Euclidean distance between two points.' },
  },
  'std.net': {
    tcp_listen: { sig: 'func tcp_listen(host: str, port: i32) -> i64', doc: 'Bind and listen for incoming TCP connections.' },
    tcp_accept: { sig: 'func tcp_accept(server: i64, timeout_ms?: i32) -> i64', doc: 'Accept incoming TCP client socket.' },
    tcp_connect: { sig: 'func tcp_connect(host: str, port: i32, timeout_ms?: i32) -> i64', doc: 'Connect to remote TCP host:port.' },
    tcp_send: { sig: 'func tcp_send(sock: i64, data: str) -> i64', doc: 'Send raw UTF-8 text over TCP socket.' },
    tcp_recv: { sig: 'func tcp_recv(sock: i64, max_bytes?: i32, timeout_ms?: i32) -> str', doc: 'Receive available raw text from TCP socket.' },
    tcp_send_msg: { sig: 'func tcp_send_msg(sock: i64, msg: str) -> bool', doc: 'Send a 4-byte length-framed message over TCP.' },
    tcp_recv_msg: { sig: 'func tcp_recv_msg(sock: i64, timeout_ms?: i32) -> str', doc: 'Receive a complete length-framed message over TCP.' },
    tcp_close: { sig: 'func tcp_close(id: i64) -> bool', doc: 'Close a TCP server or client socket.' },
    port: { sig: 'func port(server_id: i64) -> i32', doc: 'Get bound port number of a TCP/UDP listener.' },
    udp_bind: { sig: 'func udp_bind(host: str, port: i32) -> i64', doc: 'Bind a UDP socket.' },
    udp_send: { sig: 'func udp_send(sock: i64, host: str, port: i32, data: str) -> i64', doc: 'Send a UDP datagram.' },
    udp_recv: { sig: 'func udp_recv(sock: i64, timeout_ms?: i32) -> str', doc: 'Receive a UDP datagram.' },
    udp_last_peer: { sig: 'func udp_last_peer() -> str', doc: 'IP:port of last received UDP peer.' },
    udp_close: { sig: 'func udp_close(sock: i64) -> bool', doc: 'Close UDP socket.' },
    http_get: { sig: 'func http_get(url: str) -> str', doc: 'Perform an HTTP/HTTPS GET request.' },
    http_post: { sig: 'func http_post(url: str, body: str, content_type?: str) -> str', doc: 'Perform an HTTP/HTTPS POST request.' },
    http_status: { sig: 'func http_status() -> i32', doc: 'HTTP status code from last request.' },
    resolve: { sig: 'func resolve(hostname: str) -> str', doc: 'Resolve DNS hostname to IP address.' },
    local_ip: { sig: 'func local_ip() -> str', doc: 'Get primary local IPv4 address.' },
    ping_tcp: { sig: 'func ping_tcp(host: str, port: i32, timeout_ms?: i32) -> f64', doc: 'Measure TCP handshake RTT in ms (-1 on failure).' },
  },
  'std.remote': {
    serve: { sig: 'func serve(host: str, port: i32, secret: str) -> i64', doc: 'Start an HMAC-SHA256 authenticated remote RPC server (secret >= 8 chars).' },
    port: { sig: 'func port(srv: i64) -> i32', doc: 'Get bound TCP port of remote server.' },
    allow_action: { sig: 'func allow_action(srv: i64, name: str, handler: any) -> bool', doc: 'Register an allowlisted Lityx handler function for remote RPC action.' },
    allow_command: { sig: 'func allow_command(srv: i64, alias: str, exe_path: str) -> bool', doc: 'Allowlist a non-shell executable alias for remote execution.' },
    set_file_root: { sig: 'func set_file_root(srv: i64, root_dir: str) -> bool', doc: 'Set sandboxed root directory for remote file transfers.' },
    poll: { sig: 'func poll(srv: i64, timeout_ms?: i32) -> i64', doc: 'Verify and dispatch pending authenticated remote requests.' },
    stop: { sig: 'func stop(srv: i64) -> bool', doc: 'Stop remote server.' },
    connect: { sig: 'func connect(host: str, port: i32, secret: str, timeout_ms?: i32) -> any', doc: 'Connect to an authenticated remote server.' },
    ping: { sig: 'func ping(conn: any) -> bool', doc: 'Signed authenticated health ping.' },
    sys_info: { sig: 'func sys_info(conn: any) -> str', doc: 'Fetch signed system metadata JSON from remote host.' },
    call: { sig: 'func call(conn: any, action: str, payload?: str) -> str', doc: 'Invoke an allowlisted remote action.' },
    exec: { sig: 'func exec(conn: any, alias: str, args?: str) -> str', doc: 'Run an allowlisted remote command without shell expansion.' },
    send_file: { sig: 'func send_file(conn: any, local_path: str, remote_rel_path: str) -> bool', doc: 'Upload file into remote sandbox root.' },
    recv_file: { sig: 'func recv_file(conn: any, remote_rel_path: str, local_path: str) -> bool', doc: 'Download file from remote sandbox root.' },
    last_ok: { sig: 'func last_ok() -> bool', doc: 'Whether the previous remote call succeeded.' },
    last_error: { sig: 'func last_error() -> str', doc: 'Error message from the previous remote call, if any.' },
    close: { sig: 'func close(conn: any) -> void', doc: 'Close remote client connection.' },
  },
  'std.json': {
    parse: { sig: 'func parse(text: str) -> any', doc: 'Parse JSON string.' },
    stringify: { sig: 'func stringify(val: any) -> str', doc: 'Serialize value to compact JSON.' },
    pretty: { sig: 'func pretty(val: any) -> str', doc: 'Serialize value to formatted JSON.' },
    get: { sig: 'func get(obj: any, key: str) -> any', doc: 'Get field from JSON object.' },
    has: { sig: 'func has(obj: any, key: str) -> bool', doc: 'Check if JSON object contains key.' },
    set: { sig: 'func set(obj: any, key: str, val: any) -> any', doc: 'Set field on JSON object.' },
    keys: { sig: 'func keys(obj: any) -> []str', doc: 'List keys of JSON object.' },
  },
  'std.map': {
    create: { sig: 'func create() -> any', doc: 'Create an empty string-keyed map.' },
    set: { sig: 'func set(m: any, key: str, val: any) -> any', doc: 'Insert or update key in map.' },
    get: { sig: 'func get(m: any, key: str, default_val?: any) -> any', doc: 'Get value for key or default_val.' },
    has: { sig: 'func has(m: any, key: str) -> bool', doc: 'Return true if key exists.' },
    remove: { sig: 'func remove(m: any, key: str) -> bool', doc: 'Delete key from map.' },
    keys: { sig: 'func keys(m: any) -> []str', doc: 'List all keys.' },
    values: { sig: 'func values(m: any) -> []any', doc: 'List all values.' },
    len: { sig: 'func len(m: any) -> i64', doc: 'Number of entries in map.' },
    clear: { sig: 'func clear(m: any) -> void', doc: 'Remove all entries from map.' },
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
    replace: { sig: 'func replace(s: str, from: str, to: str) -> str', doc: 'Replace all occurrences of from with to.' },
    split: { sig: 'func split(s: str, sep: str) -> []str', doc: 'Split string by separator.' },
    join: { sig: 'func join(parts: []str, sep: str) -> str', doc: 'Join array elements with separator.' },
    repeat: { sig: 'func repeat(s: str, count: i64) -> str', doc: 'Repeat string count times.' },
    pad_left: { sig: 'func pad_left(s: str, width: i64, ch?: str) -> str', doc: 'Pad string on left to width.' },
    char_at: { sig: 'func char_at(s: str, idx: i64) -> str', doc: 'Return character at index.' },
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
    set_precision: { sig: 'func set_precision(m: AiModel, precision: str) -> void', doc: 'Set saved .lai tensor precision ("f32", "f16", or "q8").' },
    set_system: { sig: 'func set_system(m: AiModel, system_prompt: str) -> void', doc: 'Set system instruction stored in .lai metadata.' },
    train: { sig: 'func train(m: AiModel, dataset_path: str, out_lai_path: str) -> bool', doc: 'Train the model from a .json or .jsonl dataset and write a .lai file with live ETA.' },
    train_file: { sig: 'func train_file(dataset_path: str, out_lai_path: str) -> bool', doc: 'One-line auto-configured training from .json/.jsonl to .lai.' },
    load: { sig: 'func load(lai_path: str) -> AiModel', doc: 'Load a trained .lai neural model from disk.' },
    ask: { sig: 'func ask(m: AiModel, prompt: str) -> str', doc: 'Generate a response locally from the trained neural model.' },
    ask_opts: { sig: 'func ask_opts(m: AiModel, prompt: str, max_tokens: i64, temperature: f64) -> str', doc: 'Generate a response with custom max_tokens and sampling temperature.' },
    info: { sig: 'func info(m: AiModel) -> str', doc: 'Return architecture and training metadata for the model.' },
    enable: { sig: 'func enable(m: AiModel, pack: str) -> bool', doc: 'Attach a built-in LAI knowledge pack (e.g. std:aimath) to this model.' },
    deep: { sig: 'func deep(m: AiModel, pack: str) -> bool', doc: 'Enable full deep curriculum for a built-in LAI knowledge pack on this model.' },
    free: { sig: 'func free(m: AiModel) -> void', doc: 'Release model memory.' },
  },
  'std.trainer': {
    enable: { sig: 'func enable(pack: AiPack) -> bool', doc: 'Enable standard built-in training data from an imported AI knowledge pack.' },
    deep: { sig: 'func deep(pack: AiPack) -> bool', doc: 'Enable deep extended curriculum training data from an imported AI knowledge pack.' },
    train: { sig: 'func train(dataset_path?: str, out_lai_path?: str) -> bool', doc: 'Train the .lai model combining your dataset with all enabled knowledge packs.' },
    set_name: { sig: 'func set_name(name: str) -> void', doc: 'Set the output model name.' },
    set_preset: { sig: 'func set_preset(preset: str) -> void', doc: 'Set size preset ("auto", "nano", "micro", "small", "medium", "large", "xl").' },
    set_epochs: { sig: 'func set_epochs(epochs: i64) -> void', doc: 'Set maximum epochs (0 = auto-search).' },
    set_precision: { sig: 'func set_precision(precision: str) -> void', doc: 'Set saved .lai tensor precision ("f32", "f16", or "q8").' },
    set_system: { sig: 'func set_system(system_prompt: str) -> void', doc: 'Set system instruction stored in .lai metadata.' },
    ask: { sig: 'func ask(prompt: str) -> str', doc: 'Ask the model trained or loaded via trainer.' },
    ask_opts: { sig: 'func ask_opts(prompt: str, max_tokens: i64, temperature: f64) -> str', doc: 'Ask with custom max_tokens and temperature.' },
    load: { sig: 'func load(lai_path: str) -> bool', doc: 'Load an existing .lai model into trainer.' },
    info: { sig: 'func info() -> str', doc: 'Return trainer model metadata.' },
    reset: { sig: 'func reset() -> void', doc: 'Reset trainer configuration and enabled knowledge packs.' },
  },
};

const KNOWLEDGE_PACKS = {
  aimath: 'Aritmetik, cebir, geometri, yüzdeler, trigonometri ve analiz veri seti (std:aimath)',
  ailang: 'Çok dilli sözlük ve gramer veri seti: TR, EN, DE, FR, ES, IT, RU, AR, JA, KO (std:ailang)',
  aiscience: 'Fizik, kimya, biyoloji ve astronomi veri seti (std:aiscience)',
  aicode: 'Lityx, Rust, C++, Python, SQL ve algoritmalar veri seti (std:aicode)',
  ailogic: 'Mantık, boole cebiri ve tümdengelim veri seti (std:ailogic)',
  aiturkce: 'Türkçe yazım kuralları, dil bilgisi ve atasözleri (std:aiturkce)',
  aihistory: 'Türk tarihi, Cumhuriyet, Anadolu ve dünya tarihi (std:aihistory)',
  aigeo: 'Türkiye ve dünya coğrafyası veri seti (std:aigeo)',
  aicompute: 'CPU/GPU, LLVM, ağ ve bilgisayar mimarisi veri seti (std:aicompute)',
  aihealth: 'Anatomi, vitaminler ve temel sağlık bilgileri (std:aihealth)',
  aiecon: 'Ekonomi, enflasyon, faiz ve finans kavramları (std:aiecon)',
  aichat: 'Doğal sohbet, selamlaşma ve asistan yanıtları (std:aichat)',
  aiall: 'Tüm yerleşik LAI bilgi paketlerini topluca etkinleştirir (std:aiall)',
};

const STD_LEAF_TO_MODULE = {
  io: 'std.io', math: 'std.math', mem: 'std.mem', time: 'std.time',
  hw: 'std.hw', sys: 'std.sys', os: 'std.os', fs: 'std.fs',
  gfx: 'std.gfx', game: 'std.game', net: 'std.net', remote: 'std.remote',
  json: 'std.json', map: 'std.map', str: 'std.str', rand: 'std.rand', ai: 'std.ai',
};

function normalizeKnowledgePackName(raw) {
  let s = String(raw || '').trim().toLowerCase();
  if (s.startsWith('std.') || s.startsWith('std:')) s = s.slice(4);
  return Object.prototype.hasOwnProperty.call(KNOWLEDGE_PACKS, s) ? s : null;
}

function resolveImportTarget(parts) {
  if (!Array.isArray(parts) || parts.length === 0) return { kind: 'unknown', name: '' };
  if (parts.length === 2 && parts[0] === 'std') {
    const stdKey = `std.${parts[1]}`;
    if (STDLIB_DOCS[stdKey]) return { kind: 'stdlib', name: stdKey, leaf: parts[1] };
    const pack = normalizeKnowledgePackName(parts[1]);
    if (pack) return { kind: 'pack', name: pack };
  } else if (parts.length === 1) {
    const pack = normalizeKnowledgePackName(parts[0]);
    if (pack) return { kind: 'pack', name: pack };
    if (parts[0] === 'trainer') return { kind: 'stdlib', name: 'std.trainer', leaf: 'trainer' };
  }
  return { kind: 'unknown', name: parts.join('.') };
}

const TWO_CHAR_OPS = new Set(['::', '..', '->', '=>', '==', '!=', '<=', '>=', '<<', '>>', '&&', '||', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '??']);

function tokenize(src) {
  const len = src.length;
  const tokens = [];
  let pos = 0;
  let line = 1;
  let lineStart = 0;
  const delimStack = [];

  const readEscapeAt = () => {
    const c = src.charCodeAt(pos);
    const esc = src[pos++];
    if (esc === '\n') { line++; lineStart = pos; }
    if (c === 110) return '\n';
    if (c === 114) return '\r';
    if (c === 116) return '\t';
    if (c === 92) return '\\';
    if (c === 34) return '"';
    if (c === 39) return "'";
    if (c === 48) return '\0';
    if (c === 120 && pos + 2 <= len) {
      const hex = src.slice(pos, pos + 2);
      if (/^[0-9a-fA-F]{2}$/.test(hex)) { pos += 2; return String.fromCharCode(parseInt(hex, 16)); }
      return 'x';
    }
    if (c === 117 && src.charCodeAt(pos) === 123) {
      pos++;
      const s = pos;
      while (pos < len && src.charCodeAt(pos) !== 125) pos++;
      const hex = src.slice(s, pos);
      if (src.charCodeAt(pos) === 125) pos++;
      const cpVal = parseInt(hex, 16);
      return (!Number.isNaN(cpVal) && cpVal <= 0x10FFFF) ? String.fromCodePoint(cpVal) : '\uFFFD';
    }
    return esc;
  };

  while (pos < len) {
    const code = src.charCodeAt(pos);
    if (code === 32 || code === 9 || code === 13) { pos++; continue; }
    if (code === 10) {
      const l = line, c = pos - lineStart + 1;
      pos++; line++; lineStart = pos;
      const prev = tokens[tokens.length - 1];
      const topDelim = delimStack.length > 0 ? delimStack[delimStack.length - 1] : '';
      if (topDelim !== '(' && topDelim !== '[' && prev && prev.type !== 'NEWLINE' && prev.type !== '{') {
        tokens.push({ type: 'NEWLINE', value: '\n', line: l, col: c });
      }
      continue;
    }
    if (code === 47) { // '/'
      const nxt = src.charCodeAt(pos + 1);
      if (nxt === 47) {
        pos += 2;
        while (pos < len && src.charCodeAt(pos) !== 10) pos++;
        continue;
      }
      if (nxt === 42) {
        const sl = line, sc = pos - lineStart + 1;
        pos += 2;
        let depth = 1;
        while (pos < len && depth > 0) {
          const c0 = src.charCodeAt(pos);
          if (c0 === 10) { pos++; line++; lineStart = pos; }
          else if (c0 === 47 && src.charCodeAt(pos + 1) === 42) { pos += 2; depth++; }
          else if (c0 === 42 && src.charCodeAt(pos + 1) === 47) { pos += 2; depth--; }
          else pos++;
        }
        if (depth > 0) {
          const err = new Error(`E0001 (${sl}:${sc}): Unterminated block comment`);
          err.code = 'E0001'; err.line = sl; err.col = sc;
          throw err;
        }
        continue;
      }
    }

    // f-string literal: f"..."
    if (code === 102 && src.charCodeAt(pos + 1) === 34) {
      const l = line, c = pos - lineStart + 1;
      pos += 2;
      const parts = [];
      let lit = '';
      let closed = false;
      while (pos < len) {
        const sc = src.charCodeAt(pos);
        if (sc === 34) { pos++; closed = true; break; }
        if (sc === 92) {
          pos++;
          if (pos < len) lit += readEscapeAt();
        } else if (sc === 123) { // '{'
          if (src.charCodeAt(pos + 1) === 123) { lit += '{'; pos += 2; continue; }
          if (lit.length > 0) { parts.push({ kind: 'lit', value: lit }); lit = ''; }
          pos++;
          const exprLine = line, exprCol = pos - lineStart + 1;
          const exprStart = pos;
          let depth = 1;
          let inStr = 0;
          while (pos < len && depth > 0) {
            const ec = src.charCodeAt(pos);
            if (ec === 10) { line++; lineStart = pos + 1; }
            if (inStr) {
              if (ec === 92) { pos += 2; continue; }
              if (ec === inStr) inStr = 0;
            } else {
              if (ec === 34 || ec === 39) inStr = ec;
              else if (ec === 123) depth++;
              else if (ec === 125) { depth--; if (depth === 0) break; }
            }
            pos++;
          }
          if (depth !== 0) {
            const err = new Error(`E0002 (${l}:${c}): Unterminated interpolation in f-string`);
            err.code = 'E0002'; err.line = l; err.col = c;
            throw err;
          }
          parts.push({ kind: 'expr', raw: src.slice(exprStart, pos), line: exprLine, col: exprCol });
          pos++; // consume '}'
        } else if (sc === 125 && src.charCodeAt(pos + 1) === 125) {
          lit += '}'; pos += 2;
        } else {
          if (sc === 10) { line++; lineStart = pos + 1; }
          lit += src[pos++];
        }
      }
      if (!closed) {
        const err = new Error(`E0002 (${l}:${c}): Unterminated f-string literal`);
        err.code = 'E0002'; err.line = l; err.col = c;
        throw err;
      }
      if (lit.length > 0) parts.push({ kind: 'lit', value: lit });
      tokens.push({ type: 'FSTRING', value: parts, line: l, col: c });
      continue;
    }

    if (code === 34) { // '"'
      const l = line, c = pos - lineStart + 1;
      pos++;
      let str = '';
      let segStart = pos;
      while (pos < len && src.charCodeAt(pos) !== 34) {
        const sc = src.charCodeAt(pos);
        if (sc === 92) {
          if (pos > segStart) str += src.slice(segStart, pos);
          pos++;
          if (pos < len) str += readEscapeAt();
          segStart = pos;
        } else {
          if (sc === 10) { line++; lineStart = pos + 1; }
          pos++;
        }
      }
      if (pos >= len) {
        const err = new Error(`E0002 (${l}:${c}): Unterminated string literal`);
        err.code = 'E0002'; err.line = l; err.col = c;
        throw err;
      }
      if (pos > segStart) str += src.slice(segStart, pos);
      pos++;
      tokens.push({ type: 'STRING', value: str, line: l, col: c });
      continue;
    }

    if (code === 39) { // "'"
      const l = line, c = pos - lineStart + 1;
      pos++;
      if (pos >= len) {
        const err = new Error(`E0003 (${l}:${c}): Unterminated char literal`);
        err.code = 'E0003'; err.line = l; err.col = c;
        throw err;
      }
      let val = src[pos++];
      if (val === '\\' && pos < len) val = readEscapeAt();
      if (src.charCodeAt(pos) !== 39) {
        const err = new Error(`E0003 (${l}:${c}): Unterminated or multi-char literal`);
        err.code = 'E0003'; err.line = l; err.col = c;
        throw err;
      }
      pos++;
      tokens.push({ type: 'CHAR', value: val, line: l, col: c });
      continue;
    }

    // Number: 0-9 (48..57)
    if (code >= 48 && code <= 57) {
      const l = line, c = pos - lineStart + 1;
      const start = pos;
      const nxt = src.charCodeAt(pos + 1);
      if (code === 48 && (nxt === 120 || nxt === 88 || nxt === 98 || nxt === 66 || nxt === 111 || nxt === 79)) {
        pos += 2;
        while (pos < len) {
          const d = src.charCodeAt(pos);
          if ((d >= 48 && d <= 57) || (d >= 97 && d <= 102) || (d >= 65 && d <= 70) || d === 95) pos++;
          else break;
        }
        const raw = src.slice(start + 2, pos);
        const clean = raw.indexOf('_') >= 0 ? raw.replace(/_/g, '') : raw;
        const radix = (nxt === 120 || nxt === 88) ? 16 : (nxt === 98 || nxt === 66) ? 2 : 8;
        tokens.push({ type: 'INT', value: parseInt(clean, radix), line: l, col: c });
      } else {
        let isFloat = false;
        while (pos < len) {
          const d = src.charCodeAt(pos);
          if ((d >= 48 && d <= 57) || d === 95) pos++; else break;
        }
        if (src.charCodeAt(pos) === 46) {
          const d1 = src.charCodeAt(pos + 1);
          if (d1 >= 48 && d1 <= 57) {
            isFloat = true; pos += 2;
            while (pos < len) { const d = src.charCodeAt(pos); if ((d >= 48 && d <= 57) || d === 95) pos++; else break; }
          }
        }
        const eCode = src.charCodeAt(pos);
        if (eCode === 101 || eCode === 69) {
          const s1 = src.charCodeAt(pos + 1), s2 = src.charCodeAt(pos + 2);
          if ((s1 >= 48 && s1 <= 57) || ((s1 === 43 || s1 === 45) && s2 >= 48 && s2 <= 57)) {
            isFloat = true; pos++;
            if (s1 === 43 || s1 === 45) pos++;
            while (pos < len) { const d = src.charCodeAt(pos); if ((d >= 48 && d <= 57) || d === 95) pos++; else break; }
          }
        }
        const raw = src.slice(start, pos);
        const clean = raw.indexOf('_') >= 0 ? raw.replace(/_/g, '') : raw;
        tokens.push({ type: isFloat ? 'FLOAT' : 'INT', value: isFloat ? parseFloat(clean) : parseInt(clean, 10), line: l, col: c });
      }
      continue;
    }

    // Identifier / Keyword: A-Z (65..90), a-z (97..122), _ (95)
    if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95) {
      const l = line, c = pos - lineStart + 1;
      const start = pos++;
      while (pos < len) {
        const ch = src.charCodeAt(pos);
        if ((ch >= 65 && ch <= 90) || (ch >= 97 && ch <= 122) || (ch >= 48 && ch <= 57) || ch === 95) pos++;
        else break;
      }
      const id = src.slice(start, pos);
      tokens.push({ type: KEYWORDS.has(id) ? id.toUpperCase() : 'IDENT', value: id, line: l, col: c });
      continue;
    }

    const l = line, c = pos - lineStart + 1;
    if (pos + 2 < len) {
      const three = src.slice(pos, pos + 3);
      if (three === '..=' || three === '<<=' || three === '>>=') {
        pos += 3;
        tokens.push({ type: three, value: three, line: l, col: c });
        continue;
      }
    }
    if (pos + 1 < len) {
      const two = src.slice(pos, pos + 2);
      if (TWO_CHAR_OPS.has(two)) {
        pos += 2;
        tokens.push({ type: two, value: two, line: l, col: c });
        continue;
      }
    }
    const one = src[pos++];
    if (code === 40 || code === 91 || code === 123) delimStack.push(one);
    else if (code === 41 && delimStack[delimStack.length - 1] === '(') delimStack.pop();
    else if (code === 93 && delimStack[delimStack.length - 1] === '[') delimStack.pop();
    else if (code === 125 && delimStack[delimStack.length - 1] === '{') delimStack.pop();
    tokens.push({ type: one, value: one, line: l, col: c });
  }

  const endCol = pos - lineStart + 1;
  if (tokens.length && tokens[tokens.length - 1].type !== 'NEWLINE') {
    tokens.push({ type: 'NEWLINE', value: '\n', line, col: endCol });
  }
  tokens.push({ type: 'EOF', value: '', line, col: endCol });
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

const END_TOKS = new Set(['NEWLINE', ';', '}', 'EOF']);
const ASSIGN_OPS = new Set(['=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<=', '>>=']);
const CALL_ARG_STARTS = new Set(['IDENT', 'STRING', 'FSTRING', 'INT', 'FLOAT', 'TRUE', 'FALSE', '(', '[']);
const CMP_OPS = new Set(['==', '!=', '<', '<=', '>', '>=']);
const UNARY_OPS = new Set(['-', 'NOT', '!', '~', '*']);

class Parser {
  constructor(tokens) {
    this.tokens = tokens;
    this.len = tokens.length;
    this.eofTok = tokens[tokens.length - 1];
    this.pos = 0;
  }
  peek(off = 0) { const i = this.pos + off; return i < this.len ? this.tokens[i] : this.eofTok; }
  peekNonNewline(step = 1) {
    let idx = this.pos, seen = 0;
    while (idx < this.len) {
      if (this.tokens[idx].type !== 'NEWLINE') {
        if (seen === step) return this.tokens[idx];
        seen++;
      }
      idx++;
    }
    return this.eofTok;
  }
  advance() {
    const t = this.pos < this.len ? this.tokens[this.pos] : this.eofTok;
    if (t.type !== 'EOF') this.pos++;
    return t;
  }
  skipSeps() {
    while (this.pos < this.len) {
      const t = this.tokens[this.pos].type;
      if (t === 'NEWLINE' || t === ';') this.pos++;
      else break;
    }
  }
  expectEnd() {
    const t = this.pos < this.len ? this.tokens[this.pos] : this.eofTok;
    if (END_TOKS.has(t.type)) this.skipSeps();
    else throw parseError('E0101', t, `Expected end of statement, found '${t.value}'`);
  }
  consume(type, msg) {
    const t = this.pos < this.len ? this.tokens[this.pos] : this.eofTok;
    if (t.type === type) { if (t.type !== 'EOF') this.pos++; return t; }
    throw parseError('E0103', t, `${msg}; found '${t.value}'`);
  }
  consumeMember(msg) {
    const t = this.pos < this.len ? this.tokens[this.pos] : this.eofTok;
    if (t.type === 'IDENT' || t.type === 'NEW') { this.pos++; return t; }
    throw parseError('E0103', t, `${msg}; found '${t.value}'`);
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
  parseImportPath() {
    const first = this.consume('IDENT', 'Expected module path');
    const parts = [first.value];
    while (this.peek().type === '.' || this.peek().type === ':') {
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
        const modPath = this.parseImportPath().parts;
        let alias = null;
        if (this.peek().type === 'AS') {
          this.advance();
          alias = this.consume('IDENT', 'Expected import alias').value;
        }
        this.expectEnd();
        imports.push({ path: modPath, alias, symbols: null, line: startTok.line, col: startTok.col });
      } else {
        const modPath = this.parseImportPath().parts;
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

  parseParams(allowUntyped = false) {
    this.consume('(', 'Expected (');
    const params = [];
    while (this.peek().type !== ')' && this.peek().type !== 'EOF') {
      const tok = this.peek();
      const name = tok.type === 'SELF' ? (this.advance(), 'self') : this.consume('IDENT', 'Expected parameter').value;
      let ty = null;
      if (this.peek().type === ':') {
        this.advance();
        ty = this.parseType();
      } else if (!allowUntyped && name !== 'self') {
        throw parseError('E0103', this.peek(), `Expected : after parameter '${name}'`);
      }
      let defaultExpr = null;
      if (this.peek().type === '=') {
        this.advance();
        defaultExpr = this.parseExpr(0);
      }
      params.push({ name, ty, defaultExpr, line: tok.line, col: tok.col });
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
    const nameTok = this.consumeMember('Expected function name');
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
      if (!mutable && this.peek().type === '(') {
        this.advance();
        const names = [];
        while (this.peek().type !== ')' && this.peek().type !== 'EOF') {
          const nt = this.consume('IDENT', 'Expected variable name in tuple destructuring');
          let ty = null;
          if (this.peek().type === ':') { this.advance(); ty = this.parseType(); }
          names.push({ name: nt.value, ty, line: nt.line, col: nt.col });
          if (this.peek().type === ',') this.advance(); else break;
        }
        this.consume(')', 'Expected )');
        this.consume('=', 'Expected =');
        const init = this.parseExpr(0);
        this.expectEnd();
        return { kind: 'LetTuple', names, init, line: tok.line, col: tok.col };
      }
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
      const val = END_TOKS.has(this.peek().type) ? null : this.parseExpr(0);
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
      const firstVar = this.consume('IDENT', 'Expected loop variable').value;
      let indexName = null;
      let varName = firstVar;
      if (this.peek().type === ',') {
        this.advance();
        indexName = firstVar;
        varName = this.consume('IDENT', 'Expected loop item variable').value;
      }
      this.consume('IN', "Expected 'in'");
      const iterable = this.parseExpr(0);
      const body = this.parseBlock();
      return { kind: 'For', indexName, varName, iterable, body, line: tok.line, col: tok.col };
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
    if (ASSIGN_OPS.has(this.peek().type)) {
      const op = this.advance().type;
      const value = this.parseExpr(0);
      this.expectEnd();
      return { kind: 'Assign', target: expr, op, value, line: tok.line, col: tok.col };
    }
    if (expr.kind === 'Field' && CALL_ARG_STARTS.has(this.peek().type)) {
      const args = [this.parseExpr(0)];
      while (this.peek().type === ',') {
        this.advance();
        args.push(this.parseExpr(0));
      }
      this.expectEnd();
      return { kind: 'Expr', expr: { kind: 'Call', callee: expr, args, line: expr.line, col: expr.col }, line: tok.line, col: tok.col };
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
      const pt = this.peek().type;
      if ((pt === '..' || pt === '..=') && minPrec <= 1) {
        const inclusive = this.advance().type === '..=';
        const right = this.parseExpr(2);
        left = { kind: 'Range', start: left, end: right, inclusive, line: left.line, col: left.col };
        continue;
      }
      const prec = this.binPrec(pt);
      if (prec === 0 || prec < minPrec) break;
      const op = this.advance().value;
      const right = this.parseExpr(prec + 1);
      left = { kind: 'Binary', op, left, right, line: left.line, col: left.col };
    }
    return left;
  }

  binPrec(t) {
    if (t === '??') return 2;
    if (t === 'OR' || t === '||') return 3;
    if (t === 'AND' || t === '&&') return 4;
    if (CMP_OPS.has(t)) return 5;
    if (t === '|') return 6;
    if (t === '^') return 7;
    if (t === '&') return 8;
    if (t === '<<' || t === '>>') return 9;
    if (t === '+' || t === '-') return 10;
    if (t === '*' || t === '/' || t === '%') return 11;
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
    if (UNARY_OPS.has(t.type)) {
      const op = this.advance().value;
      return { kind: 'Unary', op, operand: this.parseUnary(), line: t.line, col: t.col };
    }
    return this.parsePostfix();
  }

  parsePostfix() {
    let expr = this.parsePrimary();
    while (true) {
      const pt = this.peek().type;
      if (pt === '(') {
        this.advance();
        const args = [];
        while (this.peek().type !== ')' && this.peek().type !== 'EOF') {
          args.push(this.parseExpr(0));
          if (this.peek().type === ',') this.advance(); else break;
        }
        this.consume(')', 'Expected )');
        expr = { kind: 'Call', callee: expr, args, line: expr.line, col: expr.col };
      } else if (pt === '.') {
        this.advance();
        const nt = this.peek();
        if (nt.type === 'INT') {
          this.advance();
          expr = { kind: 'Field', object: expr, field: String(nt.value), line: expr.line, col: expr.col };
        } else {
          const field = this.consumeMember('Expected field').value;
          expr = { kind: 'Field', object: expr, field, line: expr.line, col: expr.col };
        }
      } else if (pt === '::' && expr.kind === 'Ident') {
        const segs = [expr.name];
        while (this.peek().type === '::') {
          this.advance();
          segs.push(this.consumeMember('Expected path segment').value);
        }
        expr = { kind: 'Path', segments: segs, line: expr.line, col: expr.col };
      } else if (pt === '[') {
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
    if (t.type === 'FSTRING') {
      this.advance();
      const parts = t.value.map((p) => (p.kind === 'lit' ? p : { kind: 'expr', expr: new Parser(tokenize(p.raw)).parseExpr(0), line: p.line, col: p.col }));
      return { kind: 'FStr', parts, line: t.line, col: t.col };
    }
    if (t.type === 'NULL') { this.advance(); return { kind: 'Null', line: t.line, col: t.col }; }
    if (t.type === 'SELF') { this.advance(); return { kind: 'Ident', name: 'self', line: t.line, col: t.col }; }
    if (t.type === 'FUNC') {
      this.advance();
      const params = this.parseParams(true);
      let ret = null;
      if (this.peek().type === '->') { this.advance(); ret = this.parseType(); }
      const body = this.parseBlock();
      return { kind: 'Lambda', params, ret, body, line: t.line, col: t.col };
    }
    if (t.type === '||') {
      this.advance();
      const body = this.peek().type === '{' ? this.parseBlock() : this.parseExpr(0);
      return { kind: 'Lambda', params: [], ret: null, body, line: t.line, col: t.col };
    }
    if (t.type === '|') {
      this.advance();
      const params = [];
      while (this.peek().type !== '|' && this.peek().type !== 'EOF') {
        const pt = this.consume('IDENT', 'Expected lambda parameter');
        let ty = null;
        if (this.peek().type === ':') { this.advance(); ty = this.parseType(); }
        let defaultExpr = null;
        if (this.peek().type === '=') { this.advance(); defaultExpr = this.parseExpr(0); }
        params.push({ name: pt.value, ty, defaultExpr, line: pt.line, col: pt.col });
        if (this.peek().type === ',') this.advance(); else break;
      }
      this.consume('|', 'Expected |');
      const body = this.peek().type === '{' ? this.parseBlock() : this.parseExpr(0);
      return { kind: 'Lambda', params, ret: null, body, line: t.line, col: t.col };
    }
    if (t.type === 'IF') {
      const node = this.parseIf();
      return { kind: 'IfExpr', cond: node.cond, thenBlock: node.thenBlock, elseBlock: node.elseBlock, line: t.line, col: t.col };
    }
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
      const first = this.parseExpr(0);
      if (this.peek().type === ',') {
        const elems = [first];
        while (this.peek().type === ',') {
          this.advance();
          if (this.peek().type === ')') break;
          elems.push(this.parseExpr(0));
        }
        this.consume(')', 'Expected )');
        return { kind: 'Tuple', elems, line: t.line, col: t.col };
      }
      this.consume(')', 'Expected )');
      return first;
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

function checkModule(mod, absFile, cachedRoot) {
  const diags = [];
  if (absFile) {
    try {
      validatePackagePath(mod, absFile, cachedRoot);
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
  const functions = new Map();
  const importedModules = new Set();
  const importedPacks = new Set();
  const namespaces = new Map();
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
    const resolved = resolveImportTarget(imp.path);
    const ns = imp.alias || imp.path[imp.path.length - 1];
    if (resolved.kind === 'stdlib') {
      importedModules.add(resolved.name);
      const lib = STDLIB_DOCS[resolved.name];
      if (imp.symbols) {
        for (const sym of imp.symbols) {
          if (resolved.name === 'std.time' && sym === 'Instant') {
            structs.set('Instant', { kind: 'Struct', fields: [{ name: 'nanos' }] });
          } else if (resolved.name === 'std.gfx' && sym === 'Canvas') {
            structs.set('Canvas', { kind: 'Struct', fields: [{ name: 'id' }, { name: 'width' }, { name: 'height' }] });
          } else if (resolved.name === 'std.game' && sym === 'Window') {
            structs.set('Window', { kind: 'Struct', fields: [{ name: 'id' }, { name: 'width' }, { name: 'height' }, { name: 'canvas_id' }] });
          } else if (resolved.name === 'std.game' && sym === 'Vec2') {
            structs.set('Vec2', { kind: 'Struct', fields: [{ name: 'x' }, { name: 'y' }] });
          } else if (resolved.name === 'std.game' && sym === 'Rect') {
            structs.set('Rect', { kind: 'Struct', fields: [{ name: 'x' }, { name: 'y' }, { name: 'w' }, { name: 'h' }] });
          } else if (resolved.name === 'std.ai' && sym === 'AiModel') {
            structs.set('AiModel', { kind: 'Struct', fields: [{ name: 'id' }] });
          } else if (resolved.name === 'std.ai' && sym === 'trainer') {
            defineVar('trainer', false);
            namespaces.set('trainer', 'std.trainer');
            importedModules.add('std.trainer');
          } else if (sym in lib) {
            functions.set(sym, { min: 0, max: 99, variadic: true });
          } else {
            diags.push({
              code: 'E0219',
              message: `Symbol '${sym}' does not exist in '${resolved.name}'`,
              line: imp.line || 1,
              col: imp.col || 1,
              severity: 'error',
            });
          }
        }
      } else {
        defineVar(ns, false);
        namespaces.set(ns, resolved.name);
        if (resolved.name === 'std.io') {
          functions.set('print', { min: 1, max: 1 });
          functions.set('println', { min: 1, max: 1 });
          functions.set('eprint', { min: 1, max: 1 });
        } else if (resolved.name === 'std.time') {
          structs.set('Instant', { kind: 'Struct', fields: [{ name: 'nanos' }] });
        } else if (resolved.name === 'std.gfx') {
          structs.set('Canvas', { kind: 'Struct', fields: [{ name: 'id' }, { name: 'width' }, { name: 'height' }] });
        } else if (resolved.name === 'std.game') {
          structs.set('Window', { kind: 'Struct', fields: [{ name: 'id' }, { name: 'width' }, { name: 'height' }, { name: 'canvas_id' }] });
          structs.set('Vec2', { kind: 'Struct', fields: [{ name: 'x' }, { name: 'y' }] });
          structs.set('Rect', { kind: 'Struct', fields: [{ name: 'x' }, { name: 'y' }, { name: 'w' }, { name: 'h' }] });
        } else if (resolved.name === 'std.ai') {
          structs.set('AiModel', { kind: 'Struct', fields: [{ name: 'id' }] });
          defineVar('trainer', false);
          namespaces.set('trainer', 'std.trainer');
          importedModules.add('std.trainer');
        }
      }
    } else if (resolved.kind === 'pack') {
      if (resolved.name === 'aiall') {
        for (const pk of Object.keys(KNOWLEDGE_PACKS)) importedPacks.add(pk);
      } else {
        importedPacks.add(resolved.name);
      }
      defineVar(ns, false);
      if (!lookupVar('trainer')) {
        defineVar('trainer', false);
        namespaces.set('trainer', 'std.trainer');
        importedModules.add('std.trainer');
      }
    }
  }

  for (const item of mod.items) {
    if (item.kind === 'Struct' || item.kind === 'Union') structs.set(item.name, item);
    else if (item.kind === 'Enum') enums.set(item.name, new Set(item.variants.map((v) => v.name)));
    else if (item.kind === 'Func' || item.kind === 'ExternFunc') {
      let minArgs = 0;
      for (const p of item.params) if (!p.defaultExpr) minArgs++;
      functions.set(item.name, { min: minArgs, max: item.params.length });
    } else if (item.kind === 'Const') defineVar(item.name, false);
  }

  const STD_BUILTIN_TYPES = {
    Instant: 'std.time',
    Canvas: 'std.gfx',
    Window: 'std.game',
    Vec2: 'std.game',
    Rect: 'std.game',
    AiModel: 'std.ai',
  };

  const checkType = (ty, line, col) => {
    if (!ty) return;
    if (ty.kind === 'Pointer' || ty.kind === 'Slice' || ty.kind === 'Array') {
      checkType(ty.inner, line, col);
      return;
    }
    if (ty.kind === 'Named' && Object.prototype.hasOwnProperty.call(STD_BUILTIN_TYPES, ty.name)) {
      if (!structs.has(ty.name)) {
        diags.push({
          code: 'E0219',
          message: `Missing required import '${STD_BUILTIN_TYPES[ty.name]}' for type '${ty.name}'`,
          line: line || 1,
          col: col || 1,
          severity: 'error',
        });
      }
    }
  };

  for (const item of mod.items) {
    if (item.kind === 'Func' || item.kind === 'ExternFunc') {
      for (const p of item.params) checkType(p.ty, p.line || item.line, p.col || item.col);
      checkType(item.ret, item.line, item.col);
    } else if (item.kind === 'Struct' || item.kind === 'Union') {
      for (const f of item.fields) checkType(f.ty, item.line, item.col);
    } else if (item.kind === 'Const') {
      checkType(item.ty, item.line, item.col);
    } else if (item.kind === 'TypeAlias') {
      checkType(item.target, item.line, item.col);
    } else if (item.kind === 'Impl') {
      if (!structs.has(item.target)) {
        diags.push({
          code: 'E0214',
          message: `Cannot implement methods for unknown type '${item.target}'`,
          line: item.line || 1,
          col: item.col || 1,
          severity: 'error',
        });
      }
      for (const m of item.methods) {
        for (const p of m.params) checkType(p.ty, p.line || m.line, p.col || m.col);
        checkType(m.ret, m.line, m.col);
      }
    }
  }

  const IO_GLOBAL_SYMS = new Set(['print', 'println', 'eprint']);

  const checkPackArg = (arg, methodName, line, col) => {
    if (!arg) return;
    if (arg.kind === 'Ident') {
      const norm = normalizeKnowledgePackName(arg.name);
      if (norm && !importedPacks.has(norm)) {
        diags.push({
          code: 'E0219',
          message: `Missing required import for AI knowledge pack '${norm}' used in '${methodName}' (add 'import std:${norm}' or 'import ${norm}')`,
          line: arg.line || line || 1,
          col: arg.col || col || 1,
          severity: 'error',
        });
        return;
      }
    } else if (arg.kind === 'Str') {
      const norm = normalizeKnowledgePackName(arg.value);
      if (!norm) {
        diags.push({
          code: 'E0219',
          message: `Unknown AI knowledge pack '${arg.value}' passed to '${methodName}'`,
          line: arg.line || line || 1,
          col: arg.col || col || 1,
          severity: 'error',
        });
        return;
      }
      if (!importedPacks.has(norm)) {
        diags.push({
          code: 'E0219',
          message: `Missing required import for AI knowledge pack '${norm}' used in '${methodName}' (add 'import std:${norm}' or 'import ${norm}')`,
          line: arg.line || line || 1,
          col: arg.col || col || 1,
          severity: 'error',
        });
        return;
      }
    }
    checkExpr(arg);
  };

  const checkIdentWithImportHint = (name, line, col, isCall = false) => {
    if (IO_GLOBAL_SYMS.has(name)) {
      diags.push({
        code: 'E0219',
        message: `Missing required import 'std.io' for '${name}(...)' (add 'import std.io')`,
        line: line || 1,
        col: col || 1,
        severity: 'error',
      });
      return;
    }
    if (name === 'trainer') {
      diags.push({
        code: 'E0219',
        message: "Missing required import for 'trainer' (add 'import std.ai' or an AI knowledge pack such as 'import std:aimath')",
        line: line || 1,
        col: col || 1,
        severity: 'error',
      });
      return;
    }
    const pack = normalizeKnowledgePackName(name);
    if (pack) {
      diags.push({
        code: 'E0219',
        message: `Missing required import for AI knowledge pack '${pack}' (add 'import std:${pack}' or 'import ${pack}')`,
        line: line || 1,
        col: col || 1,
        severity: 'error',
      });
      return;
    }
    if (Object.prototype.hasOwnProperty.call(STD_LEAF_TO_MODULE, name)) {
      const modName = STD_LEAF_TO_MODULE[name];
      diags.push({
        code: 'E0219',
        message: `Missing required import '${modName}' to use '${name}' (add 'import ${modName}')`,
        line: line || 1,
        col: col || 1,
        severity: 'error',
      });
      return;
    }
    diags.push({
      code: 'E0208',
      message: isCall ? `Undefined function '${name}'` : `Undefined identifier '${name}'`,
      line: line || 1,
      col: col || 1,
      severity: 'error',
    });
  };

  const checkExpr = (e) => {
    if (!e) return;
    switch (e.kind) {
      case 'Ident':
        if (!lookupVar(e.name) && !functions.has(e.name) && !structs.has(e.name) && !enums.has(e.name)) {
          checkIdentWithImportHint(e.name, e.line, e.col, false);
        }
        break;
      case 'Path': {
        const [ty, mem] = e.segments;
        if (enums.has(ty)) {
          if (!enums.get(ty).has(mem)) {
            diags.push({ code: 'E0218', message: `Enum '${ty}' has no variant '${mem}'`, line: e.line || 1, col: e.col || 1, severity: 'error' });
          }
        } else if (Object.prototype.hasOwnProperty.call(STD_BUILTIN_TYPES, ty) && !structs.has(ty)) {
          diags.push({
            code: 'E0219',
            message: `Missing required import '${STD_BUILTIN_TYPES[ty]}' for '${ty}::${mem}'`,
            line: e.line || 1,
            col: e.col || 1,
            severity: 'error',
          });
        } else if (!structs.has(ty)) {
          diags.push({ code: 'E0208', message: `Unknown type or enum '${ty}' in path '${e.segments.join('::')}'`, line: e.line || 1, col: e.col || 1, severity: 'error' });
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
        checkType(e.ty, e.line, e.col);
        checkExpr(e.expr);
        break;
      case 'StructInit': {
        const st = structs.get(e.name);
        if (!st) {
          if (Object.prototype.hasOwnProperty.call(STD_BUILTIN_TYPES, e.name)) {
            diags.push({
              code: 'E0219',
              message: `Missing required import '${STD_BUILTIN_TYPES[e.name]}' for struct '${e.name}'`,
              line: e.line || 1,
              col: e.col || 1,
              severity: 'error',
            });
          } else {
            diags.push({ code: 'E0208', message: `Unknown struct '${e.name}'`, line: e.line || 1, col: e.col || 1, severity: 'error' });
          }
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
      case 'FStr':
        for (const p of (e.parts || [])) {
          if (p.kind === 'expr') checkExpr(p.expr);
        }
        break;
      case 'Tuple':
      case 'ArrayInit':
        for (const el of e.elems) checkExpr(el);
        break;
      case 'Lambda':
        pushScope();
        for (const p of e.params) {
          if (p.defaultExpr) checkExpr(p.defaultExpr);
          defineVar(p.name, true);
        }
        if (e.body.kind === 'Block') checkBlock(e.body);
        else checkExpr(e.body);
        popScope();
        break;
      case 'IfExpr':
        checkExpr(e.cond);
        checkBlock(e.thenBlock);
        if (e.elseBlock) checkBlock(e.elseBlock);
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
          const localVar = lookupVar(e.callee.name);
          if (!sig && !localVar) {
            checkIdentWithImportHint(e.callee.name, e.line, e.col, true);
          } else if (sig && !sig.variadic && (e.args.length < sig.min || e.args.length > sig.max)) {
            const expected = sig.min === sig.max ? `${sig.max}` : `${sig.min}..${sig.max}`;
            diags.push({ code: 'E0204', message: `Function '${e.callee.name}' expects ${expected} argument(s), got ${e.args.length}`, line: e.line || 1, col: e.col || 1, severity: 'error' });
          }
          for (const a of e.args) checkExpr(a);
        } else if (e.callee.kind === 'Field') {
          checkExpr(e.callee.object);
          const obj = e.callee.object;
          const field = e.callee.field;
          const nsMod = obj.kind === 'Ident' ? namespaces.get(obj.name) : null;
          if (nsMod) {
            const docMap = STDLIB_DOCS[nsMod];
            if (docMap && !(field in docMap)) {
              diags.push({
                code: 'E0215',
                message: `Module '${nsMod}' has no member '${field}'`,
                line: e.line || 1,
                col: e.col || 1,
                severity: 'error',
              });
            }
          }
          const isTrainerPackCall = nsMod === 'std.trainer' && (field === 'enable' || field === 'deep');
          const isAiPackCall = nsMod === 'std.ai' && (field === 'enable' || field === 'deep');
          if (isTrainerPackCall) {
            if (e.args.length === 0) {
              diags.push({ code: 'E0204', message: `trainer.${field} expects at least 1 knowledge pack argument`, line: e.line || 1, col: e.col || 1, severity: 'error' });
            }
            for (const a of e.args) checkPackArg(a, `trainer.${field}`, e.line, e.col);
          } else if (isAiPackCall) {
            if (e.args.length < 2) {
              diags.push({ code: 'E0204', message: `ai.${field} expects (model, pack) arguments`, line: e.line || 1, col: e.col || 1, severity: 'error' });
            }
            if (e.args.length > 0) checkExpr(e.args[0]);
            for (let i = 1; i < e.args.length; i++) checkPackArg(e.args[i], `ai.${field}`, e.line, e.col);
          } else {
            for (const a of e.args) checkExpr(a);
          }
        } else {
          checkExpr(e.callee);
          for (const a of e.args) checkExpr(a);
        }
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
        checkType(s.ty, s.line, s.col);
        checkExpr(s.init);
        defineVar(s.name, s.mutable);
        break;
      case 'LetTuple':
        checkExpr(s.init);
        for (const n of s.names) {
          checkType(n.ty, n.line, n.col);
          defineVar(n.name, false);
        }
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
        if (s.indexName) defineVar(s.indexName, false);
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
      for (const p of item.params) {
        if (p.defaultExpr) checkExpr(p.defaultExpr);
        defineVar(p.name, true);
      }
      checkBlock(item.body);
      popScope();
    } else if (item.kind === 'Impl') {
      for (const m of item.methods) {
        pushScope();
        for (const p of m.params) {
          if (p.defaultExpr) checkExpr(p.defaultExpr);
          defineVar(p.name, true);
        }
        checkBlock(m.body);
        popScope();
      }
    } else if (item.kind === 'Const') {
      checkExpr(item.value);
    } else if (item.kind !== 'Struct' && item.kind !== 'Union' && item.kind !== 'Enum' && item.kind !== 'TypeAlias' && item.kind !== 'ExternFunc') {
      checkStmt(item);
    }
  }

  return diags;
}

// ============================================================================
// 4. EXECUTION ENGINE (DELEGATED TO COMPILED RUNTIME ENGINE IN lityx-runtime.js)
// ============================================================================
function executeModule(mod, baseDir) {
  const { compileAndRunModule } = require('./lityx-runtime');
  return compileAndRunModule(mod, baseDir, {
    resolveImportTarget,
    normalizeKnowledgePackName,
    computeTypeMetrics,
  });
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
// 5. ENTRYPOINT
// ============================================================================
function main() {
  const invokedAs = process.argv[2] === 'lx' ? 'lx' : 'lityx';
  const args = process.argv.slice(3);

  if (args.length === 0 || args[0] === 'help' || args[0] === '--help' || args[0] === '-h') {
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
    const { launchLaiStudio } = require('./lityx-studio');
    const { ensureNativeAiBinary } = require('./lityx-runtime');
    launchLaiStudio(absModel, { noLaunch }, ensureNativeAiBinary).catch((err) => {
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
  const projectRoot = findLityxProjectRoot(absFile);
  const root = projectRoot || process.cwd();
  const exeName = process.platform === 'win32' ? `${invokedAs}.exe` : invokedAs;
  const relBin = path.join(root, 'target', 'release', exeName);
  const dbgBin = path.join(root, 'target', 'debug', exeName);
  if (fs.existsSync(relBin)) {
    const res = require('child_process').spawnSync(relBin, args, { stdio: 'inherit' });
    process.exit(res.status ?? 0);
  }
  if (fs.existsSync(dbgBin)) {
    const res = require('child_process').spawnSync(dbgBin, args, { stdio: 'inherit' });
    process.exit(res.status ?? 0);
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
    const diags = checkModule(mod, absFile, projectRoot);
    if (diags.length > 0) {
      for (const d of diags) console.error(`error[${d.code}] (${d.line}:${d.col}): ${d.message}`);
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
  KNOWLEDGE_PACKS,
  normalizeKnowledgePackName,
  tokenize,
  Parser,
  validatePackagePath,
  checkModule,
  executeModule,
  emitBasicLlvmIr,
};
