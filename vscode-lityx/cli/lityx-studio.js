'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const cp = require('child_process');
const http = require('http');
const crypto = require('crypto');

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

const CRC32_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32Update(crc, buf, start, end) {
  let c = (~crc) >>> 0;
  for (let i = start; i < end; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  }
  return (~c) >>> 0;
}

function utf8DfaStep(state, b) {
  switch (state) {
    case 0:
      if (b < 0x80) return 0;
      if (b >= 0xC2 && b <= 0xDF) return 1;
      if (b === 0xE0) return 3;
      if ((b >= 0xE1 && b <= 0xEC) || (b >= 0xEE && b <= 0xEF)) return 2;
      if (b === 0xED) return 4;
      if (b === 0xF0) return 6;
      if (b >= 0xF1 && b <= 0xF3) return 5;
      if (b === 0xF4) return 7;
      return -1;
    case 1: return (b >= 0x80 && b <= 0xBF) ? 0 : -1;
    case 2: return (b >= 0x80 && b <= 0xBF) ? 1 : -1;
    case 3: return (b >= 0xA0 && b <= 0xBF) ? 1 : -1;
    case 4: return (b >= 0x80 && b <= 0x9F) ? 1 : -1;
    case 5: return (b >= 0x80 && b <= 0xBF) ? 2 : -1;
    case 6: return (b >= 0x90 && b <= 0xBF) ? 2 : -1;
    case 7: return (b >= 0x80 && b <= 0x8F) ? 2 : -1;
    default: return -1;
  }
}

function clampPromptKeepTail(ids, maxLen) {
  if (!Array.isArray(ids) || maxLen <= 0 || ids.length <= maxLen) return ids ? ids.slice() : [];
  if (maxLen === 1) return [ids[ids.length - 1]];
  return [1, ...ids.slice(ids.length - (maxLen - 1))];
}

function validateLaiHyperparams(cfg) {
  const MAX_VOCAB = 1 << 20, MAX_D = 16384, MAX_L = 256, MAX_FF = 65536, MAX_SEQ = 1 << 16;
  if (cfg.vocab_size < 262 || cfg.vocab_size > MAX_VOCAB) throw new Error('Corrupt Transformer vocab_size in .lai');
  if (cfg.d_model === 0 || cfg.d_model > MAX_D) throw new Error('Corrupt Transformer d_model in .lai');
  if (cfg.n_layers === 0 || cfg.n_layers > MAX_L) throw new Error('Corrupt Transformer n_layers in .lai');
  if (cfg.n_heads === 0 || (cfg.d_model % cfg.n_heads) !== 0) throw new Error('Corrupt Transformer n_heads in .lai');
  const hd = cfg.d_model / cfg.n_heads;
  if ((hd & 1) !== 0) throw new Error('Transformer head_dim must be even for RoPE');
  if (cfg.d_ff === 0 || cfg.d_ff > MAX_FF) throw new Error('Corrupt Transformer d_ff in .lai');
  if (cfg.max_seq_len === 0 || cfg.max_seq_len > MAX_SEQ) throw new Error('Corrupt Transformer max_seq_len in .lai');
  if (!Number.isFinite(cfg.rope_theta) || cfg.rope_theta <= 1.0) throw new Error('Corrupt rope_theta in .lai');
  if (!Number.isFinite(cfg.norm_eps) || cfg.norm_eps <= 0.0) throw new Error('Corrupt norm_eps in .lai');
}

class LaiJsModel {
  static load(filePath) {
    const buf = fs.readFileSync(filePath);
    if (buf.length < 64) throw new Error('File too small to be a valid .lai model');
    let off = 0;
    let hash = 14695981039346656037n;
    let crc = 0;
    const FNV_PRIME = 1099511628211n;
    const MASK64 = 0xFFFFFFFFFFFFFFFFn;
    const updateHashRange = (start, end) => {
      for (let i = start; i < end; i++) {
        hash = ((hash ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
      }
      crc = crc32Update(crc, buf, start, end);
    };
    const fnvBytes = (slice) => {
      let h = 14695981039346656037n;
      for (let i = 0; i < slice.length; i++) {
        h = ((h ^ BigInt(slice[i])) * FNV_PRIME) & MASK64;
      }
      return h;
    };
    const readBytes = (len) => {
      if (len < 0 || off + len > buf.length) throw new Error('Unexpected EOF reading .lai');
      const slice = buf.subarray(off, off + len);
      updateHashRange(off, off + len);
      off += len;
      return slice;
    };
    const readU8 = () => readBytes(1)[0];
    const readU16 = () => readBytes(2).readUInt16LE(0);
    const readU32 = () => readBytes(4).readUInt32LE(0);
    const readF32 = () => readBytes(4).readFloatLE(0);
    const readF64 = () => readBytes(8).readDoubleLE(0);
    const readU64 = () => Number(readBytes(8).readBigUInt64LE(0));
    const readU64Big = () => readBytes(8).readBigUInt64LE(0);
    const readStr = (maxLen = 16777216) => {
      const len = readU32();
      if (len > maxLen) throw new Error('Corrupt string length in .lai');
      return readBytes(len).toString('utf8');
    };
    const skipAlignPad = (align) => {
      if (align <= 1) return;
      const rem = off % align;
      if (rem === 0) return;
      const pad = align - rem;
      readBytes(pad);
    };
    const readTensorLegacy = (expected) => {
      const count = readU64();
      const dtype = readU8();
      if (count !== expected) throw new Error(`Tensor size mismatch: expected ${expected}, got ${count}`);
      const arr = new Float32Array(expected);
      if (dtype === 0) {
        const raw = readBytes(expected * 4);
        for (let i = 0; i < expected; i++) {
          const v = raw.readFloatLE(i * 4);
          if (!Number.isFinite(v)) throw new Error('Non-finite float in .lai tensor');
          arr[i] = v;
        }
      } else if (dtype === 1) {
        const raw = readBytes(expected * 2);
        for (let i = 0; i < expected; i++) {
          const v = f16ToFloat(raw.readUInt16LE(i * 2));
          if (!Number.isFinite(v)) throw new Error('Non-finite f16 in .lai tensor');
          arr[i] = v;
        }
      } else {
        throw new Error(`Unsupported legacy tensor dtype ${dtype}`);
      }
      return arr;
    };
    const readTensorLai3 = (expected, dtype) => {
      skipAlignPad(64);
      const tOff = off;
      const arr = new Float32Array(expected);
      let rawSlice;
      if (dtype === 0) {
        rawSlice = readBytes(expected * 4);
        for (let i = 0; i < expected; i++) {
          const v = rawSlice.readFloatLE(i * 4);
          if (!Number.isFinite(v)) throw new Error('Non-finite float in LAI3 tensor');
          arr[i] = v;
        }
      } else if (dtype === 1) {
        rawSlice = readBytes(expected * 2);
        for (let i = 0; i < expected; i++) {
          const v = f16ToFloat(rawSlice.readUInt16LE(i * 2));
          if (!Number.isFinite(v)) throw new Error('Non-finite f16 in LAI3 tensor');
          arr[i] = v;
        }
      } else if (dtype === 2) {
        const nBlocks = Math.ceil(expected / 32);
        rawSlice = readBytes(nBlocks * 34);
        for (let b = 0; b < nBlocks; b++) {
          const bOff = b * 34;
          const sc = f16ToFloat(rawSlice.readUInt16LE(bOff));
          if (!Number.isFinite(sc)) throw new Error('Non-finite Q8_0 scale in LAI3 tensor');
          const base = b * 32;
          const rem = Math.min(32, expected - base);
          for (let k = 0; k < rem; k++) {
            arr[base + k] = rawSlice.readInt8(bOff + 2 + k) * sc;
          }
        }
      } else {
        throw new Error(`Unsupported LAI3 tensor dtype ${dtype}`);
      }
      return {
        arr,
        byteOffset: tOff,
        byteSize: rawSlice.length,
        tensorHash: fnvBytes(rawSlice),
      };
    };

    const magic = readBytes(4).toString('ascii');
    if (magic !== 'LAI1' && magic !== 'LAI2' && magic !== 'LAI3') {
      throw new Error(`Invalid .lai magic '${magic}'`);
    }

    if (magic === 'LAI1' || magic === 'LAI2') {
      const version = readU32();
      if ((magic === 'LAI1' && version !== 1) || (magic === 'LAI2' && version !== 2)) {
        throw new Error(`Unsupported .lai version ${version}`);
      }
      const flags = readU32();
      const precision = (flags & 1) ? 'f16' : 'f32';
      const name = readStr(16384);
      const preset = readStr(4096);
      let systemPrompt = '';
      if (magic === 'LAI2') {
        systemPrompt = readStr(1 << 18);
        readU64();
        readF32();
        readU32();
        readF32();
        readF32();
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
      validateLaiHyperparams(cfg);
      const metrics = {
        epochs_trained: readU64(),
        steps_trained: readU64(),
        dataset_rows: readU64(),
        total_params: readU64(),
        final_loss: readF64(),
        fit_loss: 0,
        gen_loss: 0,
        has_heldout_val: false,
        early_stopped: false,
        elapsed_sec: readF64(),
      };
      metrics.fit_loss = metrics.final_loss;
      metrics.gen_loss = metrics.final_loss;
      const vsz = readU32();
      const msz = readU32();
      if (vsz !== cfg.vocab_size || msz > vsz) throw new Error('Corrupt tokenizer table size');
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

      const tokEmb = readTensorLegacy(cfg.vocab_size * cfg.d_model);
      const rmsFinal = readTensorLegacy(cfg.d_model);
      const layers = [];
      for (let l = 0; l < cfg.n_layers; l++) {
        layers.push({
          rms_att: readTensorLegacy(cfg.d_model),
          wq: readTensorLegacy(cfg.d_model * cfg.d_model),
          wk: readTensorLegacy(cfg.d_model * cfg.d_model),
          wv: readTensorLegacy(cfg.d_model * cfg.d_model),
          wo: readTensorLegacy(cfg.d_model * cfg.d_model),
          rms_ffn: readTensorLegacy(cfg.d_model),
          w_gate: readTensorLegacy(cfg.d_ff * cfg.d_model),
          w_up: readTensorLegacy(cfg.d_ff * cfg.d_model),
          w_down: readTensorLegacy(cfg.d_model * cfg.d_ff),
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

    // LAI3 Reader
    const version = readU32();
    const headerSize = readU32();
    const endianMagic = readU32();
    const flags = readU32();
    const tensorCount = readU32();
    const alignment = readU32();
    readU32(); // reserved0
    const metaJsonLen = readU64();
    const tocCount = readU64();
    readU64(); // feature_bits
    readU64(); // reserved1

    if (version !== 3 || headerSize !== 64 || endianMagic !== 0x01020304 || alignment !== 64) {
      throw new Error('Incompatible or corrupt LAI3 header');
    }
    if (metaJsonLen > (16 << 20)) throw new Error('Corrupt LAI3 metadata size');
    const precBits = flags & 3;
    if (precBits > 2) throw new Error('Unsupported LAI3 precision encoding');
    const precision = precBits === 1 ? 'f16' : (precBits === 2 ? 'q8' : 'f32');
    const hasHeldout = (flags & 4) !== 0;
    const earlyStopped = (flags & 8) !== 0;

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
    validateLaiHyperparams(cfg);
    const expectedTensors = 2 + cfg.n_layers * 9;
    if (tensorCount !== expectedTensors || tocCount !== expectedTensors) {
      throw new Error('Corrupt LAI3 tensor count');
    }

    const metrics = {
      epochs_trained: readU64(),
      steps_trained: readU64(),
      dataset_rows: readU64(),
      total_params: readU64(),
      final_loss: readF64(),
      fit_loss: readF64(),
      gen_loss: readF64(),
      has_heldout_val: hasHeldout,
      early_stopped: earlyStopped,
      elapsed_sec: readF64(),
    };
    // DecodeConfig (temp f32, top_k u32, top_p f32, repeat_penalty f32, min_p f32) + created_unix_sec u64
    readF32(); readU32(); readF32(); readF32(); readF32(); readU64();

    const packCnt = readU32();
    if (packCnt > 256) throw new Error('Corrupt LAI3 knowledge pack count');
    for (let i = 0; i < packCnt; i++) {
      readStr(1024);
      readU8();
    }

    const name = readStr(16384);
    const preset = readStr(4096);
    const systemPrompt = readStr(1 << 20);
    if (metaJsonLen > 0) readBytes(metaJsonLen);

    const expectedHdrHash = hash;
    const storedHdrHash = readU64Big();
    if (storedHdrHash !== expectedHdrHash) {
      throw new Error('LAI3 header pre-checksum mismatch (corrupt header or metadata)');
    }

    const vsz = readU32();
    const msz = readU32();
    if (vsz !== cfg.vocab_size || msz > vsz) throw new Error('Corrupt LAI3 tokenizer table size');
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
      if (left >= mergedId || right >= mergedId || mergedId >= vsz) {
        throw new Error('Invalid BPE merge graph in LAI3');
      }
      mergeMap.set(`${left}:${right}`, mergedId);
    }
    const expectedTokHash = hash;
    const storedTokHash = readU64Big();
    if (storedTokHash !== expectedTokHash) {
      throw new Error('LAI3 tokenizer checksum mismatch');
    }

    const dtype1d = precBits === 1 ? 1 : 0;
    const dtype2d = precBits;
    const readMeta = [];
    const readChecked = (tName, count, ndim, dtype) => {
      const t = readTensorLai3(count, dtype);
      readMeta.push({ name: tName, ndim, dtype, elemCount: count, byteOffset: t.byteOffset, byteSize: t.byteSize, tensorHash: t.tensorHash });
      return t.arr;
    };

    const tokEmb = readChecked('tok_emb', cfg.vocab_size * cfg.d_model, 2, dtype2d);
    const rmsFinal = readChecked('rms_final', cfg.d_model, 1, dtype1d);
    const layers = [];
    for (let l = 0; l < cfg.n_layers; l++) {
      const lp = `layers.${l}.`;
      layers.push({
        rms_att: readChecked(lp + 'rms_att', cfg.d_model, 1, dtype1d),
        wq: readChecked(lp + 'wq', cfg.d_model * cfg.d_model, 2, dtype2d),
        wk: readChecked(lp + 'wk', cfg.d_model * cfg.d_model, 2, dtype2d),
        wv: readChecked(lp + 'wv', cfg.d_model * cfg.d_model, 2, dtype2d),
        wo: readChecked(lp + 'wo', cfg.d_model * cfg.d_model, 2, dtype2d),
        rms_ffn: readChecked(lp + 'rms_ffn', cfg.d_model, 1, dtype1d),
        w_gate: readChecked(lp + 'w_gate', cfg.d_ff * cfg.d_model, 2, dtype2d),
        w_up: readChecked(lp + 'w_up', cfg.d_ff * cfg.d_model, 2, dtype2d),
        w_down: readChecked(lp + 'w_down', cfg.d_model * cfg.d_ff, 2, dtype2d),
      });
    }

    const actualTocOffset = off;
    const storedTocCnt = readU64();
    if (storedTocCnt !== readMeta.length) throw new Error('Corrupt LAI3 tensor TOC count');
    for (let ti = 0; ti < readMeta.length; ti++) {
      const tName = readStr(256);
      const ndim = readU8();
      const dtype = readU8();
      readU16(); // pad16
      readU64(); // shape0
      readU64(); // shape1
      const ec = readU64();
      const tOff = readU64();
      const tBs = readU64();
      const th = readU64Big();
      const exp = readMeta[ti];
      if (tName !== exp.name || ndim !== exp.ndim || dtype !== exp.dtype ||
          ec !== exp.elemCount || tOff !== exp.byteOffset || tBs !== exp.byteSize || th !== exp.tensorHash) {
        throw new Error(`LAI3 tensor TOC verification mismatch at '${exp.name}'`);
      }
    }

    const storedTocOffset = readU64();
    if (storedTocOffset !== actualTocOffset) throw new Error('LAI3 TOC offset mismatch');
    const expectedFooterFnv = hash;
    const expectedFooterCrc = crc;
    if (off + 20 > buf.length) throw new Error('Truncated LAI3 dual checksum footer');
    const storedFooterFnv = buf.readBigUInt64LE(off);
    const storedFooterCrc = buf.readUInt32LE(off + 8);
    const eofMagic = buf.subarray(off + 16, off + 20).toString('ascii');
    if (eofMagic !== 'LEND') throw new Error('Missing LAI3 EOF marker');
    if (storedFooterFnv !== expectedFooterFnv || storedFooterCrc !== expectedFooterCrc) {
      throw new Error('LAI3 dual checksum footer mismatch (file corrupted)');
    }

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
    this.tokNextPending = new Int8Array(this.idToBytes.length * 8).fill(-1);
    for (let v = 6; v < this.idToBytes.length; v++) {
      const bytes = this.idToBytes[v];
      for (let st0 = 0; st0 < 8; st0++) {
        let st = st0;
        for (let bi = 0; bi < bytes.length; bi++) {
          st = utf8DfaStep(st, bytes[bi]);
          if (st < 0) break;
        }
        this.tokNextPending[v * 8 + st0] = st;
      }
    }
  }

  describe() {
    const valInfo = this.metrics && this.metrics.has_heldout_val ? `, val_loss=${this.metrics.gen_loss.toFixed(4)}` : '';
    return `LityxModel{name="${this.name}", preset="${this.preset}", format="lai-v${this.version}", precision="${this.precision}", layers=${this.cfg.n_layers}, d_model=${this.cfg.d_model}, heads=${this.cfg.n_heads}, vocab=${this.cfg.vocab_size}, params=${this.metrics.total_params}, epochs=${this.metrics.epochs_trained}, loss=${this.metrics.final_loss.toFixed(4)}${valInfo}}`;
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
    const trimmedSys = String(this.systemPrompt || '').trim();
    const hasExplicitSys = (Array.isArray(history) ? history : []).some(
      (t) => String((t && t.role) || '').trim().toLowerCase() === 'system' && String((t && t.content) || '').trim().length > 0
    );
    if (trimmedSys && !hasExplicitSys) cleaned.push({ role: 'system', content: trimmedSys });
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
        if (i + 1 < cleaned.length) blk.push(5);
        turnBlocks.push(blk);
      } else if (t.role === 'system') {
        turnBlocks.push([5, ...toks, 5]);
      } else {
        turnBlocks.push([3, ...toks]);
      }
    }

    const budget = Math.max(16, maxCtxTokens || Math.floor(this.cfg.max_seq_len / 2));
    const selectedRev = [];
    let used = 2;
    for (let i = turnBlocks.length - 1; i >= 0; i--) {
      const sz = turnBlocks[i].length;
      if (used + sz <= budget || selectedRev.length === 0) {
        selectedRev.push(i);
        used += sz;
      } else break;
    }

    let seq = [1];
    for (let ri = selectedRev.length - 1; ri >= 0; ri--) seq.push(...turnBlocks[selectedRev[ri]]);
    if (seq[seq.length - 1] !== 4) seq.push(4);
    if (seq.length > budget) seq = [1, ...seq.slice(seq.length - (budget - 1))];
    return seq;
  }

  encodeChatPrompt(prompt) {
    const pToks = this.encode(prompt);
    const sys = String(this.systemPrompt || '').trim();
    if (!sys) return [1, 3, ...pToks, 4];
    const sToks = this.encode(sys);
    return [1, 5, ...sToks, 5, 3, ...pToks, 4];
  }

  generate(prompt, maxNewTokens = 128, temperature = 0.25, topK = 16, topP = 0.90, repeatPenalty = 1.12) {
    const ids = clampPromptKeepTail(this.encodeChatPrompt(prompt), this.cfg.max_seq_len - 1);
    return this.generateFromIds(ids, maxNewTokens, temperature, topK, topP, repeatPenalty);
  }

  generateFromIds(promptIds, maxNewTokens = 128, temperature = 0.25, topK = 16, topP = 0.90, repeatPenalty = 1.12) {
    const D = this.cfg.d_model, H = this.cfg.n_heads, HD = D / H, HALF = HD >> 1, F = this.cfg.d_ff, V = this.cfg.vocab_size;
    const attnScale = 1.0 / Math.sqrt(HD);
    const ids = clampPromptKeepTail(Array.isArray(promptIds) && promptIds.length > 0 ? promptIds : [1, 3, 4], this.cfg.max_seq_len - 1);

    const kCache = Array.from({ length: this.cfg.n_layers }, () => new Float32Array(this.cfg.max_seq_len * D));
    const vCache = Array.from({ length: this.cfg.n_layers }, () => new Float32Array(this.cfg.max_seq_len * D));
    const x = new Float32Array(D), xb = new Float32Array(D), q = new Float32Array(D), k = new Float32Array(D), v = new Float32Array(D);
    const ctx = new Float32Array(D), attnOut = new Float32Array(D), gate = new Float32Array(F), up = new Float32Array(F), ffnIn = new Float32Array(F), ffnOut = new Float32Array(D);
    const scores = new Float32Array(this.cfg.max_seq_len), logits = new Float32Array(V);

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
            const c = this.ropeCos[cOff + i], s = this.ropeSin[cOff + i];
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
          for (let sPos = 0; sPos <= pos; sPos++) { scores[sPos] = Math.exp(scores[sPos] - maxS); sumE += scores[sPos]; }
          const invS = 1.0 / (sumE + 1e-12);
          for (let sPos = 0; sPos <= pos; sPos++) {
            const p = scores[sPos] * invS, vOff = sPos * D + hOff;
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
    const generated = [], outChunks = [];
    let pendingUtf8 = 0;
    const limit = Math.min(maxNewTokens, this.cfg.max_seq_len - pos);
    for (let sIdx = 0; sIdx < limit; sIdx++) {
      logits[0] = logits[1] = logits[4] = logits[5] = -1e9;
      if (pendingUtf8 > 0) logits[2] = logits[3] = -1e9;
      let validCount = 0;
      for (let vIdx = 6; vIdx < V; vIdx++) {
        if (this.tokNextPending[vIdx * 8 + pendingUtf8] < 0) logits[vIdx] = -1e9;
        else validCount++;
      }
      if (validCount === 0 && pendingUtf8 > 0) {
        for (let b = 0x80; b <= 0xbf; b++) {
          const vid = 6 + b;
          if (vid < V && this.tokNextPending[vid * 8 + pendingUtf8] >= 0) logits[vid] = Math.max(logits[vid], -50);
        }
      }
      if (repeatPenalty > 1.0 && generated.length > 0) {
        const winStart = Math.max(0, generated.length - 64);
        const seen = new Set();
        for (let gi = winStart; gi < generated.length; gi++) {
          const prev = generated[gi];
          if (seen.has(prev) || prev < 6 || (prev >= 134 && prev < 262)) continue;
          seen.add(prev);
          if (logits[prev] > -1e8) logits[prev] = logits[prev] > 0 ? logits[prev] / repeatPenalty : logits[prev] * repeatPenalty;
        }
      }
      if (generated.length >= 2 && pendingUtf8 === 0) {
        const a = generated[generated.length - 2], b = generated[generated.length - 1];
        for (let gi = 0; gi + 2 < generated.length; gi++) {
          if (generated[gi] === a && generated[gi + 1] === b) {
            const banned = generated[gi + 2];
            if (banned >= 6 && !(banned >= 134 && banned < 262) && banned < V) logits[banned] = -1e9;
          }
        }
      }
      let nextId = 2;
      if (temperature <= 0.01) {
        let bestVal = -Infinity;
        for (let vIdx = 0; vIdx < V; vIdx++) if (logits[vIdx] > bestVal) { bestVal = logits[vIdx]; nextId = vIdx; }
      } else {
        const cand = [];
        for (let vIdx = 0; vIdx < V; vIdx++) if (logits[vIdx] > -1e8) cand.push([logits[vIdx] / temperature, vIdx]);
        if (cand.length === 0) break;
        cand.sort((a, b) => b[0] - a[0]);
        cand.length = Math.min(topK > 0 ? topK : cand.length, cand.length);
        const maxL = cand[0][0];
        let sumE = 0;
        for (let i = 0; i < cand.length; i++) { cand[i][0] = Math.exp(cand[i][0] - maxL); sumE += cand[i][0]; }
        for (let i = 0; i < cand.length; i++) cand[i][0] /= (sumE + 1e-12);
        const minThresh = cand[0][0] * 0.05;
        let cum = 0, cut = 0;
        for (let i = 0; i < cand.length; i++) {
          if (i > 0 && cand[i][0] < minThresh) break;
          cum += cand[i][0]; cut = i + 1;
          if (cum >= topP) break;
        }
        cand.length = Math.max(1, cut);
        let renorm = 0;
        for (let i = 0; i < cand.length; i++) renorm += cand[i][0];
        const r = Math.random() * renorm;
        let acc = 0;
        nextId = cand[cand.length - 1][1];
        for (let i = 0; i < cand.length; i++) { acc += cand[i][0]; if (r <= acc) { nextId = cand[i][1]; break; } }
      }
      if (nextId === 2 || nextId === 3) break;
      const np = this.tokNextPending[nextId * 8 + pendingUtf8];
      pendingUtf8 = np >= 0 ? np : 0;
      generated.push(nextId);
      if (nextId >= 6 && nextId < this.idToBytes.length) outChunks.push(this.idToBytes[nextId]);
      if (pos >= this.cfg.max_seq_len) break;
      step(nextId, pos++);
    }
    return Buffer.concat(outChunks).toString('utf8').replace(/\uFFFD/g, '').trim();
  }

  foldTurkishAscii(s) {
    return String(s || '')
      .replace(/ç/g, 'c').replace(/Ç/g, 'C').replace(/ğ/g, 'g').replace(/Ğ/g, 'G')
      .replace(/ı/g, 'i').replace(/İ/g, 'I').replace(/ö/g, 'o').replace(/Ö/g, 'O')
      .replace(/ş/g, 's').replace(/Ş/g, 'S').replace(/ü/g, 'u').replace(/Ü/g, 'U')
      .replace(/â/g, 'a').replace(/Â/g, 'A').replace(/î/g, 'i').replace(/Î/g, 'I').replace(/û/g, 'u').replace(/Û/g, 'U');
  }

  generatePlannedStream(prompt, onThink, onStreamStart, onPiece, maxNewTokens = 128, temperature = 0.25, topK = 16, topP = 0.90, repeatPenalty = 1.12) {
    if (onThink) onThink('Baglam ve istem analiz ediliyor...');
    const stripped = String(prompt || '').trim().replace(/[.!?]+$/, '').trim();
    const folded = this.foldTurkishAscii(stripped);
    const fillers = new Set(['nedir', 'nasil', 'neden', 'ne', 'ise', 'yarar', 'midir', 'mi', 'mu', 'bir', 'tur', 'hangi', 'onemlidir', 'onemi']);
    const words = folded.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    const core = words.filter((w) => !fillers.has(w)).join(' ');
    const perspectives = [...new Set([String(prompt || '').trim(), stripped.toLowerCase(), folded, core].filter(Boolean))];
    if (perspectives.length === 0) perspectives.push(String(prompt || ''));
    if (onThink) onThink('Coklu sinir agi dusunce dallari degerlendiriliyor...');
    const candidates = [];
    for (let pi = 0; pi < perspectives.length; pi++) {
      for (const t of [0.02, Math.max(0.12, temperature)]) {
        const txt = this.generate(perspectives[pi], maxNewTokens, t, topK, topP, repeatPenalty);
        if (!txt) continue;
        const rWords = this.foldTurkishAscii(txt).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
        let hits = 0;
        for (const pw of words) {
          if (pw.length < 3 || fillers.has(pw)) continue;
          if (rWords.some((rw) => rw === pw || rw.startsWith(pw))) hits++;
        }
        candidates.push({ txt, score: hits * 2.0 + Math.min(1.5, txt.length / 50.0) - pi * 0.1 });
      }
    }
    candidates.sort((a, b) => b.score - a.score);
    const bestText = candidates.length > 0 ? candidates[0].txt : this.generate(prompt, maxNewTokens, temperature, topK, topP, repeatPenalty);
    if (onStreamStart) onStreamStart();
    if (onPiece && bestText) for (const w of bestText.split(/(\s+)/)) if (w) onPiece(w);
    return bestText;
  }

  generateChatPlannedStream(history, prompt, onThink, onStreamStart, onPiece, maxNewTokens = 128, temperature = 0.25, topK = 16, topP = 0.90, repeatPenalty = 1.12) {
    const cleanHist = (Array.isArray(history) ? history : [])
      .map((t) => ({ role: String((t && t.role) || 'user'), content: String((t && t.content) || '').trim() }))
      .filter((t) => t.content.length > 0);
    const trimmedPrompt = String(prompt || '').trim();
    if (trimmedPrompt) {
      const last = cleanHist[cleanHist.length - 1];
      if (!last || last.role.toLowerCase() !== 'user' || last.content !== trimmedPrompt) cleanHist.push({ role: 'user', content: trimmedPrompt });
    }
    if (cleanHist.length <= 1) return this.generatePlannedStream(trimmedPrompt, onThink, onStreamStart, onPiece, maxNewTokens, temperature, topK, topP, repeatPenalty);
    if (onThink) onThink('Sohbet gecmisi ve mevcut istem analiz ediliyor...');
    const ctxBudget = Math.max(32, this.cfg.max_seq_len - Math.min(maxNewTokens, Math.floor(this.cfg.max_seq_len / 2)));
    const mtIds = this.encodeConversationPrompt(cleanHist, ctxBudget);
    const soloIds = this.encodeChatPrompt(trimmedPrompt);
    const idVariants = [mtIds, soloIds];
    if (onThink) onThink('Coklu sohbet baglami ve dusunce dallari karsilastiriliyor...');
    const fillers = new Set(['nedir', 'nasil', 'neden', 'ne', 'ise', 'yarar', 'midir', 'mi', 'mu', 'bir', 'tur', 'hangi', 'onemlidir', 'onemi']);
    const words = this.foldTurkishAscii(trimmedPrompt).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    const candidates = [];
    for (let vi = 0; vi < idVariants.length; vi++) {
      for (const t of [0.02, Math.max(0.14, temperature)]) {
        const txt = this.generateFromIds(idVariants[vi], maxNewTokens, t, topK, topP, repeatPenalty);
        if (!txt) continue;
        const rWords = this.foldTurkishAscii(txt).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
        let hits = 0;
        for (const pw of words) {
          if (pw.length < 3 || fillers.has(pw)) continue;
          if (rWords.some((rw) => rw === pw || rw.startsWith(pw))) hits++;
        }
        candidates.push({ txt, score: hits * 2.0 + Math.min(1.5, txt.length / 50.0) + ((vi === 0 && hits > 0) ? 0.5 : 0) });
      }
    }
    candidates.sort((a, b) => b.score - a.score);
    const bestText = candidates.length > 0 ? candidates[0].txt : this.generateFromIds(mtIds, maxNewTokens, temperature, topK, topP, repeatPenalty);
    if (onStreamStart) onStreamStart();
    if (onPiece && bestText) for (const w of bestText.split(/(\s+)/)) if (w) onPiece(w);
    return bestText;
  }
}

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
    ].filter(Boolean);
    for (const p of candidates) if (fs.existsSync(p)) return { bin: p, mode: 'chromium-app' };
    for (const exe of ['msedge.exe', 'chrome.exe']) {
      const w = cp.spawnSync('where', [exe], { encoding: 'utf8' });
      if (w.status === 0 && (w.stdout || '').trim()) return { bin: w.stdout.trim().split(/\r?\n/)[0], mode: 'chromium-app' };
    }
    return { bin: null, mode: 'shell' };
  }
  if (platform === 'darwin') {
    for (const p of ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge']) {
      if (fs.existsSync(p)) return { bin: p, mode: 'chromium-app' };
    }
    return { bin: null, mode: 'shell' };
  }
  for (const cmd of ['google-chrome', 'chromium', 'chromium-browser', 'microsoft-edge']) {
    const whichRes = cp.spawnSync('which', [cmd], { encoding: 'utf8' });
    if (whichRes.status === 0 && (whichRes.stdout || '').trim()) return { bin: whichRes.stdout.trim().split(/\r?\n/)[0], mode: 'chromium-app' };
  }
  return { bin: null, mode: 'shell' };
}

async function launchLaiStudio(absModel, options = {}, ensureNativeAiBinary) {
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
    const child = cp.spawn(aiBin, ['worker', '--model', absModel], { stdio: ['pipe', 'pipe', 'pipe'], cwd: process.cwd() });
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
                nLayers: Number(parts[2] || 0), dModel: Number(parts[3] || 0), nHeads: Number(parts[4] || 0),
                vocab: Number(parts[5] || 0), params: Number(parts[6] || 0), fmtVer: parts[7] || '2',
                precision: parts[8] || 'f32', loss: parts[9] || '0.0', epochs: parts[10] || '0',
              },
            });
          } else {
            reject(new Error((line.startsWith('ERR\t') ? Buffer.from(line.slice(4), 'base64').toString('utf8') : line) || 'Worker failed'));
          }
        } else if (activeStream) {
          if (line.startsWith('THINK\t')) activeStream.onThink(Buffer.from(line.slice(6), 'base64').toString('utf8'));
          else if (line === 'STREAM_START') activeStream.onStart();
          else if (line.startsWith('TOK\t')) activeStream.onToken(Buffer.from(line.slice(4), 'base64').toString('utf8'));
          else if (line.startsWith('DONE\t')) { const s = activeStream; activeStream = null; s.onDone(Number(line.slice(5) || 0)); }
          else if (line.startsWith('ERR\t')) { const s = activeStream; activeStream = null; s.onError(new Error(Buffer.from(line.slice(4), 'base64').toString('utf8'))); }
          else if (line.startsWith('OK\t')) { const s = activeStream; activeStream = null; s.onDoneText(Buffer.from(line.slice(3), 'base64').toString('utf8')); }
        }
      }
    });
    child.on('error', (err) => { if (!settled) { settled = true; reject(err); } else if (activeStream) { const s = activeStream; activeStream = null; s.onError(err); } });
    child.on('exit', (code) => { if (!settled) { settled = true; reject(new Error(`Worker exited (${code})`)); } else if (activeStream) { const s = activeStream; activeStream = null; s.onError(new Error(`Worker exited (${code})`)); } });
  });

  if (aiBin) {
    try { const started = await startWorker(); worker = started.child; meta = started.info; } catch { worker = null; }
  }
  if (!worker) {
    backendLabel = 'Pure-JS Lityx Engine';
    jsModel = LaiJsModel.load(absModel);
    meta = {
      name: jsModel.name, nLayers: jsModel.cfg.n_layers, dModel: jsModel.cfg.d_model, nHeads: jsModel.cfg.n_heads,
      vocab: jsModel.cfg.vocab_size, params: jsModel.metrics.total_params, fmtVer: String(jsModel.version),
      precision: jsModel.precision, loss: jsModel.metrics.final_loss.toFixed(4), epochs: String(jsModel.metrics.epochs_trained),
    };
  }

  const storeDir = path.join(os.homedir(), '.lityx');
  const storeFile = path.join(storeDir, 'lai_studio_history.json');
  const modelKey = absModel.toLowerCase();
  const loadChats = () => { try { if (!fs.existsSync(storeFile)) return []; const raw = JSON.parse(fs.readFileSync(storeFile, 'utf8')); return Array.isArray(raw[modelKey]) ? raw[modelKey] : []; } catch { return []; } };
  const saveChats = (chats) => {
    try {
      fs.mkdirSync(storeDir, { recursive: true });
      let all = {};
      if (fs.existsSync(storeFile)) { try { all = JSON.parse(fs.readFileSync(storeFile, 'utf8')) || {}; } catch { all = {}; } }
      all[modelKey] = Array.isArray(chats) ? chats.slice(0, 100) : [];
      fs.writeFileSync(storeFile, JSON.stringify(all, null, 2), 'utf8');
    } catch {}
  };

  const studioHtmlPath = path.join(__dirname, 'lai-studio.html');
  if (!fs.existsSync(studioHtmlPath)) throw new Error(`LAI Studio UI asset not found: ${studioHtmlPath}`);
  const studioHtml = fs.readFileSync(studioHtmlPath, 'utf8');
  const authToken = crypto.randomBytes(16).toString('hex');

  const sseClients = new Set();
  let seenUiConnection = false, lastHeartbeatAt = Date.now(), shuttingDown = false, tempProfileDir = null;

  const shutdownAll = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    for (const res of sseClients) try { res.end(); } catch {}
    sseClients.clear();
    if (worker) { try { worker.stdin.write('QUIT\n'); worker.stdin.end(); } catch {} setTimeout(() => { try { worker.kill(); } catch {} }, 250); }
    if (tempProfileDir) setTimeout(() => { try { fs.rmSync(tempProfileDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); } catch {} }, 350);
    try { server.close(); } catch {}
    setTimeout(() => process.exit(0), 300);
  };

  const readJsonBody = (req) => new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 4 * 1024 * 1024) reject(new Error('Body too large')); });
    req.on('end', () => { try { resolve(body ? JSON.parse(body) : {}); } catch { resolve({}); } });
    req.on('error', reject);
  });

  const streamPlannedAsk = (prompt, history, callbacks) => {
    const cleanHistory = Array.isArray(history)
      ? history.filter((m) => m && typeof m.content === 'string' && m.content.trim().length > 0).slice(-8).map((m) => ({ role: String(m.role || 'user'), content: String(m.content).trim() }))
      : [];
    const task = async () => {
      if (worker) {
        await new Promise((resolve, reject) => {
          activeStream = {
            onThink: callbacks.onThink, onStart: callbacks.onStart, onToken: callbacks.onToken,
            onDone: (ms) => { callbacks.onDone(ms); resolve(); },
            onDoneText: (txt) => { callbacks.onStart(); if (txt) callbacks.onToken(txt); callbacks.onDone(0); resolve(); },
            onError: (err) => reject(err),
          };
          if (cleanHistory.length > 0) {
            worker.stdin.write(`STREAM_CHAT\t${Buffer.from(JSON.stringify({ prompt, history: cleanHistory }), 'utf8').toString('base64')}\t0.25\t16\t128\n`);
          } else {
            worker.stdin.write(`STREAM_PLAN\t${Buffer.from(prompt, 'utf8').toString('base64')}\t0.25\t16\t128\n`);
          }
        });
      } else {
        const t0 = Date.now();
        jsModel.generateChatPlannedStream(cleanHistory, prompt, callbacks.onThink, callbacks.onStart, callbacks.onToken, 128, 0.25, 16, 0.90, 1.12);
        callbacks.onDone(Date.now() - t0);
      }
    };
    const next = askQueue.then(task, task);
    askQueue = next.catch(() => {});
    return next;
  };

  const server = http.createServer(async (req, res) => {
    const parsedUrl = new URL(req.url || '/', 'http://127.0.0.1');
    if (parsedUrl.searchParams.get('token') !== authToken) { res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Forbidden'); return; }
    if (req.method === 'GET' && parsedUrl.pathname === '/') {
      seenUiConnection = true; lastHeartbeatAt = Date.now();
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(studioHtml); return;
    }
    if (req.method === 'GET' && parsedUrl.pathname === '/api/meta') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ fileName: modelFileName, modelPath: absModel, fileSize: fmtBytesShort(fsize), backendLabel, ...meta })); return;
    }
    if (req.method === 'GET' && parsedUrl.pathname === '/api/chats') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify({ chats: loadChats() })); return;
    }
    if (req.method === 'POST' && parsedUrl.pathname === '/api/chats') {
      const body = await readJsonBody(req); saveChats(body.chats);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify({ ok: true })); return;
    }
    if (req.method === 'GET' && parsedUrl.pathname === '/api/events') {
      seenUiConnection = true; lastHeartbeatAt = Date.now();
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', 'Connection': 'keep-alive' });
      res.write('event: ready\ndata: {}\n\n'); sseClients.add(res);
      req.on('close', () => sseClients.delete(res)); return;
    }
    if (req.method === 'POST' && parsedUrl.pathname === '/api/heartbeat') { seenUiConnection = true; lastHeartbeatAt = Date.now(); res.writeHead(204); res.end(); return; }
    if (req.method === 'POST' && parsedUrl.pathname === '/api/shutdown') { res.writeHead(204); res.end(); shutdownAll(); return; }
    if (req.method === 'POST' && parsedUrl.pathname === '/api/chat') {
      seenUiConnection = true; lastHeartbeatAt = Date.now();
      const body = await readJsonBody(req);
      const prompt = String(body.prompt || '').trim();
      const history = Array.isArray(body.history) ? body.history : [];
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', 'Connection': 'keep-alive' });
      const sendEvent = (ev, obj) => { if (!res.writableEnded) res.write(`event: ${ev}\ndata: ${JSON.stringify(obj)}\n\n`); };
      if (!prompt) { sendEvent('error', { message: 'Boş mesaj gönderilemez.' }); res.end(); return; }
      try {
        await streamPlannedAsk(prompt, history, {
          onThink: (phase) => sendEvent('think', { phase }),
          onStart: () => sendEvent('start', {}),
          onToken: (piece) => sendEvent('token', { piece }),
          onDone: (ms) => sendEvent('done', { ms }),
        });
      } catch (err) { sendEvent('error', { message: err && err.message ? err.message : 'Model hatası' }); }
      if (!res.writableEnded) res.end();
      return;
    }
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Not found');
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
      const appChild = cp.spawn(browser.bin, [`--app=${appUrl}`, `--user-data-dir=${tempProfileDir}`, '--window-size=1220,820', '--no-first-run', '--no-default-browser-check', '--disable-extensions'], { stdio: 'ignore', detached: false });
      appChild.on('exit', () => { if (seenUiConnection || (Date.now() - spawnedAt) > 1500) shutdownAll(); });
    } else if (process.platform === 'win32') cp.spawn('cmd', ['/c', 'start', '', appUrl], { stdio: 'ignore', detached: true }).unref();
    else if (process.platform === 'darwin') cp.spawn('open', [appUrl], { stdio: 'ignore', detached: true }).unref();
    else if (process.env.DISPLAY || process.env.WAYLAND_DISPLAY) cp.spawn('xdg-open', [appUrl], { stdio: 'ignore', detached: true }).unref();
  }

  const watchdog = setInterval(() => {
    if (shuttingDown) { clearInterval(watchdog); return; }
    if (seenUiConnection && sseClients.size === 0 && (Date.now() - lastHeartbeatAt) > 4500) { clearInterval(watchdog); shutdownAll(); }
  }, 1000);
  if (watchdog.unref) watchdog.unref();
  process.on('SIGINT', shutdownAll);
  process.on('SIGTERM', shutdownAll);
}

module.exports = { LaiJsModel, launchLaiStudio };
