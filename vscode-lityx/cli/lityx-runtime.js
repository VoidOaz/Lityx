'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const cp = require('child_process');
const { Worker, MessageChannel, receiveMessageOnPort } = require('worker_threads');

// ============================================================================
// COMPACT 5x7 BITMAP FONT FOR GFX/GAME TEXT RENDERING
// ============================================================================
const FONT_5X7 = {
  ' ': [0x00,0x00,0x00,0x00,0x00], '!': [0x00,0x00,0x5f,0x00,0x00], '"': [0x00,0x07,0x00,0x07,0x00],
  '#': [0x14,0x7f,0x14,0x7f,0x14], '$': [0x24,0x2a,0x7f,0x2a,0x12], '%': [0x23,0x13,0x08,0x64,0x62],
  '&': [0x36,0x49,0x55,0x22,0x50], "'": [0x00,0x05,0x03,0x00,0x00], '(': [0x00,0x1c,0x22,0x41,0x00],
  ')': [0x00,0x41,0x22,0x1c,0x00], '*': [0x14,0x08,0x3e,0x08,0x14], '+': [0x08,0x08,0x3e,0x08,0x08],
  ',': [0x00,0x50,0x30,0x00,0x00], '-': [0x08,0x08,0x08,0x08,0x08], '.': [0x00,0x60,0x60,0x00,0x00],
  '/': [0x20,0x10,0x08,0x04,0x02], '0': [0x3e,0x51,0x49,0x45,0x3e], '1': [0x00,0x42,0x7f,0x40,0x00],
  '2': [0x42,0x61,0x51,0x49,0x46], '3': [0x21,0x41,0x45,0x4b,0x31], '4': [0x18,0x14,0x12,0x7f,0x10],
  '5': [0x27,0x45,0x45,0x45,0x39], '6': [0x3c,0x4a,0x49,0x49,0x30], '7': [0x01,0x71,0x09,0x05,0x03],
  '8': [0x36,0x49,0x49,0x49,0x36], '9': [0x06,0x49,0x49,0x29,0x1e], ':': [0x00,0x36,0x36,0x00,0x00],
  ';': [0x00,0x56,0x36,0x00,0x00], '<': [0x08,0x14,0x22,0x41,0x00], '=': [0x14,0x14,0x14,0x14,0x14],
  '>': [0x00,0x41,0x22,0x14,0x08], '?': [0x02,0x01,0x51,0x09,0x06], '@': [0x32,0x49,0x79,0x41,0x3e],
  'A': [0x7e,0x11,0x11,0x11,0x7e], 'B': [0x7f,0x49,0x49,0x49,0x36], 'C': [0x3e,0x41,0x41,0x41,0x22],
  'D': [0x7f,0x41,0x41,0x22,0x1c], 'E': [0x7f,0x49,0x49,0x49,0x41], 'F': [0x7f,0x09,0x09,0x09,0x01],
  'G': [0x3e,0x41,0x49,0x49,0x7a], 'H': [0x7f,0x08,0x08,0x08,0x7f], 'I': [0x00,0x41,0x7f,0x41,0x00],
  'J': [0x20,0x40,0x41,0x3f,0x01], 'K': [0x7f,0x08,0x14,0x22,0x41], 'L': [0x7f,0x40,0x40,0x40,0x40],
  'M': [0x7f,0x02,0x0c,0x02,0x7f], 'N': [0x7f,0x04,0x08,0x10,0x7f], 'O': [0x3e,0x41,0x41,0x41,0x3e],
  'P': [0x7f,0x09,0x09,0x09,0x06], 'Q': [0x3e,0x41,0x51,0x21,0x5e], 'R': [0x7f,0x09,0x19,0x29,0x46],
  'S': [0x46,0x49,0x49,0x49,0x31], 'T': [0x01,0x01,0x7f,0x01,0x01], 'U': [0x3f,0x40,0x40,0x40,0x3f],
  'V': [0x1f,0x20,0x40,0x20,0x1f], 'W': [0x3f,0x40,0x38,0x40,0x3f], 'X': [0x63,0x14,0x08,0x14,0x63],
  'Y': [0x07,0x08,0x70,0x08,0x07], 'Z': [0x61,0x51,0x49,0x45,0x43], '[': [0x00,0x7f,0x41,0x41,0x00],
  '\\': [0x02,0x04,0x08,0x10,0x20], ']': [0x00,0x41,0x41,0x7f,0x00], '^': [0x04,0x02,0x01,0x02,0x04],
  '_': [0x40,0x40,0x40,0x40,0x40], '`': [0x00,0x01,0x02,0x04,0x00], 'a': [0x20,0x54,0x54,0x54,0x78],
  'b': [0x7f,0x48,0x44,0x44,0x38], 'c': [0x38,0x44,0x44,0x44,0x20], 'd': [0x38,0x44,0x44,0x48,0x7f],
  'e': [0x38,0x54,0x54,0x54,0x18], 'f': [0x08,0x7e,0x09,0x01,0x02], 'g': [0x0c,0x52,0x52,0x52,0x3e],
  'h': [0x7f,0x08,0x04,0x04,0x78], 'i': [0x00,0x44,0x7d,0x40,0x00], 'j': [0x20,0x40,0x44,0x3d,0x00],
  'k': [0x7f,0x10,0x28,0x44,0x00], 'l': [0x00,0x41,0x7f,0x40,0x00], 'm': [0x7c,0x04,0x18,0x04,0x78],
  'n': [0x7c,0x08,0x04,0x04,0x78], 'o': [0x38,0x44,0x44,0x44,0x38], 'p': [0x7c,0x14,0x14,0x14,0x08],
  'q': [0x08,0x14,0x14,0x18,0x7c], 'r': [0x7c,0x08,0x04,0x04,0x08], 's': [0x48,0x54,0x54,0x54,0x20],
  't': [0x04,0x3f,0x44,0x40,0x20], 'u': [0x3c,0x40,0x40,0x20,0x7c], 'v': [0x1c,0x20,0x40,0x20,0x1c],
  'w': [0x3c,0x40,0x30,0x40,0x3c], 'x': [0x44,0x28,0x10,0x28,0x44], 'y': [0x0c,0x50,0x50,0x50,0x3c],
  'z': [0x44,0x64,0x54,0x4c,0x44], '{': [0x00,0x08,0x36,0x41,0x00], '|': [0x00,0x00,0x7f,0x00,0x00],
  '}': [0x00,0x41,0x36,0x08,0x00], '~': [0x10,0x08,0x08,0x10,0x08],
  'ç': [0x18,0x24,0x64,0x24,0x10], 'Ç': [0x1c,0x22,0x62,0x22,0x14],
  'ğ': [0x0c,0x55,0x55,0x55,0x3e], 'Ğ': [0x3c,0x45,0x49,0x49,0x7a],
  'ı': [0x00,0x44,0x7c,0x40,0x00], 'İ': [0x00,0x42,0x7d,0x42,0x00],
  'ö': [0x38,0x45,0x44,0x45,0x38], 'Ö': [0x3c,0x43,0x42,0x43,0x3c],
  'ş': [0x48,0x54,0x74,0x54,0x20], 'Ş': [0x44,0x4a,0x6a,0x4a,0x32],
  'ü': [0x3c,0x41,0x40,0x21,0x7c], 'Ü': [0x3c,0x41,0x40,0x41,0x3c],
};

// ============================================================================
// PNG ENCODER (LAZY ZLIB)
// ============================================================================
let _zlib = null;
function getZlib() { return _zlib || (_zlib = require('zlib')); }

let _crcTable = null;
function getCrcTable() {
  if (_crcTable) return _crcTable;
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return (_crcTable = t);
}

function crc32(buf) {
  const table = getCrcTable();
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) c = table[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.allocUnsafe(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.allocUnsafe(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.allocUnsafe(height * (1 + stride));
  for (let y = 0; y < height; y++) {
    const rowOff = y * (1 + stride);
    raw[rowOff] = 0;
    rgba.copy(raw, rowOff + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const idat = getZlib().deflateSync(raw);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// ============================================================================
// HARDWARE / NATIVE AI PROVIDERS
// ============================================================================
function runCmdSafe(cmd) {
  try {
    return cp.execSync(cmd, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 2500 }).trim();
  } catch { return ''; }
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
      if (plat === 'win32') { const s = queryWin().log?.Size || queryWin().disk?.Size; if (s) return Number((s / 1073741824).toFixed(2)); }
      try { const st = fs.statfsSync('.'); return Number(((st.blocks * st.bsize) / 1073741824).toFixed(2)); } catch { return 0; }
    },
    ssd_free_gb: () => {
      if (plat === 'win32') { const f = queryWin().log?.FreeSpace; if (f) return Number((f / 1073741824).toFixed(2)); }
      try { const st = fs.statfsSync('.'); return Number(((st.bavail * st.bsize) / 1073741824).toFixed(2)); } catch { return 0; }
    },
    gpu_name: () => {
      if (plat === 'win32') return queryWin().gpu?.Name || 'Host GPU';
      const nvsmi = runCmdSafe('nvidia-smi --query-gpu=name --format=csv,noheader');
      if (nvsmi) return nvsmi.split('\n')[0].trim();
      if (plat === 'linux') {
        try {
          for (const d of fs.readdirSync('/sys/class/drm')) {
            const vp = `/sys/class/drm/${d}/device/vendor`, dp = `/sys/class/drm/${d}/device/device`;
            if (fs.existsSync(vp) && fs.existsSync(dp)) return `PCI GPU (${fs.readFileSync(vp, 'utf8').trim()}:${fs.readFileSync(dp, 'utf8').trim()})`;
          }
        } catch {}
      }
      return 'Host Display Adapter';
    },
    gpu_vram_mb: () => {
      if (plat === 'win32' && queryWin().gpu?.AdapterRAM) return Math.round(queryWin().gpu.AdapterRAM / 1048576);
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
    if (fs.existsSync(path.join(dir, 'lityx_ai.cpp')) && fs.existsSync(path.join(dir, 'lityx_ai_main.cpp'))) return dir;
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
  const srcPacks = path.join(rtDir, 'lityx_knowledge_packs.hpp');
  const mtimeKey = [srcMain, srcEngine, srcHdr, srcPacks]
    .map((p) => { try { const s = fs.statSync(p); return `${Math.trunc(s.mtimeMs)}:${s.size}`; } catch { return '0'; } })
    .join('_').replace(/[^a-zA-Z0-9_]/g, '') + `_${process.platform}_${process.arch}_avx2fma_gpu_v7_automl`;
  const binExt = process.platform === 'win32' ? '.exe' : '';
  let hash = 2166136261;
  for (let i = 0; i < mtimeKey.length; i++) hash = ((hash ^ mtimeKey.charCodeAt(i)) * 16777619) >>> 0;
  const cachedBin = path.join(os.tmpdir(), `lityx-ai-engine-${hash.toString(16)}${binExt}`);
  if (fs.existsSync(cachedBin)) return cachedBin;

  const cc = findCxxCompiler();
  if (!cc) {
    if (throwOnError) throw new Error('A C++17 compiler (g++ or clang++) is required to compile Lityx native AI training engine.');
    return null;
  }
  const linkerFlags = process.platform === 'linux' ? ['-pthread', '-ldl', '-lm']
    : process.platform === 'darwin' ? ['-pthread', '-lm']
    : (process.platform === 'win32' && cc !== 'cl') ? ['-pthread'] : [];
  const optProfiles = [
    ['-std=c++17', '-O3', '-march=native', '-fno-math-errno', '-ffp-contract=fast', '-funroll-loops', '-fomit-frame-pointer'],
    ['-std=c++17', '-O3', '-fno-math-errno', '-ffp-contract=fast', '-funroll-loops', '-fomit-frame-pointer'],
    ['-std=c++17', '-O3'],
  ];
  let lastBuild = null;
  for (const flags of optProfiles) {
    lastBuild = cp.spawnSync(cc, [...flags, srcEngine, srcMain, '-o', cachedBin, ...linkerFlags], { encoding: 'utf8' });
    if (lastBuild.status === 0) return cachedBin;
  }
  if (throwOnError) throw new Error(`Failed to compile Lityx C++ AI engine:\n${(lastBuild && (lastBuild.stderr || lastBuild.stdout)) || 'unknown compiler error'}`);
  return null;
}

// ============================================================================
// RUNTIME ENVIRONMENT (STDLIB + WORKER BRIDGE + GAME + NET + REMOTE)
// ============================================================================
function createRuntimeEnv(baseDir, deps) {
  const { resolveImportTarget, normalizeKnowledgePackName, computeTypeMetrics } = deps;
  const canvases = new Map();
  const windows = new Map();
  const aiModels = new Map();
  let nextAiId = 1;
  let nextCanvasId = 1;
  let nextWinId = 1;
  let randState = 0x853c49e6748fea9bn;
  const nextRandU64 = () => {
    randState = BigInt.asUintN(64, randState + 0x9e3779b97f4a7c15n);
    let z = randState;
    z = BigInt.asUintN(64, (z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n);
    z = BigInt.asUintN(64, (z ^ (z >> 27n)) * 0x94d049bb133111ebn);
    return BigInt.asUintN(64, z ^ (z >> 31n));
  };

  // Lazy I/O Worker Bridge (SharedArrayBuffer + Atomics.wait)
  let ioWorker = null;
  let ioCtrl = null;
  let ioDataBuf = null;
  let ioOverflowPort = null;
  const callIo = (op, args = {}) => {
    if (!ioWorker) {
      const ctrlBuf = new SharedArrayBuffer(64);
      ioDataBuf = new SharedArrayBuffer(4 * 1024 * 1024);
      ioCtrl = new Int32Array(ctrlBuf);
      const chan = new MessageChannel();
      ioOverflowPort = chan.port1;
      ioWorker = new Worker(path.join(__dirname, 'lityx-io-worker.js'), {
        workerData: { ctrlBuf, dataBuf: ioDataBuf, overflowPort: chan.port2 },
        transferList: [chan.port2],
      });
    }
    Atomics.store(ioCtrl, 1, 0);
    ioWorker.postMessage({ op, args });
    Atomics.wait(ioCtrl, 1, 0);
    const status = Atomics.load(ioCtrl, 2);
    const len = Atomics.load(ioCtrl, 4);
    if (status !== 0) {
      const errMsg = Buffer.from(ioDataBuf, 0, Math.max(0, len)).toString('utf8');
      throw new Error(errMsg || 'I/O worker error');
    }
    if (len === -1) {
      const msg = receiveMessageOnPort(ioOverflowPort);
      return JSON.parse(msg.message.overflow);
    }
    return JSON.parse(Buffer.from(ioDataBuf, 0, len).toString('utf8'));
  };

  let _hw = null;
  const hwProxy = {};
  for (const k of ['cpu_name','cpu_cores','cpu_threads','cpu_arch','cpu_freq_mhz','cpu_temp_c','ram_total_mb','ram_free_mb','ram_used_mb','ssd_model','ssd_total_gb','ssd_free_gb','gpu_name','gpu_vram_mb','gpu_temp_c','cooler_fan_rpm']) {
    hwProxy[k] = (...a) => { if (!_hw) _hw = getHardwareProvider(); return _hw[k](...a); };
  }

  let sleepCtrl = null;
  const syncSleep = (ms) => {
    const t = Math.trunc(Number(ms));
    if (t <= 0) return;
    if (!sleepCtrl) sleepCtrl = new Int32Array(new SharedArrayBuffer(4));
    Atomics.wait(sleepCtrl, 0, 0, t);
  };

  const formatVal = (v) => {
    if (v === null || v === undefined) return 'null';
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return String(v);
    if (Array.isArray(v)) {
      if (v.__tuple) return `(${v.map(formatVal).join(', ')})`;
      return `[${v.map(formatVal).join(', ')}]`;
    }
    if (v instanceof Map && v.__lityxMap) {
      const parts = [];
      for (const [mk, mv] of v.entries()) parts.push(`${JSON.stringify(mk)}: ${formatVal(mv)}`);
      return `{${parts.join(', ')}}`;
    }
    if (typeof v === 'object') {
      if (v.__struct === 'Vec2') return `Vec2(${v.x}, ${v.y})`;
      if (v.__struct === 'Rect') return `Rect(${v.x}, ${v.y}, ${v.w}, ${v.h})`;
      return JSON.stringify(v);
    }
    return String(v);
  };

  // Remote RPC server handler & security state (main thread side)
  const remoteServerMeta = new Map();
  let lastHttpStatus = 0;
  let lastRemoteOk = true;
  let lastRemoteErr = '';

  const stdlib = {
    io: {
      print: (v) => process.stdout.write(formatVal(v)),
      println: (v) => process.stdout.write(formatVal(v) + '\n'),
      eprint: (v) => process.stderr.write(formatVal(v)),
      print_int: (v) => process.stdout.write(Math.trunc(Number(v)) + '\n'),
      print_float: (v) => process.stdout.write(Number(v) + '\n'),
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
      abs: Math.abs, fabs: Math.abs, min: Math.min, max: Math.max,
      clamp: (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x),
      fmin: Math.min, fmax: Math.max,
      fclamp: (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x),
      sqrt: Math.sqrt, pow: Math.pow, sin: Math.sin, cos: Math.cos, tan: Math.tan,
      asin: Math.asin, acos: Math.acos, atan2: Math.atan2,
      floor: Math.floor, ceil: Math.ceil, round: Math.round,
      log: Math.log, log2: Math.log2, log10: Math.log10, exp: Math.exp,
    },
    time: {
      now_ms: () => Date.now(),
      now_ns: () => Number(process.hrtime.bigint()),
      sleep_ms: syncSleep,
      unix_ms: () => Date.now(),
      unix_sec: () => Math.floor(Date.now() / 1000),
      format_iso: (ms) => new Date(ms === undefined ? Date.now() : Number(ms)).toISOString(),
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
      cpu_pause: () => {}, cpu_halt: () => {}, cli: () => {}, sti: () => {},
    },
    hw: hwProxy,
    os: {
      name: () => os.type(), arch: () => os.arch(), hostname: () => os.hostname(),
      arg_count: () => Math.max(0, process.argv.length - 4),
      arg: (idx) => process.argv[4 + Number(idx)] || '',
      exit: (c) => process.exit(Number(c) || 0),
      env_get: (k) => process.env[String(k)] || '',
      exec: (cmd) => {
        try { cp.execSync(String(cmd), { stdio: 'inherit', cwd: baseDir }); return 0; }
        catch (err) { return typeof err.status === 'number' ? err.status : 1; }
      },
      exec_output: (cmd) => {
        try { return cp.execSync(String(cmd), { encoding: 'utf8', cwd: baseDir }); }
        catch (err) { return (err.stdout || '').toString(); }
      },
    },
    fs: {
      exists: (p) => fs.existsSync(path.resolve(baseDir, String(p))),
      write_text: (p, d) => { fs.writeFileSync(path.resolve(baseDir, String(p)), String(d), 'utf8'); return true; },
      append_text: (p, d) => { fs.appendFileSync(path.resolve(baseDir, String(p)), String(d), 'utf8'); return true; },
      write_bytes: (p, buf, len) => {
        const data = Buffer.isBuffer(buf) ? buf.subarray(0, Number(len)) : Buffer.from(String(buf));
        fs.writeFileSync(path.resolve(baseDir, String(p)), data);
        return true;
      },
      read_text: (p) => fs.readFileSync(path.resolve(baseDir, String(p)), 'utf8'),
      read_lines: (p) => fs.readFileSync(path.resolve(baseDir, String(p)), 'utf8').split(/\r?\n/),
      mkdir: (p) => { fs.mkdirSync(path.resolve(baseDir, String(p)), { recursive: true }); return true; },
      remove: (p) => { fs.unlinkSync(path.resolve(baseDir, String(p))); return true; },
      file_size: (p) => fs.statSync(path.resolve(baseDir, String(p))).size,
      list_dir: (p) => fs.readdirSync(path.resolve(baseDir, String(p))),
      is_dir: (p) => { try { return fs.statSync(path.resolve(baseDir, String(p))).isDirectory(); } catch { return false; } },
      copy_file: (src, dst) => { fs.copyFileSync(path.resolve(baseDir, String(src)), path.resolve(baseDir, String(dst))); return true; },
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
      replace: (s, from, to) => String(s).split(String(from)).join(String(to)),
      split: (s, sep) => String(s).split(String(sep)),
      join: (arr, sep) => (Array.isArray(arr) ? arr.map(formatVal).join(String(sep)) : ''),
      repeat: (s, n) => String(s).repeat(Math.max(0, Math.trunc(Number(n)))),
      pad_left: (s, w, ch = ' ') => String(s).padStart(Number(w), String(ch)),
      char_at: (s, i) => String(s).charAt(Math.trunc(Number(i))),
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
        const width = w | 0, height = h | 0;
        if (width <= 0 || height <= 0) return { __struct: 'Canvas', id: 0, width: 0, height: 0 };
        canvases.set(id, { width, height, rgba: Buffer.alloc(width * height * 4, 0) });
        return { __struct: 'Canvas', id, width, height };
      },
      clear: (c, r, g, b, a = 255) => {
        const cv = canvases.get(c.id); if (!cv) return;
        const rr = r & 255, gg = g & 255, bb = b & 255, aa = a & 255;
        const buf = cv.rgba;
        const packed = ((aa << 24) | (bb << 16) | (gg << 8) | rr) >>> 0;
        const u32 = new Uint32Array(buf.buffer, buf.byteOffset, buf.byteLength >>> 2);
        u32.fill(packed);
      },
      set_pixel: (c, x, y, r, g, b, a = 255) => {
        const cv = canvases.get(c.id); if (!cv) return;
        const px = x | 0, py = y | 0;
        if (px < 0 || py < 0 || px >= cv.width || py >= cv.height) return;
        const idx = (py * cv.width + px) * 4;
        cv.rgba[idx] = r & 255; cv.rgba[idx + 1] = g & 255; cv.rgba[idx + 2] = b & 255; cv.rgba[idx + 3] = a & 255;
      },
      get_pixel: (c, x, y) => {
        const cv = canvases.get(c.id); if (!cv) return 0;
        const px = x | 0, py = y | 0;
        if (px < 0 || py < 0 || px >= cv.width || py >= cv.height) return 0;
        const idx = (py * cv.width + px) * 4;
        return ((cv.rgba[idx] << 24) | (cv.rgba[idx + 1] << 16) | (cv.rgba[idx + 2] << 8) | cv.rgba[idx + 3]) >>> 0;
      },
      fill_rect: (c, x, y, w, h, r, g, b, a = 255) => {
        const cv = canvases.get(c.id); if (!cv) return;
        const x0 = Math.max(0, x | 0), y0 = Math.max(0, y | 0);
        const x1 = Math.min(cv.width, (x | 0) + (w | 0)), y1 = Math.min(cv.height, (y | 0) + (h | 0));
        const rr = r & 255, gg = g & 255, bb = b & 255, aa = a & 255;
        const stride = cv.width, buf = cv.rgba;
        for (let py = y0; py < y1; py++) {
          let off = (py * stride + x0) * 4;
          for (let px = x0; px < x1; px++) {
            buf[off] = rr; buf[off + 1] = gg; buf[off + 2] = bb; buf[off + 3] = aa;
            off += 4;
          }
        }
      },
      draw_rect: (c, x, y, w, h, r, g, b, a = 255) => {
        const xi = x | 0, yi = y | 0, wi = w | 0, hi = h | 0;
        if (wi <= 0 || hi <= 0) return;
        stdlib.gfx.fill_rect(c, xi, yi, wi, 1, r, g, b, a);
        stdlib.gfx.fill_rect(c, xi, yi + hi - 1, wi, 1, r, g, b, a);
        stdlib.gfx.fill_rect(c, xi, yi, 1, hi, r, g, b, a);
        stdlib.gfx.fill_rect(c, xi + wi - 1, yi, 1, hi, r, g, b, a);
      },
      draw_line: (c, x0, y0, x1, y1, r, g, b, a = 255) => {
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
      draw_circle: (c, cx, cy, rad, r, g, b, a = 255) => {
        const cv = canvases.get(c.id); if (!cv) return;
        const cr = rad | 0, ccx = cx | 0, ccy = cy | 0, r2 = cr * cr;
        const rr = r & 255, gg = g & 255, bb = b & 255, aa = a & 255;
        const y0 = Math.max(0, ccy - cr), y1 = Math.min(cv.height - 1, ccy + cr);
        for (let py = y0; py <= y1; py++) {
          const dy = py - ccy;
          const dxMax = Math.floor(Math.sqrt(r2 - dy * dy));
          const x0 = Math.max(0, ccx - dxMax), x1 = Math.min(cv.width - 1, ccx + dxMax);
          let off = (py * cv.width + x0) * 4;
          for (let px = x0; px <= x1; px++) {
            cv.rgba[off] = rr; cv.rgba[off + 1] = gg; cv.rgba[off + 2] = bb; cv.rgba[off + 3] = aa;
            off += 4;
          }
        }
      },
      draw_circle_outline: (c, cx, cy, rad, r, g, b, a = 255) => {
        let x = rad | 0, y = 0, err = 1 - x;
        const ccx = cx | 0, ccy = cy | 0;
        while (x >= y) {
          stdlib.gfx.set_pixel(c, ccx + x, ccy + y, r, g, b, a);
          stdlib.gfx.set_pixel(c, ccx + y, ccy + x, r, g, b, a);
          stdlib.gfx.set_pixel(c, ccx - y, ccy + x, r, g, b, a);
          stdlib.gfx.set_pixel(c, ccx - x, ccy + y, r, g, b, a);
          stdlib.gfx.set_pixel(c, ccx - x, ccy - y, r, g, b, a);
          stdlib.gfx.set_pixel(c, ccx - y, ccy - x, r, g, b, a);
          stdlib.gfx.set_pixel(c, ccx + y, ccy - x, r, g, b, a);
          stdlib.gfx.set_pixel(c, ccx + x, ccy - y, r, g, b, a);
          y++;
          if (err < 0) err += 2 * y + 1;
          else { x--; err += 2 * (y - x) + 1; }
        }
      },
      fill_triangle: (c, x0, y0, x1, y1, x2, y2, r, g, b, a = 255) => {
        const cv = canvases.get(c.id); if (!cv) return;
        const minX = Math.max(0, Math.min(x0, x1, x2) | 0);
        const maxX = Math.min(cv.width - 1, Math.max(x0, x1, x2) | 0);
        const minY = Math.max(0, Math.min(y0, y1, y2) | 0);
        const maxY = Math.min(cv.height - 1, Math.max(y0, y1, y2) | 0);
        const edge = (ax, ay, bx, by, px, py) => (px - ax) * (by - ay) - (py - ay) * (bx - ax);
        const area = edge(x0, y0, x1, y1, x2, y2);
        if (area === 0) return;
        const sign = area > 0 ? 1 : -1;
        const rr = r & 255, gg = g & 255, bb = b & 255, aa = a & 255;
        for (let py = minY; py <= maxY; py++) {
          for (let px = minX; px <= maxX; px++) {
            const w0 = edge(x1, y1, x2, y2, px, py) * sign;
            const w1 = edge(x2, y2, x0, y0, px, py) * sign;
            const w2 = edge(x0, y0, x1, y1, px, py) * sign;
            if (w0 >= 0 && w1 >= 0 && w2 >= 0) {
              const off = (py * cv.width + px) * 4;
              cv.rgba[off] = rr; cv.rgba[off + 1] = gg; cv.rgba[off + 2] = bb; cv.rgba[off + 3] = aa;
            }
          }
        }
      },
      blit: (dst, src, dx, dy) => {
        const scv = canvases.get(src.id);
        if (!scv) return;
        stdlib.gfx.blit_region(dst, src, 0, 0, scv.width, scv.height, dx, dy);
      },
      blit_region: (dst, src, sx, sy, sw, sh, dx, dy) => {
        const dcv = canvases.get(dst.id), scv = canvases.get(src.id);
        if (!dcv || !scv) return;
        const sx0 = sx | 0, sy0 = sy | 0, swi = sw | 0, shi = sh | 0, dx0 = dx | 0, dy0 = dy | 0;
        for (let y = 0; y < shi; y++) {
          const srcY = sy0 + y, dstY = dy0 + y;
          if (srcY < 0 || srcY >= scv.height || dstY < 0 || dstY >= dcv.height) continue;
          for (let x = 0; x < swi; x++) {
            const srcX = sx0 + x, dstX = dx0 + x;
            if (srcX < 0 || srcX >= scv.width || dstX < 0 || dstX >= dcv.width) continue;
            const sOff = (srcY * scv.width + srcX) * 4;
            const sa = scv.rgba[sOff + 3];
            if (sa === 0) continue;
            const dOff = (dstY * dcv.width + dstX) * 4;
            if (sa === 255) {
              dcv.rgba[dOff] = scv.rgba[sOff]; dcv.rgba[dOff + 1] = scv.rgba[sOff + 1];
              dcv.rgba[dOff + 2] = scv.rgba[sOff + 2]; dcv.rgba[dOff + 3] = 255;
            } else {
              const inv = 255 - sa;
              dcv.rgba[dOff] = (scv.rgba[sOff] * sa + dcv.rgba[dOff] * inv) >> 8;
              dcv.rgba[dOff + 1] = (scv.rgba[sOff + 1] * sa + dcv.rgba[dOff + 1] * inv) >> 8;
              dcv.rgba[dOff + 2] = (scv.rgba[sOff + 2] * sa + dcv.rgba[dOff + 2] * inv) >> 8;
              dcv.rgba[dOff + 3] = Math.min(255, dcv.rgba[dOff + 3] + sa);
            }
          }
        }
      },
      draw_text: (c, x, y, text, r, g, b, a = 255, scale = 1) => {
        const sc = Math.max(1, scale | 0);
        let curX = x | 0;
        const curY = y | 0;
        for (const ch of String(text)) {
          if (ch === '\n') { curX = x | 0; continue; }
          const glyph = FONT_5X7[ch] || FONT_5X7[' '];
          for (let col = 0; col < 5; col++) {
            const bits = glyph[col];
            for (let row = 0; row < 7; row++) {
              if ((bits >> row) & 1) {
                if (sc === 1) stdlib.gfx.set_pixel(c, curX + col, curY + row, r, g, b, a);
                else stdlib.gfx.fill_rect(c, curX + col * sc, curY + row * sc, sc, sc, r, g, b, a);
              }
            }
          }
          curX += 6 * sc;
        }
      },
      to_ansi: (c) => {
        const cv = canvases.get(c.id); if (!cv) return '';
        let out = '';
        for (let y = 0; y < cv.height; y += 2) {
          for (let x = 0; x < cv.width; x++) {
            const tOff = (y * cv.width + x) * 4;
            const tr = cv.rgba[tOff], tg = cv.rgba[tOff + 1], tb = cv.rgba[tOff + 2];
            if (y + 1 < cv.height) {
              const bOff = ((y + 1) * cv.width + x) * 4;
              out += `\x1b[38;2;${tr};${tg};${tb}m\x1b[48;2;${cv.rgba[bOff]};${cv.rgba[bOff + 1]};${cv.rgba[bOff + 2]}m\u2580`;
            } else {
              out += `\x1b[38;2;${tr};${tg};${tb}m\u2580`;
            }
          }
          out += '\x1b[0m\n';
        }
        return out;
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
    game: {
      create_window: (title, width, height, targetFps = 60) => {
        const canvas = stdlib.gfx.create(width, height);
        const id = nextWinId++;
        const fps = Math.max(1, Number(targetFps) || 60);
        windows.set(id, {
          id, title: String(title || 'Lityx 2D Game'),
          width: canvas.width, height: canvas.height, canvas,
          targetFps: fps, frameMs: 1000 / fps, open: true,
          lastFrameTime: Date.now(), dt: 1 / fps, fps,
          keysDown: new Set(), mouseX: 0, mouseY: 0, mouseDown: false,
          liveId: 0, liveUrl: '',
        });
        return { __struct: 'Window', id, width: canvas.width, height: canvas.height, canvas_id: canvas.id };
      },
      open_live: (win, port = 0) => {
        const w = windows.get(win.id); if (!w) return '';
        const res = callIo('game_open_live', { title: w.title, width: w.width, height: w.height, port: Number(port) || 0 });
        w.liveId = res.id;
        w.liveUrl = `http://127.0.0.1:${res.port}/`;
        return w.liveUrl;
      },
      is_open: (win) => { const w = windows.get(win.id); return Boolean(w && w.open); },
      close: (win) => {
        const w = windows.get(win.id); if (!w) return;
        w.open = false;
        if (w.liveId) { callIo('game_close_live', { id: w.liveId }); w.liveId = 0; }
        stdlib.gfx.destroy(w.canvas);
      },
      clear: (win, r, g, b, a = 255) => { const w = windows.get(win.id); if (w) stdlib.gfx.clear(w.canvas, r, g, b, a); },
      fill_rect: (win, x, y, width, height, r, g, b, a = 255) => { const w = windows.get(win.id); if (w) stdlib.gfx.fill_rect(w.canvas, x, y, width, height, r, g, b, a); },
      draw_rect: (win, x, y, width, height, r, g, b, a = 255) => { const w = windows.get(win.id); if (w) stdlib.gfx.draw_rect(w.canvas, x, y, width, height, r, g, b, a); },
      draw_circle: (win, cx, cy, rad, r, g, b, a = 255) => { const w = windows.get(win.id); if (w) stdlib.gfx.draw_circle(w.canvas, cx, cy, rad, r, g, b, a); },
      draw_circle_outline: (win, cx, cy, rad, r, g, b, a = 255) => { const w = windows.get(win.id); if (w) stdlib.gfx.draw_circle_outline(w.canvas, cx, cy, rad, r, g, b, a); },
      draw_line: (win, x0, y0, x1, y1, r, g, b, a = 255) => { const w = windows.get(win.id); if (w) stdlib.gfx.draw_line(w.canvas, x0, y0, x1, y1, r, g, b, a); },
      fill_triangle: (win, x0, y0, x1, y1, x2, y2, r, g, b, a = 255) => { const w = windows.get(win.id); if (w) stdlib.gfx.fill_triangle(w.canvas, x0, y0, x1, y1, x2, y2, r, g, b, a); },
      draw_text: (win, x, y, text, r, g, b, a = 255, scale = 1) => { const w = windows.get(win.id); if (w) stdlib.gfx.draw_text(w.canvas, x, y, text, r, g, b, a, scale); },
      blit: (win, sprite, x, y) => { const w = windows.get(win.id); if (w) stdlib.gfx.blit(w.canvas, sprite, x, y); },
      blit_region: (win, sprite, sx, sy, sw, sh, dx, dy) => { const w = windows.get(win.id); if (w) stdlib.gfx.blit_region(w.canvas, sprite, sx, sy, sw, sh, dx, dy); },
      present: (win) => {
        const w = windows.get(win.id); if (!w || !w.open) return;
        if (w.liveId) {
          const cv = canvases.get(w.canvas.id);
          const evs = callIo('game_push_frame', { id: w.liveId, rgbaB64: cv ? cv.rgba.toString('base64') : '' });
          for (const ev of evs) {
            if (ev.type === 'key') {
              const k = String(ev.key || '').toLowerCase();
              if (ev.down) w.keysDown.add(k); else w.keysDown.delete(k);
            } else if (ev.type === 'mouse') { w.mouseX = ev.x | 0; w.mouseY = ev.y | 0; }
            else if (ev.type === 'mousedown') { w.mouseDown = Boolean(ev.down); }
          }
        }
        const now = Date.now();
        const elapsed = now - w.lastFrameTime;
        if (elapsed < w.frameMs) {
          syncSleep(w.frameMs - elapsed);
        }
        const after = Date.now();
        const total = Math.max(1, after - w.lastFrameTime);
        w.dt = total / 1000;
        w.fps = 1000 / total;
        w.lastFrameTime = after;
      },
      fps: (win) => { const w = windows.get(win.id); return w ? Number(w.fps.toFixed(1)) : 0; },
      dt: (win) => { const w = windows.get(win.id); return w ? w.dt : 0; },
      key_down: (win, key) => { const w = windows.get(win.id); return w ? w.keysDown.has(String(key).toLowerCase()) : false; },
      inject_key: (win, key, down) => {
        const w = windows.get(win.id); if (!w) return;
        const k = String(key).toLowerCase();
        if (down) w.keysDown.add(k); else w.keysDown.delete(k);
      },
      mouse_x: (win) => { const w = windows.get(win.id); return w ? w.mouseX : 0; },
      mouse_y: (win) => { const w = windows.get(win.id); return w ? w.mouseY : 0; },
      mouse_down: (win) => { const w = windows.get(win.id); return w ? w.mouseDown : false; },
      save_frame: (win, p) => { const w = windows.get(win.id); return w ? stdlib.gfx.save_png(w.canvas, p) : false; },
      render_ansi: (win) => { const w = windows.get(win.id); return w ? stdlib.gfx.to_ansi(w.canvas) : ''; },
      aabb_overlap: (x1, y1, w1, h1, x2, y2, w2, h2) => (x1 < x2 + w2 && x1 + w1 > x2 && y1 < y2 + h2 && y1 + h1 > y2),
      circle_overlap: (x1, y1, r1, x2, y2, r2) => {
        const dx = x1 - x2, dy = y1 - y2, rr = r1 + r2;
        return (dx * dx + dy * dy) <= (rr * rr);
      },
      point_in_rect: (px, py, rx, ry, rw, rh) => (px >= rx && px <= rx + rw && py >= ry && py <= ry + rh),
      lerp: (a, b, t) => a + (b - a) * t,
      clamp_f: (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x),
      dist: (x1, y1, x2, y2) => Math.hypot(x2 - x1, y2 - y1),
    },
    net: {
      tcp_listen: (host, port) => callIo('tcp_listen', { host: String(host || '0.0.0.0'), port: Number(port) || 0 }).id,
      tcp_accept: (srvId, timeoutMs = 0) => callIo('tcp_accept', { serverId: Number(srvId), timeoutMs: Number(timeoutMs) || 0 }),
      tcp_connect: (host, port, timeoutMs = 5000) => callIo('tcp_connect', { host: String(host || '127.0.0.1'), port: Number(port), timeoutMs: Number(timeoutMs) || 5000 }),
      tcp_send: (sockId, data) => callIo('tcp_send', { sockId: Number(sockId), data: String(data) }),
      tcp_recv: (sockId, maxBytes = 65536, timeoutMs = 5000) => callIo('tcp_recv', { sockId: Number(sockId), maxBytes: Number(maxBytes) || 65536, timeoutMs: Number(timeoutMs) || 0 }),
      tcp_send_msg: (sockId, msg) => callIo('tcp_send_msg', { sockId: Number(sockId), msg: String(msg) }),
      tcp_recv_msg: (sockId, timeoutMs = 5000) => callIo('tcp_recv_msg', { sockId: Number(sockId), timeoutMs: Number(timeoutMs) || 0 }),
      tcp_close: (id) => callIo('tcp_close', { id: Number(id) }),
      port: (id) => callIo('get_port', { id: Number(id) }),
      udp_bind: (host, port) => callIo('udp_bind', { host: String(host || '0.0.0.0'), port: Number(port) || 0 }).id,
      udp_send: (sockId, host, port, data) => callIo('udp_send', { sockId: Number(sockId), host: String(host || '127.0.0.1'), port: Number(port), data: String(data) }),
      udp_recv: (sockId, timeoutMs = 5000) => callIo('udp_recv', { sockId: Number(sockId), timeoutMs: Number(timeoutMs) || 0 }).data,
      udp_last_peer: () => callIo('udp_last_peer', {}),
      udp_close: (sockId) => callIo('udp_close', { sockId: Number(sockId) }),
      http_get: (url) => {
        const res = callIo('http_request', { method: 'GET', url: String(url) });
        lastHttpStatus = res.status;
        return res.body;
      },
      http_post: (url, body, contentType = 'application/json') => {
        const res = callIo('http_request', { method: 'POST', url: String(url), body: String(body), headers: { 'Content-Type': String(contentType) } });
        lastHttpStatus = res.status;
        return res.body;
      },
      http_status: () => lastHttpStatus,
      resolve: (hostname) => callIo('resolve', { hostname: String(hostname) }),
      local_ip: () => {
        const ifaces = os.networkInterfaces();
        for (const list of Object.values(ifaces)) {
          for (const item of list || []) {
            if (item && item.family === 'IPv4' && !item.internal) return item.address;
          }
        }
        return '127.0.0.1';
      },
      ping_tcp: (host, port, timeoutMs = 2000) => callIo('ping_tcp', { host: String(host), port: Number(port), timeoutMs: Number(timeoutMs) || 2000 }),
    },
    remote: {
      serve: (host, port, secret) => {
        const res = callIo('remote_serve', { host: String(host || '127.0.0.1'), port: Number(port) || 0, secret: String(secret || '') });
        remoteServerMeta.set(res.id, { actions: new Map(), commands: new Map(), fileRoot: null });
        return res.id;
      },
      port: (srvId) => callIo('get_port', { id: Number(srvId) }),
      allow_action: (srvId, actionName, handlerFn) => {
        const meta = remoteServerMeta.get(Number(srvId));
        if (!meta || typeof handlerFn !== 'function') return false;
        meta.actions.set(String(actionName), handlerFn);
        return true;
      },
      allow_command: (srvId, alias, exePath) => {
        const meta = remoteServerMeta.get(Number(srvId));
        if (!meta) return false;
        meta.commands.set(String(alias), String(exePath));
        return true;
      },
      set_file_root: (srvId, rootDir) => {
        const meta = remoteServerMeta.get(Number(srvId));
        if (!meta) return false;
        const abs = path.resolve(baseDir, String(rootDir));
        fs.mkdirSync(abs, { recursive: true });
        meta.fileRoot = abs;
        return true;
      },
      poll: (srvId, timeoutMs = 50) => {
        const meta = remoteServerMeta.get(Number(srvId));
        if (!meta) return 0;
        const batch = callIo('remote_take_pending', { srvId: Number(srvId), timeoutMs: Number(timeoutMs) || 0 });
        for (const item of batch) {
          try {
            if (item.kind === 'action') {
              const fn = meta.actions.get(item.action);
              if (!fn) {
                callIo('remote_send_reply', { srvId: Number(srvId), reqId: item.reqId, ok: false, error: `Forbidden: action '${item.action}' is not allowlisted` });
              } else {
                const out = fn(item.payload);
                callIo('remote_send_reply', { srvId: Number(srvId), reqId: item.reqId, ok: true, data: out === undefined ? '' : formatVal(out) });
              }
            } else if (item.kind === 'exec') {
              const exe = meta.commands.get(item.action);
              if (!exe) {
                callIo('remote_send_reply', { srvId: Number(srvId), reqId: item.reqId, ok: false, error: `Forbidden: command alias '${item.action}' is not allowlisted` });
              } else {
                const argList = item.payload ? JSON.parse(item.payload) : [];
                const argsArr = Array.isArray(argList) ? argList.map(String) : [];
                const stdout = cp.execFileSync(exe, argsArr, { encoding: 'utf8', shell: false, timeout: 10000, cwd: baseDir });
                callIo('remote_send_reply', { srvId: Number(srvId), reqId: item.reqId, ok: true, data: stdout });
              }
            } else if (item.kind === 'file_put' || item.kind === 'file_get') {
              if (!meta.fileRoot) {
                callIo('remote_send_reply', { srvId: Number(srvId), reqId: item.reqId, ok: false, error: 'Forbidden: file transfer root is not configured' });
              } else {
                const rel = String(item.action || '');
                const target = path.resolve(meta.fileRoot, rel);
                const boundary = meta.fileRoot.endsWith(path.sep) ? meta.fileRoot : meta.fileRoot + path.sep;
                if (target !== meta.fileRoot && !target.startsWith(boundary)) {
                  callIo('remote_send_reply', { srvId: Number(srvId), reqId: item.reqId, ok: false, error: 'Forbidden: path traversal outside sandbox root' });
                } else if (item.kind === 'file_put') {
                  fs.mkdirSync(path.dirname(target), { recursive: true });
                  fs.writeFileSync(target, Buffer.from(item.payload, 'base64'));
                  callIo('remote_send_reply', { srvId: Number(srvId), reqId: item.reqId, ok: true, data: String(fs.statSync(target).size) });
                } else {
                  if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) {
                    callIo('remote_send_reply', { srvId: Number(srvId), reqId: item.reqId, ok: false, error: 'File not found' });
                  } else {
                    const b64 = fs.readFileSync(target).toString('base64');
                    callIo('remote_send_reply', { srvId: Number(srvId), reqId: item.reqId, ok: true, data: b64 });
                  }
                }
              }
            } else {
              callIo('remote_send_reply', { srvId: Number(srvId), reqId: item.reqId, ok: false, error: `Unknown request kind '${item.kind}'` });
            }
          } catch (err) {
            callIo('remote_send_reply', { srvId: Number(srvId), reqId: item.reqId, ok: false, error: err && err.message ? err.message : String(err) });
          }
        }
        return batch.length;
      },
      stop: (srvId) => { remoteServerMeta.delete(Number(srvId)); return callIo('remote_stop', { srvId: Number(srvId) }); },
      connect: (host, port, secret, timeoutMs = 5000) => {
        const sockId = callIo('tcp_connect', { host: String(host || '127.0.0.1'), port: Number(port), timeoutMs: Number(timeoutMs) || 5000 });
        if (!sockId) return 0;
        return { __struct: 'RemoteConn', sockId, secret: String(secret || '') };
      },
      ping: (conn) => {
        if (!conn || !conn.sockId) { lastRemoteOk = false; lastRemoteErr = 'Invalid connection'; return false; }
        const res = callIo('remote_request', { sockId: conn.sockId, secret: conn.secret, kind: 'ping', action: '', payload: '' });
        lastRemoteOk = Boolean(res.ok); lastRemoteErr = res.error || '';
        return Boolean(res.ok && res.data === 'pong');
      },
      sys_info: (conn) => {
        if (!conn || !conn.sockId) { lastRemoteOk = false; lastRemoteErr = 'Invalid connection'; return ''; }
        const res = callIo('remote_request', { sockId: conn.sockId, secret: conn.secret, kind: 'sys_info', action: '', payload: '' });
        lastRemoteOk = Boolean(res.ok); lastRemoteErr = res.error || '';
        return res.ok ? String(res.data || '') : '';
      },
      call: (conn, action, payload = '') => {
        if (!conn || !conn.sockId) { lastRemoteOk = false; lastRemoteErr = 'Invalid connection'; return ''; }
        const res = callIo('remote_request', { sockId: conn.sockId, secret: conn.secret, kind: 'action', action: String(action), payload: String(payload) });
        lastRemoteOk = Boolean(res.ok); lastRemoteErr = res.error || '';
        return res.ok ? String(res.data || '') : '';
      },
      exec: (conn, alias, argsJsonOrStr = '[]') => {
        if (!conn || !conn.sockId) { lastRemoteOk = false; lastRemoteErr = 'Invalid connection'; return ''; }
        let argPayload = '[]';
        const s = String(argsJsonOrStr || '').trim();
        if (s.startsWith('[')) argPayload = s;
        else if (s.length > 0) argPayload = JSON.stringify(s.split(/\s+/));
        const res = callIo('remote_request', { sockId: conn.sockId, secret: conn.secret, kind: 'exec', action: String(alias), payload: argPayload });
        lastRemoteOk = Boolean(res.ok); lastRemoteErr = res.error || '';
        return res.ok ? String(res.data || '') : '';
      },
      send_file: (conn, localPath, remoteRelPath) => {
        if (!conn || !conn.sockId) { lastRemoteOk = false; lastRemoteErr = 'Invalid connection'; return false; }
        const absLocal = path.resolve(baseDir, String(localPath));
        const b64 = fs.readFileSync(absLocal).toString('base64');
        const res = callIo('remote_request', { sockId: conn.sockId, secret: conn.secret, kind: 'file_put', action: String(remoteRelPath), payload: b64 });
        lastRemoteOk = Boolean(res.ok); lastRemoteErr = res.error || '';
        return Boolean(res.ok);
      },
      recv_file: (conn, remoteRelPath, localPath) => {
        if (!conn || !conn.sockId) { lastRemoteOk = false; lastRemoteErr = 'Invalid connection'; return false; }
        const res = callIo('remote_request', { sockId: conn.sockId, secret: conn.secret, kind: 'file_get', action: String(remoteRelPath), payload: '' });
        lastRemoteOk = Boolean(res.ok); lastRemoteErr = res.error || '';
        if (!res.ok) return false;
        const absLocal = path.resolve(baseDir, String(localPath));
        fs.mkdirSync(path.dirname(absLocal), { recursive: true });
        fs.writeFileSync(absLocal, Buffer.from(res.data, 'base64'));
        return true;
      },
      last_ok: () => lastRemoteOk,
      last_error: () => lastRemoteErr,
      close: (conn) => { if (conn && conn.sockId) callIo('tcp_close', { id: conn.sockId }); },
    },
    json: {
      parse: (s) => JSON.parse(String(s)),
      stringify: (v) => {
        const toPlain = (x) => {
          if (x instanceof Map) {
            const o = {};
            for (const [k, val] of x.entries()) o[k] = toPlain(val);
            return o;
          }
          if (Array.isArray(x)) return x.map(toPlain);
          return x;
        };
        return JSON.stringify(toPlain(v));
      },
      pretty: (v) => {
        const toPlain = (x) => {
          if (x instanceof Map) {
            const o = {};
            for (const [k, val] of x.entries()) o[k] = toPlain(val);
            return o;
          }
          if (Array.isArray(x)) return x.map(toPlain);
          return x;
        };
        return JSON.stringify(toPlain(v), null, 2);
      },
      get: (obj, key) => (obj instanceof Map ? obj.get(String(key)) : (obj && obj[String(key)] !== undefined ? obj[String(key)] : null)),
      has: (obj, key) => (obj instanceof Map ? obj.has(String(key)) : Boolean(obj && Object.prototype.hasOwnProperty.call(obj, String(key)))),
      set: (obj, key, val) => { if (obj instanceof Map) obj.set(String(key), val); else if (obj && typeof obj === 'object') obj[String(key)] = val; return obj; },
      keys: (obj) => (obj instanceof Map ? Array.from(obj.keys()) : (obj && typeof obj === 'object' ? Object.keys(obj) : [])),
    },
    map: {
      create: () => { const m = new Map(); m.__lityxMap = true; return m; },
      set: (m, k, v) => { m.set(String(k), v); return m; },
      get: (m, k, def = null) => (m.has(String(k)) ? m.get(String(k)) : def),
      has: (m, k) => m.has(String(k)),
      remove: (m, k) => m.delete(String(k)),
      keys: (m) => Array.from(m.keys()),
      values: (m) => Array.from(m.values()),
      len: (m) => m.size,
      clear: (m) => m.clear(),
    },
    ai: {
      create: (name) => {
        const id = nextAiId++;
        aiModels.set(id, { name: String(name || 'lityx-ai'), preset: 'auto', epochs: 0, precision: 'f32', system: '', packs: new Map(), laiPath: null, jsModel: null });
        return { __struct: 'AiModel', id };
      },
      create_sized: (name, preset) => {
        const id = nextAiId++;
        aiModels.set(id, { name: String(name || 'lityx-ai'), preset: String(preset || 'auto'), epochs: 0, precision: 'f32', system: '', packs: new Map(), laiPath: null, jsModel: null });
        return { __struct: 'AiModel', id };
      },
      set_epochs: (m, epochs) => { const st = aiModels.get(m.id); if (st) st.epochs = Math.max(0, Math.trunc(Number(epochs))); },
      set_precision: (m, prec) => {
        const st = aiModels.get(m.id);
        if (!st) return;
        const p = String(prec || '').toLowerCase();
        st.precision = (p === 'q8' || p === 'q8_0' || p === 'int8') ? 'q8' : (p === 'f16' ? 'f16' : 'f32');
      },
      set_system: (m, sys) => { const st = aiModels.get(m.id); if (st) st.system = String(sys || ''); },
      enable: (m, ...packs) => {
        const st = aiModels.get(m.id); if (!st) return false;
        for (const p of packs) {
          const raw = (p && p.__aiPack) ? p.name : String(p || '');
          const norm = normalizeKnowledgePackName(raw);
          if (!norm) throw new Error(`E0219: Unknown knowledge pack '${raw}'`);
          if (!st.packs.has(norm)) st.packs.set(norm, false);
        }
        return true;
      },
      deep: (m, ...packs) => {
        const st = aiModels.get(m.id); if (!st) return false;
        for (const p of packs) {
          const raw = (p && p.__aiPack) ? p.name : String(p || '');
          const norm = normalizeKnowledgePackName(raw);
          if (!norm) throw new Error(`E0219: Unknown knowledge pack '${raw}'`);
          st.packs.set(norm, true);
        }
        return true;
      },
      train: (m, datasetPath, outLaiPath) => {
        const st = aiModels.get(m.id); if (!st) return false;
        const dsStr = datasetPath ? String(datasetPath) : '';
        const absDataset = dsStr ? path.resolve(baseDir, dsStr) : '';
        if (absDataset && !fs.existsSync(absDataset)) { console.error(`error: dataset file not found: ${absDataset}`); return false; }
        if (!absDataset && st.packs.size === 0) { console.error('error: dataset path or enabled knowledge packs required for training'); return false; }
        const resolvedOut = outLaiPath ? String(outLaiPath) : (absDataset ? path.join(path.dirname(absDataset), path.basename(absDataset, path.extname(absDataset)) + '.lai') : 'model.lai');
        const absOut = path.resolve(baseDir, resolvedOut);
        const bin = ensureNativeAiBinary(baseDir, true);
        const args = ['train', '--out', absOut, '--name', st.name, '--size', st.preset, '--precision', st.precision];
        if (absDataset) args.push('--dataset', absDataset);
        if (st.system) args.push('--system', st.system);
        if (st.epochs > 0) args.push('--epochs', String(st.epochs));
        const stdPacks = [], deepPacks = [];
        for (const [k, isDeep] of st.packs.entries()) if (isDeep) deepPacks.push(k); else stdPacks.push(k);
        if (stdPacks.length > 0) args.push('--enable', stdPacks.join(','));
        if (deepPacks.length > 0) args.push('--deep', deepPacks.join(','));
        const res = cp.spawnSync(bin, args, { stdio: 'inherit', cwd: baseDir });
        if (res.status === 0) { st.laiPath = absOut; st.jsModel = null; return true; }
        return false;
      },
      train_file: (datasetPath, outLaiPath) => {
        const absDataset = path.resolve(baseDir, String(datasetPath)), absOut = path.resolve(baseDir, String(outLaiPath));
        if (!fs.existsSync(absDataset)) { console.error(`error: dataset file not found: ${absDataset}`); return false; }
        const bin = ensureNativeAiBinary(baseDir, true);
        return cp.spawnSync(bin, ['train', '--dataset', absDataset, '--out', absOut], { stdio: 'inherit', cwd: baseDir }).status === 0;
      },
      load: (laiPath) => {
        const absLai = path.resolve(baseDir, String(laiPath));
        if (!fs.existsSync(absLai)) throw new Error(`Model file not found: ${absLai}`);
        const id = nextAiId++;
        aiModels.set(id, { name: path.basename(absLai, '.lai'), preset: 'auto', epochs: 0, precision: 'f32', system: '', packs: new Map(), laiPath: absLai, jsModel: null });
        return { __struct: 'AiModel', id };
      },
      ask: (m, prompt) => stdlib.ai.ask_opts(m, prompt, 128, 0.25),
      ask_opts: (m, prompt, maxTokens, temp) => {
        const st = aiModels.get(m.id); if (!st || !st.laiPath) return '';
        const bin = ensureNativeAiBinary(baseDir, false);
        if (bin) {
          const res = cp.spawnSync(bin, ['ask', '--model', st.laiPath, '--prompt', String(prompt), '--max-tokens', String(Math.max(1, Math.trunc(Number(maxTokens) || 128))), '--temp', String(Math.max(0, Math.min(2, Number(temp) ?? 0.25)))], { encoding: 'utf8', cwd: baseDir });
          if (res.status === 0) return (res.stdout || '').trim();
        }
        if (!st.jsModel) st.jsModel = require('./lityx-studio').LaiJsModel.load(st.laiPath);
        return st.jsModel.generate(String(prompt), Number(maxTokens) || 128, Number(temp) ?? 0.25);
      },
      info: (m) => {
        const st = aiModels.get(m.id); if (!st || !st.laiPath) return '';
        const bin = ensureNativeAiBinary(baseDir, false);
        if (bin) {
          const res = cp.spawnSync(bin, ['info', '--model', st.laiPath], { encoding: 'utf8', cwd: baseDir });
          if (res.status === 0) return (res.stdout || '').trim();
        }
        if (!st.jsModel) st.jsModel = require('./lityx-studio').LaiJsModel.load(st.laiPath);
        return st.jsModel.describe();
      },
      free: (m) => { aiModels.delete(m.id); },
    },
  };

  const trainerState = { name: 'lityx-trainer', preset: 'auto', epochs: 0, precision: 'f32', system: '', packs: new Map(), model: null };
  const syncTrainerModelRef = () => {
    if (!trainerState.model) trainerState.model = stdlib.ai.create_sized(trainerState.name, trainerState.preset);
    const st = aiModels.get(trainerState.model.id);
    st.name = trainerState.name; st.preset = trainerState.preset; st.epochs = trainerState.epochs;
    st.precision = trainerState.precision; st.system = trainerState.system; st.packs = new Map(trainerState.packs);
    return trainerState.model;
  };
  stdlib.trainer = {
    reset: () => { trainerState.name = 'lityx-trainer'; trainerState.preset = 'auto'; trainerState.epochs = 0; trainerState.precision = 'f32'; trainerState.system = ''; trainerState.packs.clear(); trainerState.model = null; },
    set_name: (n) => { trainerState.name = String(n || 'lityx-trainer'); },
    set_preset: (p) => { trainerState.preset = String(p || 'auto'); },
    set_epochs: (e) => { trainerState.epochs = Math.max(0, Math.trunc(Number(e))); },
    set_precision: (p) => {
      const lp = String(p || '').toLowerCase();
      trainerState.precision = (lp === 'q8' || lp === 'q8_0' || lp === 'int8') ? 'q8' : (lp === 'f16' ? 'f16' : 'f32');
    },
    set_system: (s) => { trainerState.system = String(s || ''); },
    enable: (...packs) => {
      for (const p of packs) {
        const raw = (p && p.__aiPack) ? p.name : String(p || '');
        const norm = normalizeKnowledgePackName(raw);
        if (!norm) throw new Error(`E0219: Unknown knowledge pack '${raw}'`);
        if (!trainerState.packs.has(norm)) trainerState.packs.set(norm, false);
      }
      return true;
    },
    deep: (...packs) => {
      for (const p of packs) {
        const raw = (p && p.__aiPack) ? p.name : String(p || '');
        const norm = normalizeKnowledgePackName(raw);
        if (!norm) throw new Error(`E0219: Unknown knowledge pack '${raw}'`);
        trainerState.packs.set(norm, true);
      }
      return true;
    },
    train: (...args) => {
      let ds = '', out = '';
      if (args.length === 1) { const a0 = String(args[0] || ''); if (a0.toLowerCase().endsWith('.lai')) out = a0; else ds = a0; }
      else if (args.length >= 2) { ds = String(args[0] || ''); out = String(args[1] || ''); }
      return stdlib.ai.train(syncTrainerModelRef(), ds, out);
    },
    load: (laiPath) => { trainerState.model = stdlib.ai.load(laiPath); return true; },
    ask: (prompt) => (trainerState.model ? stdlib.ai.ask(trainerState.model, prompt) : ''),
    ask_opts: (prompt, maxTokens, temp) => (trainerState.model ? stdlib.ai.ask_opts(trainerState.model, prompt, maxTokens, temp) : ''),
    info: () => (trainerState.model ? stdlib.ai.info(trainerState.model) : ''),
  };

  // Vec2 & Rect helpers
  const makeVec2 = (x, y) => ({ __struct: 'Vec2', x: Number(x) || 0, y: Number(y) || 0 });
  const makeRect = (x, y, w, h) => ({ __struct: 'Rect', x: Number(x) || 0, y: Number(y) || 0, w: Number(w) || 0, h: Number(h) || 0 });

  // Runtime helpers injected into V8 JIT compiled code
  const __rt = {
    idiv: (a, b) => (Number.isInteger(a) && Number.isInteger(b) ? Math.trunc(a / b) : a / b),
    fmt: formatVal,
    range: (a, b, inc) => {
      const out = [];
      for (let i = a; inc ? i <= b : i < b; i++) out.push(i);
      return out;
    },
    repeat: (val, cnt) => { const arr = new Array(cnt); arr.fill(val); return arr; },
    tup: (...args) => { args.__tuple = true; return args; },
    nowInstant: () => ({ __struct: 'Instant', nanos: Number(process.hrtime.bigint()) }),
    newVec2: makeVec2,
    newRect: makeRect,
    callMethod: (obj, name, impls, ...args) => {
      if (obj === null || obj === undefined) throw new Error(`E0215: Cannot call '${name}' on null`);
      if (typeof obj === 'string') {
        switch (name) {
          case 'len': return Buffer.byteLength(obj, 'utf8');
          case 'is_empty': return obj.length === 0;
          case 'trim': return obj.trim();
          case 'to_upper': return obj.toUpperCase();
          case 'to_lower': return obj.toLowerCase();
          case 'contains': return obj.includes(String(args[0]));
          case 'starts_with': return obj.startsWith(String(args[0]));
          case 'ends_with': return obj.endsWith(String(args[0]));
          case 'split': return obj.split(String(args[0]));
          case 'replace': return obj.split(String(args[0])).join(String(args[1]));
          case 'slice': return obj.slice(Number(args[0]), args[1] === undefined ? undefined : Number(args[1]));
          case 'index_of': return obj.indexOf(String(args[0]));
          case 'to_int': { const n = parseInt(obj, 10); return Number.isNaN(n) ? 0 : n; }
          case 'to_float': { const n = parseFloat(obj); return Number.isNaN(n) ? 0.0 : n; }
        }
      }
      if (Array.isArray(obj)) {
        switch (name) {
          case 'len': return obj.length;
          case 'is_empty': return obj.length === 0;
          case 'push': obj.push(args[0]); return obj.length;
          case 'pop': return obj.pop();
          case 'contains': return obj.includes(args[0]);
          case 'join': return obj.map(formatVal).join(String(args[0] === undefined ? '' : args[0]));
          case 'slice': return obj.slice(Number(args[0]), args[1] === undefined ? undefined : Number(args[1]));
          case 'reverse': return obj.slice().reverse();
          case 'clear': obj.length = 0; return;
          case 'sort': return obj.slice().sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
          case 'map': return obj.map((el, idx) => args[0](el, idx));
          case 'filter': return obj.filter((el, idx) => Boolean(args[0](el, idx)));
        }
      }
      if (obj instanceof Map && obj.__lityxMap) {
        switch (name) {
          case 'set': obj.set(String(args[0]), args[1]); return obj;
          case 'get': return obj.has(String(args[0])) ? obj.get(String(args[0])) : (args[1] !== undefined ? args[1] : null);
          case 'has': return obj.has(String(args[0]));
          case 'remove': return obj.delete(String(args[0]));
          case 'keys': return Array.from(obj.keys());
          case 'values': return Array.from(obj.values());
          case 'len': return obj.size;
          case 'clear': obj.clear(); return;
        }
      }
      if (obj.__struct) {
        if (obj.__struct === 'Instant') {
          if (name === 'elapsed_ns') return Number(process.hrtime.bigint()) - obj.nanos;
          if (name === 'elapsed_ms') return (Number(process.hrtime.bigint()) - obj.nanos) / 1e6;
        } else if (obj.__struct === 'Vec2') {
          const o = args[0];
          if (name === 'add') return makeVec2(obj.x + o.x, obj.y + o.y);
          if (name === 'sub') return makeVec2(obj.x - o.x, obj.y - o.y);
          if (name === 'scale') return makeVec2(obj.x * args[0], obj.y * args[0]);
          if (name === 'len') return Math.hypot(obj.x, obj.y);
          if (name === 'dot') return obj.x * o.x + obj.y * o.y;
          if (name === 'dist') return Math.hypot(obj.x - o.x, obj.y - o.y);
          if (name === 'normalize') { const l = Math.hypot(obj.x, obj.y); return l > 0 ? makeVec2(obj.x / l, obj.y / l) : makeVec2(0, 0); }
        } else if (obj.__struct === 'Rect') {
          if (name === 'overlaps') { const o = args[0]; return obj.x < o.x + o.w && obj.x + obj.w > o.x && obj.y < o.y + o.h && obj.y + obj.h > o.y; }
          if (name === 'contains') return args[0] >= obj.x && args[0] <= obj.x + obj.w && args[1] >= obj.y && args[1] <= obj.y + obj.h;
        } else if (obj.__struct === 'Canvas' && typeof stdlib.gfx[name] === 'function') {
          return stdlib.gfx[name](obj, ...args);
        } else if (obj.__struct === 'Window' && typeof stdlib.game[name] === 'function') {
          return stdlib.game[name](obj, ...args);
        }
        const m = impls && impls[obj.__struct] && impls[obj.__struct][name];
        if (typeof m === 'function') return m(obj, ...args);
      }
      const fn = obj[name];
      if (typeof fn === 'function') return fn(...args);
      throw new Error(`E0215: Method '${name}' not found`);
    },
    sizeOf: (ty, structs) => computeTypeMetrics(ty, structs).size,
    alignOf: (ty, structs) => computeTypeMetrics(ty, structs).align,
    cleanup: () => {
      for (const w of windows.values()) { if (w.liveId) { try { callIo('game_close_live', { id: w.liveId }); } catch {} } }
      for (const srvId of Array.from(remoteServerMeta.keys())) { try { callIo('remote_stop', { srvId }); } catch {} }
      if (ioWorker) { try { ioWorker.terminate(); } catch {} ioWorker = null; }
    },
  };

  const globals = Object.create(null);
  for (const imp of deps.imports || []) {
    const resolved = resolveImportTarget(imp.path);
    const ns = imp.alias || imp.path[imp.path.length - 1];
    if (resolved.kind === 'stdlib') {
      const lib = stdlib[resolved.leaf];
      if (lib) {
        if (imp.symbols) {
          for (const sym of imp.symbols) if (sym in lib) globals[sym] = lib[sym];
        } else {
          globals[ns] = lib;
          if (resolved.name === 'std.io') {
            globals.print = stdlib.io.print;
            globals.println = stdlib.io.println;
            globals.eprint = stdlib.io.eprint;
          } else if (resolved.name === 'std.ai') {
            globals.trainer = stdlib.trainer;
          }
        }
      }
    } else if (resolved.kind === 'pack') {
      globals[ns] = { __aiPack: true, name: resolved.name };
      if (!globals.trainer) globals.trainer = stdlib.trainer;
    }
  }

  return { stdlib, globals, __rt };
}

// ============================================================================
// V8 JIT CODEGEN EXECUTION ENGINE
// ============================================================================
function compileAndRunModule(mod, baseDir, deps) {
  const { stdlib, globals, __rt } = createRuntimeEnv(baseDir, {
    resolveImportTarget: deps.resolveImportTarget,
    normalizeKnowledgePackName: deps.normalizeKnowledgePackName,
    computeTypeMetrics: deps.computeTypeMetrics,
    imports: mod.imports,
  });

  const structsMap = new Map();
  const enumsMap = new Map();
  const funcDefs = [];
  const implDefs = [];
  const constDefs = [];
  const topStmts = [];

  for (const item of mod.items) {
    if (item.kind === 'Struct' || item.kind === 'Union') structsMap.set(item.name, item);
    else if (item.kind === 'Enum') {
      const em = new Map();
      item.variants.forEach((v, idx) => em.set(v.name, idx));
      enumsMap.set(item.name, em);
    } else if (item.kind === 'Func') funcDefs.push(item);
    else if (item.kind === 'Impl') implDefs.push(item);
    else if (item.kind === 'Const') constDefs.push(item);
    else if (item.kind !== 'TypeAlias' && item.kind !== 'ExternFunc') topStmts.push(item);
  }

  let uid = 0;
  const scopeStack = [];
  const pushScope = () => scopeStack.push(new Map());
  const popScope = () => scopeStack.pop();
  const bindVar = (name, jsIdent) => {
    const id = jsIdent || `_v${++uid}_${name.replace(/[^a-zA-Z0-9_]/g, '')}`;
    scopeStack[scopeStack.length - 1].set(name, id);
    return id;
  };
  const lookupVar = (name) => {
    for (let i = scopeStack.length - 1; i >= 0; i--) {
      if (scopeStack[i].has(name)) return scopeStack[i].get(name);
    }
    return null;
  };

  pushScope(); // global module scope
  for (const gKey of Object.keys(globals)) {
    bindVar(gKey, `_g_${gKey.replace(/[^a-zA-Z0-9_]/g, '')}`);
  }
  for (const fn of funcDefs) bindVar(fn.name, `_fn_${fn.name}`);
  for (const c of constDefs) bindVar(c.name, `_c_${c.name}`);

  const typeTable = [];
  const regType = (ty) => { const idx = typeTable.length; typeTable.push(ty); return idx; };

  const emitExpr = (e) => {
    if (!e) return 'undefined';
    switch (e.kind) {
      case 'Int': case 'Float': case 'Bool': return String(e.value);
      case 'Char': case 'Str': return JSON.stringify(e.value);
      case 'Null': return 'null';
      case 'Ident': {
        const jsId = lookupVar(e.name);
        if (jsId) return jsId;
        throw new Error(`E0208: Undefined identifier '${e.name}'`);
      }
      case 'FStr': {
        if (!e.parts || e.parts.length === 0) return '""';
        return e.parts.map((p) => (p.kind === 'lit' ? JSON.stringify(p.value) : `__rt.fmt(${emitExpr(p.expr)})`)).join(' + ');
      }
      case 'Tuple':
        return `__rt.tup(${e.elems.map(emitExpr).join(', ')})`;
      case 'ArrayInit':
        return `[${e.elems.map(emitExpr).join(', ')}]`;
      case 'ArrayRepeat':
        return `__rt.repeat(${emitExpr(e.value)}, ${e.count})`;
      case 'StructInit': {
        const parts = [`__struct: ${JSON.stringify(e.name)}`];
        for (const [k, v] of Object.entries(e.fields)) parts.push(`${JSON.stringify(k)}: ${emitExpr(v)}`);
        return `({${parts.join(', ')}})`;
      }
      case 'Path': {
        const [ty, mem] = e.segments;
        if (enumsMap.has(ty) && enumsMap.get(ty).has(mem)) return String(enumsMap.get(ty).get(mem));
        if (ty === 'Instant' && mem === 'now') return '__rt.nowInstant()';
        throw new Error(`E0208: Undefined path '${e.segments.join('::')}'`);
      }
      case 'Range':
        return `__rt.range(${emitExpr(e.start)}, ${emitExpr(e.end)}, ${Boolean(e.inclusive)})`;
      case 'Cast':
        return emitExpr(e.expr);
      case 'SizeOf':
        return `__rt.sizeOf(__types[${regType(e.ty)}], __structs)`;
      case 'AlignOf':
        return `__rt.alignOf(__types[${regType(e.ty)}], __structs)`;
      case 'Unary':
        if (e.op === '&' || e.op === '&mut') return emitExpr(e.operand);
        if (e.op === 'not' || e.op === '!') return `(!(${emitExpr(e.operand)}))`;
        if (e.op === '-') return `(-(${emitExpr(e.operand)}))`;
        if (e.op === '~') return `(~(${emitExpr(e.operand)}))`;
        return emitExpr(e.operand);
      case 'Binary': {
        if (e.op === 'and' || e.op === '&&') return `Boolean((${emitExpr(e.left)}) && (${emitExpr(e.right)}))`;
        if (e.op === 'or' || e.op === '||') return `Boolean((${emitExpr(e.left)}) || (${emitExpr(e.right)}))`;
        if (e.op === '??') {
          const tv = `_nc${++uid}`;
          return `((() => { const ${tv} = ${emitExpr(e.left)}; return (${tv} !== null && ${tv} !== undefined) ? ${tv} : (${emitExpr(e.right)}); })())`;
        }
        if (e.op === '/') return `__rt.idiv(${emitExpr(e.left)}, ${emitExpr(e.right)})`;
        const jsOp = e.op === '==' ? '===' : e.op === '!=' ? '!==' : e.op;
        return `((${emitExpr(e.left)}) ${jsOp} (${emitExpr(e.right)}))`;
      }
      case 'Field': {
        if (/^\d+$/.test(e.field)) return `(${emitExpr(e.object)})[${e.field}]`;
        return `(${emitExpr(e.object)})[${JSON.stringify(e.field)}]`;
      }
      case 'Index':
        return `(${emitExpr(e.object)})[${emitExpr(e.index)}]`;
      case 'Lambda': {
        pushScope();
        const pDecl = [];
        for (const p of e.params) {
          const pj = bindVar(p.name);
          pDecl.push(p.defaultExpr ? `${pj} = ${emitExpr(p.defaultExpr)}` : pj);
        }
        let bodyCode;
        if (e.body.kind === 'Block') {
          bodyCode = emitBlockBody(e.body, true);
        } else {
          bodyCode = `return ${emitExpr(e.body)};`;
        }
        popScope();
        return `((${pDecl.join(', ')}) => { ${bodyCode} })`;
      }
      case 'IfExpr': {
        const condJs = emitExpr(e.cond);
        const emitValBranch = (blk) => {
          if (!blk) return 'undefined';
          if (blk.kind !== 'Block') return emitExpr(blk);
          pushScope();
          const lines = [];
          for (let i = 0; i < blk.stmts.length; i++) {
            const st = blk.stmts[i];
            if (i === blk.stmts.length - 1 && st.kind === 'Expr') lines.push(`return ${emitExpr(st.expr)};`);
            else lines.push(emitStmt(st));
          }
          popScope();
          return `(() => { ${lines.join(' ')} })()`;
        };
        const isSimple = (blk) => blk && blk.kind === 'Block' && blk.stmts.length === 1 && blk.stmts[0].kind === 'Expr';
        if (isSimple(e.thenBlock) && (!e.elseBlock || isSimple(e.elseBlock))) {
          return `((${condJs}) ? (${emitExpr(e.thenBlock.stmts[0].expr)}) : (${e.elseBlock ? emitExpr(e.elseBlock.stmts[0].expr) : 'undefined'}))`;
        }
        return `((${condJs}) ? ${emitValBranch(e.thenBlock)} : ${emitValBranch(e.elseBlock)})`;
      }
      case 'Call': {
        const argsJs = e.args.map(emitExpr);
        if (e.callee.kind === 'Path') {
          const [t, m] = e.callee.segments;
          if (t === 'Instant' && m === 'now') return '__rt.nowInstant()';
          if (t === 'Vec2' && m === 'new') return `__rt.newVec2(${argsJs.join(', ')})`;
          if (t === 'Rect' && m === 'new') return `__rt.newRect(${argsJs.join(', ')})`;
          return `__impls[${JSON.stringify(t)}][${JSON.stringify(m)}](${argsJs.join(', ')})`;
        }
        if (e.callee.kind === 'Field') {
          const obj = e.callee.object;
          const field = e.callee.field;
          if (obj.kind === 'Ident' && globals[obj.name] && !scopeStack.slice(1).some((sc) => sc.has(obj.name))) {
            const nsVar = lookupVar(obj.name);
            return `${nsVar}.${field}(${argsJs.join(', ')})`;
          }
          return `__rt.callMethod(${emitExpr(obj)}, ${JSON.stringify(field)}, __impls${argsJs.length ? ', ' + argsJs.join(', ') : ''})`;
        }
        if (e.callee.kind === 'Ident') {
          const idVar = lookupVar(e.callee.name);
          if (idVar) return `${idVar}(${argsJs.join(', ')})`;
        }
        return `(${emitExpr(e.callee)})(${argsJs.join(', ')})`;
      }
    }
    return 'undefined';
  };

  const emitAssignOp = (op, lhs, rhs) => {
    if (op === '/=') return `${lhs} = __rt.idiv(${lhs}, ${rhs});`;
    return `${lhs} ${op} ${rhs};`;
  };

  const emitBlockBody = (block, returnLastIfExpr = false) => {
    pushScope();
    const hasDefer = block.stmts.some((s) => s.kind === 'Defer');
    if (!hasDefer) {
      const out = [];
      for (let i = 0; i < block.stmts.length; i++) {
        const s = block.stmts[i];
        if (returnLastIfExpr && i === block.stmts.length - 1 && s.kind === 'Expr') {
          out.push(`return ${emitExpr(s.expr)};`);
        } else {
          out.push(emitStmt(s));
        }
      }
      popScope();
      return out.join('\n');
    }
    const deferFlags = [];
    const deferStmts = [];
    const interleaved = [];
    const preDecls = [];
    for (let i = 0; i < block.stmts.length; i++) {
      const s = block.stmts[i];
      if (s.kind === 'Defer') {
        const fl = `_df${++uid}`;
        deferFlags.push(fl);
        deferStmts.push({ fl, stmt: emitStmt(s.stmt) });
        interleaved.push(`${fl} = true;`);
      } else if (s.kind === 'Let') {
        const rhs = emitExpr(s.init);
        const jsVar = bindVar(s.name);
        preDecls.push(jsVar);
        interleaved.push(`${jsVar} = ${rhs};`);
      } else if (s.kind === 'LetTuple') {
        const tmp = `_dt${++uid}`;
        const rhs = emitExpr(s.init);
        const assigns = s.names.map((n, idx) => {
          const jv = bindVar(n.name);
          preDecls.push(jv);
          return `${jv} = ${tmp}[${idx}];`;
        }).join(' ');
        interleaved.push(`const ${tmp} = ${rhs}; ${assigns}`);
      } else if (returnLastIfExpr && i === block.stmts.length - 1 && s.kind === 'Expr') {
        interleaved.push(`return ${emitExpr(s.expr)};`);
      } else {
        interleaved.push(emitStmt(s));
      }
    }
    const decls = [
      preDecls.length ? `let ${preDecls.join(', ')};` : '',
      deferFlags.map((f) => `let ${f} = false;`).join(' '),
    ].filter(Boolean).join(' ');
    const fin = deferStmts.reverse().map((d) => `if (${d.fl}) { ${d.stmt} }`).join('\n');
    popScope();
    return `${decls}\ntry {\n${interleaved.join('\n')}\n} finally {\n${fin}\n}`;
  };

  const emitStmt = (s) => {
    switch (s.kind) {
      case 'Let': {
        const rhs = emitExpr(s.init);
        const jsVar = bindVar(s.name);
        return `let ${jsVar} = ${rhs};`;
      }
      case 'LetTuple': {
        const tmp = `_dt${++uid}`;
        const rhs = emitExpr(s.init);
        const decls = s.names.map((n, idx) => `let ${bindVar(n.name)} = ${tmp}[${idx}];`).join(' ');
        return `const ${tmp} = ${rhs}; ${decls}`;
      }
      case 'Assign': {
        const rhs = emitExpr(s.value);
        if (s.target.kind === 'Ident') {
          const lhs = lookupVar(s.target.name);
          if (!lhs) throw new Error(`E0208: Undefined variable '${s.target.name}'`);
          return emitAssignOp(s.op, lhs, rhs);
        }
        if (s.target.kind === 'Field') {
          const o = `_ao${++uid}`;
          const key = /^\d+$/.test(s.target.field) ? s.target.field : JSON.stringify(s.target.field);
          return `const ${o} = ${emitExpr(s.target.object)}; ${emitAssignOp(s.op, `${o}[${key}]`, rhs)}`;
        }
        if (s.target.kind === 'Index') {
          const o = `_ao${++uid}`, k = `_ak${++uid}`;
          return `const ${o} = ${emitExpr(s.target.object)}, ${k} = ${emitExpr(s.target.index)}; ${emitAssignOp(s.op, `${o}[${k}]`, rhs)}`;
        }
        return '';
      }
      case 'Expr': return `${emitExpr(s.expr)};`;
      case 'Return': return s.val ? `return ${emitExpr(s.val)};` : 'return;';
      case 'If': {
        let code = `if (${emitExpr(s.cond)}) {\n${emitBlockBody(s.thenBlock)}\n}`;
        if (s.elseBlock) code += ` else {\n${emitBlockBody(s.elseBlock)}\n}`;
        return code;
      }
      case 'While':
        return `while (${emitExpr(s.cond)}) {\n${emitBlockBody(s.body)}\n}`;
      case 'Loop':
        return `while (true) {\n${emitBlockBody(s.body)}\n}`;
      case 'For': {
        if (s.iterable.kind === 'Range') {
          const st = emitExpr(s.iterable.start), en = emitExpr(s.iterable.end);
          const cmp = s.iterable.inclusive ? '<=' : '<';
          pushScope();
          const iterVar = bindVar(s.varName);
          const idxVar = s.indexName ? bindVar(s.indexName) : null;
          const endVar = `_fe${++uid}`;
          const bodyJs = emitBlockBody(s.body);
          popScope();
          if (idxVar) {
            return `{ const ${endVar} = ${en}; let ${idxVar} = 0; for (let ${iterVar} = ${st}; ${iterVar} ${cmp} ${endVar}; ${iterVar}++, ${idxVar}++) {\n${bodyJs}\n} }`;
          }
          return `{ const ${endVar} = ${en}; for (let ${iterVar} = ${st}; ${iterVar} ${cmp} ${endVar}; ${iterVar}++) {\n${bodyJs}\n} }`;
        }
        const itJs = emitExpr(s.iterable);
        pushScope();
        const iterVar = bindVar(s.varName);
        const idxVar = s.indexName ? bindVar(s.indexName) : null;
        const bodyJs = emitBlockBody(s.body);
        popScope();
        if (idxVar) {
          return `{ let ${idxVar} = 0; for (const ${iterVar} of (${itJs})) {\n${bodyJs}\n${idxVar}++; } }`;
        }
        return `for (const ${iterVar} of (${itJs})) {\n${bodyJs}\n}`;
      }
      case 'Match': {
        const sv = `_mv${++uid}`;
        let code = `{ const ${sv} = ${emitExpr(s.scrutinee)};\n`;
        let first = true;
        for (const arm of s.arms) {
          if (arm.pattern === null) {
            code += first ? `{\n` : `else {\n`;
          } else {
            code += `${first ? 'if' : 'else if'} (${sv} === (${emitExpr(arm.pattern)})) {\n`;
          }
          first = false;
          code += arm.body.kind === 'Block' ? emitBlockBody(arm.body) : emitStmt(arm.body);
          code += `\n}\n`;
        }
        return code + '}';
      }
      case 'Block': return `{\n${emitBlockBody(s)}\n}`;
      case 'Unsafe': return `{\n${emitBlockBody(s.body)}\n}`;
      case 'Asm': return '';
      case 'Break': return 'break;';
      case 'Continue': return 'continue;';
      case 'Defer': return '';
    }
    return '';
  };

  const emitFunction = (fn, jsName, extraSelf = false) => {
    pushScope();
    const pDecls = [];
    for (const p of fn.params) {
      const pj = bindVar(p.name);
      pDecls.push(p.defaultExpr ? `${pj} = ${emitExpr(p.defaultExpr)}` : pj);
    }
    const bodyJs = emitBlockBody(fn.body);
    popScope();
    return `function ${jsName}(${pDecls.join(', ')}) {\n${bodyJs}\n}`;
  };

  const codeParts = [];
  for (const gKey of Object.keys(globals)) {
    codeParts.push(`const ${lookupVar(gKey)} = __globals[${JSON.stringify(gKey)}];`);
  }
  for (const c of constDefs) {
    codeParts.push(`const ${lookupVar(c.name)} = ${emitExpr(c.value)};`);
  }
  for (const fn of funcDefs) {
    codeParts.push(emitFunction(fn, lookupVar(fn.name)));
  }
  for (const imp of implDefs) {
    const tgt = JSON.stringify(imp.target);
    codeParts.push(`__impls[${tgt}] = __impls[${tgt}] || {};`);
    for (const m of imp.methods) {
      const mFn = `_im_${imp.target}_${m.name}`;
      codeParts.push(emitFunction(m, mFn));
      codeParts.push(`__impls[${tgt}][${JSON.stringify(m.name)}] = ${mFn};`);
    }
  }
  for (const s of topStmts) codeParts.push(emitStmt(s));
  const mainVar = funcDefs.some((f) => f.name === 'main') ? lookupVar('main') : null;
  if (mainVar) {
    codeParts.push(`return ${mainVar}();`);
  } else {
    codeParts.push(`return 0;`);
  }

  const compiledSrc = codeParts.join('\n');
  const runner = new Function('__globals', '__rt', '__impls', '__types', '__structs', compiledSrc);
  try {
    const code = runner(globals, __rt, {}, typeTable, structsMap);
    if (typeof code === 'number' && code !== 0) {
      __rt.cleanup();
      process.exit(code);
    }
  } finally {
    __rt.cleanup();
  }
}

module.exports = { compileAndRunModule, ensureNativeAiBinary };
