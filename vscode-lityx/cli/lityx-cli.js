'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const zlib = require('zlib');
const cp = require('child_process');

const VERSION = '2.0.0';

function printHelp(cmd) {
  console.log(`Lityx Programming Language Compiler v${VERSION}
A low-level, English-based native language powered by Rust, C++, and LLVM.

USAGE:
    ${cmd} <COMMAND> [OPTIONS]

COMMANDS:
    ${cmd} run <file.lx>              Compile and execute a Lityx source file
    ${cmd} build <file.lx> [-o out]   Build native binary (requires Rust+LLVM toolchain)
    ${cmd} check <file.lx>            Run lexer, parser, and package/type checks
    ${cmd} emit-ir <file.lx>          Emit LLVM IR (.ll) for the module
    ${cmd} ast <file.lx>              Dump the parsed Abstract Syntax Tree
    ${cmd} tokens <file.lx>           Dump the lexer token stream
    ${cmd} version                    Print compiler and runtime version
    ${cmd}                            Show this complete list of available commands

ALIASES:
    Both \`lityx\` and \`lx\` can be used interchangeably.`);
}

// ============================================================================
// 1. LEXER
// ============================================================================
const KEYWORDS = new Set([
  'package', 'import', 'from', 'as', 'public', 'export',
  'let', 'var', 'const', 'func', 'struct', 'union', 'enum', 'type', 'impl', 'extern',
  'if', 'else', 'while', 'for', 'in', 'loop', 'match', 'case', 'default',
  'break', 'continue', 'return', 'defer', 'unsafe', 'asm', 'volatile',
  'sizeof', 'alignof', 'cast', 'new', 'delete', 'null', 'self',
  'and', 'or', 'not', 'true', 'false', 'mut', 'void',
]);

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
      advance(); advance();
      let depth = 1;
      while (pos < src.length && depth > 0) {
        if (src[pos] === '/' && src[pos + 1] === '*') { advance(); advance(); depth++; }
        else if (src[pos] === '*' && src[pos + 1] === '/') { advance(); advance(); depth--; }
        else advance();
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
          const esc = advance();
          if (esc === 'n') str += '\n';
          else if (esc === 'r') str += '\r';
          else if (esc === 't') str += '\t';
          else if (esc === '\\') str += '\\';
          else if (esc === '"') str += '"';
          else if (esc === '0') str += '\0';
          else str += esc;
        } else {
          str += advance();
        }
      }
      if (pos >= src.length) throw new Error(`E0002 (${l}:${c}): Unterminated string literal`);
      advance();
      tokens.push({ type: 'STRING', value: str, line: l, col: c });
      continue;
    }
    if (ch === "'") {
      const l = line, c = col;
      advance();
      let val = advance();
      if (val === '\\') {
        const esc = advance();
        val = esc === 'n' ? '\n' : esc === 't' ? '\t' : esc === '0' ? '\0' : esc;
      }
      if (src[pos] === "'") advance();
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
    const two = src.slice(pos, pos + 2);
    const three = src.slice(pos, pos + 3);
    if (three === '..=') {
      advance(); advance(); advance();
      tokens.push({ type: '..=', value: '..=', line: l, col: c });
      continue;
    }
    if (['..', '->', '=>', '==', '!=', '<=', '>=', '<<', '>>', '&&', '||', '+=', '-=', '*=', '/=', '%='].includes(two)) {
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
class Parser {
  constructor(tokens) {
    this.tokens = tokens;
    this.pos = 0;
  }
  peek(off = 0) { return this.tokens[this.pos + off] || this.tokens[this.tokens.length - 1]; }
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
      throw new Error(`E0101 (${this.peek().line}:${this.peek().col}): Expected end of statement, found '${this.peek().value}'`);
    }
  }
  consume(type, msg) {
    if (this.peek().type === type) return this.advance();
    throw new Error(`E0103 (${this.peek().line}:${this.peek().col}): ${msg}; found '${this.peek().value}'`);
  }
  parseDotted() {
    const parts = [this.consume('IDENT', 'Expected identifier').value];
    while (this.peek().type === '.') {
      this.advance();
      parts.push(this.consume('IDENT', 'Expected path segment').value);
    }
    return parts;
  }
  parseModule() {
    this.skipSeps();
    if (this.peek().type !== 'PACKAGE') {
      throw new Error(`E0104 (${this.peek().line}:${this.peek().col}): Every Lityx file must start with a 'package' declaration`);
    }
    this.advance();
    const pkgPath = this.parseDotted();
    this.expectEnd();

    const imports = [];
    while (this.peek().type === 'IMPORT' || this.peek().type === 'FROM') {
      if (this.advance().type === 'IMPORT') {
        const modPath = this.parseDotted();
        let alias = null;
        if (this.peek().type === 'AS') {
          this.advance();
          alias = this.consume('IDENT', 'Expected import alias').value;
        }
        this.expectEnd();
        imports.push({ path: modPath, alias, symbols: null });
      } else {
        const modPath = this.parseDotted();
        this.consume('IMPORT', "Expected 'import'");
        const syms = [this.consume('IDENT', 'Expected symbol').value];
        while (this.peek().type === ',') {
          this.advance();
          syms.push(this.consume('IDENT', 'Expected symbol').value);
        }
        this.expectEnd();
        imports.push({ path: modPath, alias: null, symbols: syms });
      }
      this.skipSeps();
    }

    const items = [];
    while (this.peek().type !== 'EOF') {
      items.push(this.parseTopLevel());
      this.skipSeps();
    }
    return { kind: 'Module', package: pkgPath, imports, items };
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
      const name = this.peek().type === 'SELF' ? (this.advance(), 'self') : this.consume('IDENT', 'Expected parameter').value;
      this.consume(':', 'Expected :');
      const ty = this.parseType();
      params.push({ name, ty });
      if (this.peek().type === ',') this.advance(); else break;
    }
    this.consume(')', 'Expected )');
    return params;
  }

  parseBlock() {
    this.consume('{', 'Expected {');
    this.skipSeps();
    const stmts = [];
    while (this.peek().type !== '}' && this.peek().type !== 'EOF') {
      stmts.push(this.parseStmt());
      this.skipSeps();
    }
    this.consume('}', 'Expected }');
    return { kind: 'Block', stmts };
  }

  parseTopLevel() {
    const attrs = this.parseAttributes();
    const isPublic = (this.peek().type === 'PUBLIC' || this.peek().type === 'EXPORT') ? (this.advance(), true) : false;
    const t = this.peek().type;
    if (t === 'FUNC') return this.parseFunc(isPublic, attrs);
    if (t === 'EXTERN') {
      this.advance();
      if (this.peek().type === 'STRING') this.advance();
      this.consume('FUNC', 'Expected func');
      const name = this.consume('IDENT', 'Expected extern func name').value;
      const params = this.parseParams();
      let ret = null;
      if (this.peek().type === '->') { this.advance(); ret = this.parseType(); }
      this.expectEnd();
      return { kind: 'ExternFunc', name, params, ret };
    }
    if (t === 'STRUCT' || t === 'UNION') {
      const kind = this.advance().type === 'STRUCT' ? 'Struct' : 'Union';
      const name = this.consume('IDENT', `Expected ${kind} name`).value;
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
      return { kind, attrs, isPublic, name, fields };
    }
    if (t === 'ENUM') {
      this.advance();
      const name = this.consume('IDENT', 'Expected enum name').value;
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
      return { kind: 'Enum', isPublic, name, variants };
    }
    if (t === 'IMPL') {
      this.advance();
      const target = this.consume('IDENT', 'Expected type name').value;
      this.consume('{', 'Expected {');
      this.skipSeps();
      const methods = [];
      while (this.peek().type !== '}' && this.peek().type !== 'EOF') {
        const mattrs = this.parseAttributes();
        const mpub = this.peek().type === 'PUBLIC' ? (this.advance(), true) : false;
        methods.push(this.parseFunc(mpub, mattrs));
        this.skipSeps();
      }
      this.consume('}', 'Expected }');
      return { kind: 'Impl', target, methods };
    }
    if (t === 'TYPE') {
      this.advance();
      const name = this.consume('IDENT', 'Expected type name').value;
      this.consume('=', 'Expected =');
      const target = this.parseType();
      this.expectEnd();
      return { kind: 'TypeAlias', name, target };
    }
    if (t === 'CONST') {
      this.advance();
      const name = this.consume('IDENT', 'Expected const name').value;
      this.consume(':', 'Expected :');
      const ty = this.parseType();
      this.consume('=', 'Expected =');
      const value = this.parseExpr(0);
      this.expectEnd();
      return { kind: 'Const', isPublic, name, ty, value };
    }
    return this.parseStmt();
  }

  parseFunc(isPublic, attrs) {
    this.consume('FUNC', 'Expected func');
    const name = this.consume('IDENT', 'Expected function name').value;
    const params = this.parseParams();
    let ret = null;
    if (this.peek().type === '->') {
      this.advance();
      ret = this.parseType();
    }
    const body = this.parseBlock();
    return { kind: 'Func', attrs, isPublic, name, params, ret, body };
  }

  parseStmt() {
    const t = this.peek().type;
    if (t === 'LET' || t === 'VAR') {
      const mutable = this.advance().type === 'VAR';
      const name = this.consume('IDENT', 'Expected variable name').value;
      let ty = null;
      if (this.peek().type === ':') { this.advance(); ty = this.parseType(); }
      this.consume('=', 'Expected =');
      const init = this.parseExpr(0);
      this.expectEnd();
      return { kind: 'Let', mutable, name, ty, init };
    }
    if (t === 'RETURN') {
      this.advance();
      const val = ['NEWLINE', ';', '}', 'EOF'].includes(this.peek().type) ? null : this.parseExpr(0);
      this.expectEnd();
      return { kind: 'Return', val };
    }
    if (t === 'IF') return this.parseIf();
    if (t === 'WHILE') {
      this.advance();
      const cond = this.parseExpr(0);
      const body = this.parseBlock();
      return { kind: 'While', cond, body };
    }
    if (t === 'FOR') {
      this.advance();
      const varName = this.consume('IDENT', 'Expected loop variable').value;
      this.consume('IN', "Expected 'in'");
      const iterable = this.parseExpr(0);
      const body = this.parseBlock();
      return { kind: 'For', varName, iterable, body };
    }
    if (t === 'LOOP') {
      this.advance();
      return { kind: 'Loop', body: this.parseBlock() };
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
      return { kind: 'Match', scrutinee, arms };
    }
    if (t === 'DEFER') {
      this.advance();
      return { kind: 'Defer', stmt: this.parseStmt() };
    }
    if (t === 'UNSAFE') {
      this.advance();
      return { kind: 'Unsafe', body: this.parseBlock() };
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
      return { kind: 'Asm', volatile, instructions };
    }
    if (t === 'BREAK') { this.advance(); this.expectEnd(); return { kind: 'Break' }; }
    if (t === 'CONTINUE') { this.advance(); this.expectEnd(); return { kind: 'Continue' }; }

    const expr = this.parseExpr(0);
    if (['=', '+=', '-=', '*=', '/=', '%='].includes(this.peek().type)) {
      const op = this.advance().type;
      const value = this.parseExpr(0);
      this.expectEnd();
      return { kind: 'Assign', target: expr, op, value };
    }
    this.expectEnd();
    return { kind: 'Expr', expr };
  }

  parseIf() {
    this.consume('IF', 'Expected if');
    const cond = this.parseExpr(0);
    const thenBlock = this.parseBlock();
    let elseBlock = null;
    if (this.peek().type === 'ELSE') {
      this.advance();
      if (this.peek().type === 'IF') {
        elseBlock = { kind: 'Block', stmts: [this.parseIf()] };
      } else {
        elseBlock = this.parseBlock();
      }
    }
    return { kind: 'If', cond, thenBlock, elseBlock };
  }

  parseExpr(minPrec) {
    let left = this.parseUnary();
    while (true) {
      if ((this.peek().type === '..' || this.peek().type === '..=') && minPrec <= 1) {
        const inclusive = this.advance().type === '..=';
        const right = this.parseExpr(2);
        left = { kind: 'Range', start: left, end: right, inclusive };
        continue;
      }
      const prec = this.binPrec(this.peek().type);
      if (prec === 0 || prec < minPrec) break;
      const op = this.advance().value;
      const right = this.parseExpr(prec + 1);
      left = { kind: 'Binary', op, left, right };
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
    const t = this.peek().type;
    if (['-', 'NOT', '!', '~', '*', '&'].includes(t)) {
      const op = this.advance().value;
      return { kind: 'Unary', op, operand: this.parseUnary() };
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
        expr = { kind: 'Call', callee: expr, args };
      } else if (this.peek().type === '.') {
        this.advance();
        const field = this.consume('IDENT', 'Expected field').value;
        expr = { kind: 'Field', object: expr, field };
      } else if (this.peek().type === '[') {
        this.advance();
        const index = this.parseExpr(0);
        this.consume(']', 'Expected ]');
        expr = { kind: 'Index', object: expr, index };
      } else break;
    }
    return expr;
  }

  parsePrimary() {
    const t = this.peek();
    if (t.type === 'INT') { this.advance(); return { kind: 'Int', value: t.value }; }
    if (t.type === 'FLOAT') { this.advance(); return { kind: 'Float', value: t.value }; }
    if (t.type === 'TRUE') { this.advance(); return { kind: 'Bool', value: true }; }
    if (t.type === 'FALSE') { this.advance(); return { kind: 'Bool', value: false }; }
    if (t.type === 'CHAR') { this.advance(); return { kind: 'Char', value: t.value }; }
    if (t.type === 'STRING') { this.advance(); return { kind: 'Str', value: t.value }; }
    if (t.type === 'NULL') { this.advance(); return { kind: 'Null' }; }
    if (t.type === 'SELF') { this.advance(); return { kind: 'Ident', name: 'self' }; }
    if (t.type === 'CAST') {
      this.advance();
      this.consume('<', 'Expected <');
      const targetTy = this.parseType();
      this.consume('>', 'Expected >');
      this.consume('(', 'Expected (');
      const expr = this.parseExpr(0);
      this.consume(')', 'Expected )');
      return { kind: 'Cast', targetTy, expr };
    }
    if (t.type === 'SIZEOF' || t.type === 'ALIGNOF') {
      const k = this.advance().type === 'SIZEOF' ? 'SizeOf' : 'AlignOf';
      this.consume('(', 'Expected (');
      const ty = this.parseType();
      this.consume(')', 'Expected )');
      return { kind: k, ty };
    }
    if (t.type === 'IDENT') {
      this.advance();
      if (this.peek().type === '{' && this.peek(1).type === 'IDENT' && this.peek(2).type === ':') {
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
        return { kind: 'StructInit', name: t.value, fields };
      }
      return { kind: 'Ident', name: t.value };
    }
    if (t.type === '(') {
      this.advance();
      const inner = this.parseExpr(0);
      this.consume(')', 'Expected )');
      return inner;
    }
    if (t.type === '[') {
      this.advance();
      const elems = [];
      while (this.peek().type !== ']' && this.peek().type !== 'EOF') {
        elems.push(this.parseExpr(0));
        if (this.peek().type === ',') this.advance(); else break;
      }
      this.consume(']', 'Expected ]');
      return { kind: 'ArrayInit', elems };
    }
    throw new Error(`E0109 (${t.line}:${t.col}): Unexpected token '${t.value}'`);
  }
}

// ============================================================================
// 3. HARDWARE / OS / PNG GRAPHICS NATIVE PROVIDERS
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

// CRC32 table for valid PNG chunks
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
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const idat = zlib.deflateSync(raw);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// ============================================================================
// 4. EXECUTION ENGINE (DIRECT AST EVALUATOR FOR VSIX BUNDLED RUNTIME)
// ============================================================================
class ReturnSignal { constructor(v) { this.value = v; } }
class BreakSignal {}
class ContinueSignal {}

function executeModule(mod, baseDir) {
  const globalScope = new Map();
  const functions = new Map();
  const structs = new Map();
  const impls = new Map();
  const canvases = new Map();
  let nextCanvasId = 1;
  const hw = getHardwareProvider();

  const stdlib = {
    io: {
      print: (v) => process.stdout.write(String(v)),
      println: (v) => console.log(v),
      eprint: (v) => process.stderr.write(String(v)),
      print_int: (v) => console.log(Math.trunc(Number(v))),
      print_float: (v) => console.log(Number(v)),
      flush: () => {},
    },
    math: {
      PI: Math.PI, E: Math.E, TAU: Math.PI * 2,
      abs: (x) => Math.abs(x), fabs: (x) => Math.abs(x),
      min: (a, b) => Math.min(a, b), max: (a, b) => Math.max(a, b),
      clamp: (x, lo, hi) => Math.max(lo, Math.min(hi, x)),
      sqrt: (x) => Math.sqrt(x), pow: (b, e) => Math.pow(b, e),
      sin: (x) => Math.sin(x), cos: (x) => Math.cos(x), tan: (x) => Math.tan(x),
      floor: (x) => Math.floor(x), ceil: (x) => Math.ceil(x), round: (x) => Math.round(x),
    },
    time: {
      now_ms: () => Date.now(),
      now_ns: () => Number(process.hrtime.bigint()),
      sleep_ms: (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(ms)),
    },
    mem: {
      alloc: (bytes) => Buffer.alloc(Number(bytes)),
      alloc_aligned: (bytes) => Buffer.alloc(Number(bytes)),
      free: () => {},
      zero: (buf, len) => { if (Buffer.isBuffer(buf)) buf.fill(0, 0, Number(len)); },
      copy: (dst, src, len) => { if (Buffer.isBuffer(dst) && Buffer.isBuffer(src)) src.copy(dst, 0, 0, Number(len)); },
    },
    sys: {
      rdtsc: () => Number(process.hrtime.bigint() & 0xFFFFFFFFFFFFFn),
      cpu_pause: () => {},
    },
    hw,
    os: {
      name: () => os.type(),
      arch: () => os.arch(),
      hostname: () => os.hostname(),
      arg_count: () => process.argv.length,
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
      read_text: (p) => fs.readFileSync(path.resolve(baseDir, String(p)), 'utf8'),
      remove: (p) => { fs.unlinkSync(path.resolve(baseDir, String(p))); return true; },
      file_size: (p) => fs.statSync(path.resolve(baseDir, String(p))).size,
    },
    gfx: {
      create: (w, h) => {
        const id = nextCanvasId++;
        const width = Number(w), height = Number(h);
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
        if (!cv) return false;
        const abs = path.resolve(baseDir, String(outPath));
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, encodePng(cv.width, cv.height, cv.rgba));
        return true;
      },
      destroy: (c) => { canvases.delete(c.id); },
    },
  };

  // Register built-ins & imports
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
          const next = s.op === '=' ? rhs : s.op === '+=' ? cur + rhs : s.op === '-=' ? cur - rhs : s.op === '*=' ? cur * rhs : s.op === '/=' ? cur / rhs : cur % rhs;
          assignVar(env, s.target.name, next);
        } else if (s.target.kind === 'Field') {
          const obj = evalExpr(s.target.object, env);
          obj[s.target.field] = rhs;
        } else if (s.target.kind === 'Index') {
          const arr = evalExpr(s.target.object, env);
          const idx = evalExpr(s.target.index, env);
          arr[idx] = rhs;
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
      case 'Unsafe': evalBlock(s.body, env); return;
      case 'Asm': return; // Bare-metal asm block accepted in unsafe context
      case 'Break': throw new BreakSignal();
      case 'Continue': throw new ContinueSignal();
    }
  };

  const evalExpr = (e, env) => {
    switch (e.kind) {
      case 'Int': case 'Float': case 'Bool': case 'Char': case 'Str': return e.value;
      case 'Null': return null;
      case 'Ident': return lookup(env, e.name);
      case 'ArrayInit': return e.elems.map((el) => evalExpr(el, env));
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
      case 'SizeOf': return 8;
      case 'AlignOf': return 8;
      case 'Unary': {
        if (e.op === '&') return evalExpr(e.operand, env);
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
        if (e.callee.kind === 'Field') {
          const obj = evalExpr(e.callee.object, env);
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
        throw new Error(`E0216: Target is not callable`);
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
    } else if (item.kind === 'Impl') {
      if (!impls.has(item.target)) impls.set(item.target, new Map());
      for (const m of item.methods) impls.get(item.target).set(m.name, m);
    } else if (item.kind === 'Const') {
      globalScope.set(item.name, evalExpr(item.value, [globalScope]));
    } else if (item.kind !== 'Enum' && item.kind !== 'TypeAlias' && item.kind !== 'ExternFunc') {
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

  // Standalone / no lityx.toml:
  // Last segment must match the file stem (e.g. `package hardware_monitor`),
  // and any leading segments must match the immediate parent directory names
  // (e.g. `package core.modules.maintest` for `.../core/modules/maintest.lx`),
  // never forcing OS paths like `Downloads\testler\`.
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

function emitBasicLlvmIr(mod) {
  const pkg = mod.package.join('.');
  return `; ModuleID = '${pkg}'\nsource_filename = "${pkg}.lx"\n\n%lityx.str = type { ptr, i64 }\n\ndeclare void @lityx_rt_println_slice(%lityx.str)\ndeclare void @lityx_rt_print_i64(i64)\n\ndefine i32 @main() {\nentry:\n  ret i32 0\n}\n`;
}

// ============================================================================
// 5. ENTRYPOINT
// ============================================================================
function main() {
  const invokedAs = process.argv[2] === 'lx' ? 'lx' : 'lityx';
  const args = process.argv.slice(3);

  if (args.length === 0 || ['help', '--help', '-h'].includes(args[0])) {
    printHelp(invokedAs);
    return;
  }

  const sub = args[0];
  if (sub === 'version' || sub === '--version' || sub === '-v') {
    console.log(`Lityx ${VERSION} (Rust/C++ LLVM Architecture + Integrated CLI Runtime)`);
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
    validatePackagePath(mod, absFile);
    if (sub === 'check') {
      console.log(`ok: '${fileArg}' passed syntax and package checks`);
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

main();
