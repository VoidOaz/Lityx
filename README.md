# Lityx Programming Language

**Lityx** (`.lx`) is a low-level, English-based, statically typed programming language compiled directly to native machine code via **LLVM**. Its compiler core is written in **Rust**, paired with a **C++** LLVM backend and native runtime. Lityx never transpiles to C or any other language.

## Quick Example

```lx
package core.modules.test

import std.io

print("Hello, World!")
```

## CLI Commands (`lityx` / `lx`)

```bash
# Show all available commands
lityx
lx

# Compile and run a Lityx source file (LLVM ORC LLJIT, ~10-15ms)
lityx run examples/core/modules/test.lx
lx run examples/core/modules/test.lx

# Build a standalone native executable
lityx build examples/fibonacci.lx -o fib --opt O3

# Inspect compiler stages
lityx check examples/fibonacci.lx
lityx emit-ir examples/core/modules/test.lx
lityx ast examples/core/modules/test.lx
```

## Architecture

- `compiler/lityx-span` — Source locations, spans, and colored diagnostics (Rust)
- `compiler/lityx-lexer` — Zero-copy-friendly tokenizer for `.lx` files (Rust)
- `compiler/lityx-ast` — Complete Abstract Syntax Tree definitions (Rust)
- `compiler/lityx-parser` — Recursive-descent & Pratt expression parser (Rust)
- `compiler/lityx-sema` — Package validation, symbol resolution, type & `unsafe` checker (Rust)
- `compiler/lityx-codegen` — Direct AST/HIR lowering to LLVM IR via C-ABI FFI (Rust)
- `compiler/cpp` — Native LLVM IR builder, PassBuilder, TargetMachine & ORC LLJIT engine (C++)
- `compiler/lityx-cli` — `lityx` and `lx` CLI drivers (Rust)
- `runtime/` — High-performance native runtime (`lityx_rt`) (C++)
- `stdlib/std/` — Standard library modules (`io`, `math`, `mem`, `time`, `fs`, `os`, `str`)
- `vscode-lityx/` — Official Visual Studio Code extension, syntax highlighting, `.lx` file icon & `.vsix` package

## Building the Compiler (Requires Rust + LLVM 16+)

```bash
cargo build --release --workspace
```
