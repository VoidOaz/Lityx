use std::fs;
use std::path::{Path, PathBuf};
use std::process::{self, Command};

use lityx_ast::Module;
use lityx_codegen::{LlvmCodegen, OptLevel};
use lityx_lexer::Lexer;
use lityx_parser::Parser;
use lityx_sema::SemanticAnalyzer;

const VERSION: &str = env!("CARGO_PKG_VERSION");

pub fn run_cli(invoked_as: &str) {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.is_empty() || matches!(args[0].as_str(), "help" | "--help" | "-h") {
        print_help(invoked_as);
        return;
    }

    match args[0].as_str() {
        "run" => {
            let file = require_file_arg(&args, 1, invoked_as);
            cmd_run(&file);
        }
        "runai" => {
            let Some(model_arg) = args.get(1) else {
                eprintln!("error: missing <model.lai> argument\nUsage: {} runai <model.lai>", invoked_as);
                process::exit(1);
            };
            cmd_runai(Path::new(model_arg));
        }
        "build" => {
            let file = require_file_arg(&args, 1, invoked_as);
            let output = parse_flag(&args, "-o");
            let opt = parse_opt(&args);
            cmd_build(&file, output.as_deref(), opt);
        }
        "check" => {
            let file = require_file_arg(&args, 1, invoked_as);
            let _ = compile_frontend(&file);
            println!("ok: '{}' passed syntax and semantic checks", file.display());
        }
        "emit-ir" => {
            let file = require_file_arg(&args, 1, invoked_as);
            let opt = parse_opt(&args);
            let module = compile_frontend(&file);
            let cg = LlvmCodegen::compile_module(&module).unwrap_or_else(|e| fatal(&e));
            let ir = cg.emit_ir(opt).unwrap_or_else(|e| fatal(&e));
            print!("{}", ir);
        }
        "emit-asm" => {
            let file = require_file_arg(&args, 1, invoked_as);
            let opt = parse_opt(&args);
            let out = file.with_extension("s");
            let module = compile_frontend(&file);
            let cg = LlvmCodegen::compile_module(&module).unwrap_or_else(|e| fatal(&e));
            cg.emit_asm(&out, opt).unwrap_or_else(|e| fatal(&e));
            println!("wrote assembly to {}", out.display());
        }
        "ast" => {
            let file = require_file_arg(&args, 1, invoked_as);
            let module = compile_frontend(&file);
            println!("{:#?}", module);
        }
        "tokens" => {
            let file = require_file_arg(&args, 1, invoked_as);
            let src = read_source(&file);
            let tokens = Lexer::new(&src).tokenize().unwrap_or_else(|diags| {
                for d in diags {
                    eprint!("{}", d.render(&file.display().to_string(), &src));
                }
                process::exit(1);
            });
            for tok in tokens {
                println!("{:?} ({}:{})", tok.kind, tok.span.line, tok.span.col);
            }
        }
        "version" | "--version" | "-v" => {
            println!("Lityx {} (Rust Frontend + C++ LLVM Native Backend)", VERSION);
        }
        unknown => {
            eprintln!("error: unknown command '{}'\n", unknown);
            print_help(invoked_as);
            process::exit(1);
        }
    }
}

pub fn print_help(cmd: &str) {
    println!(
        "Lityx Programming Language Compiler v{ver}
A low-level, English-based native language powered by Rust, C++, and LLVM.

USAGE:
    {cmd} <COMMAND> [OPTIONS]

COMMANDS:
    {cmd} run <file.lx>              Compile and execute a Lityx source file via LLVM ORC LLJIT
    {cmd} runai <model.lai>          Launch LAI Studio desktop AI app with a trained .lai model
    {cmd} build <file.lx> [-o out]   Compile a Lityx source file into a native executable
    {cmd} check <file.lx>            Run lexer, parser, and semantic type checks
    {cmd} emit-ir <file.lx>          Print generated LLVM IR for the module
    {cmd} emit-asm <file.lx>         Emit native target assembly (.s)
    {cmd} ast <file.lx>              Dump the parsed Abstract Syntax Tree
    {cmd} tokens <file.lx>           Dump the lexer token stream
    {cmd} version                    Print compiler and LLVM backend version
    {cmd}                            Show this complete list of available commands

ALIASES:
    Both `lityx` and `lx` can be used interchangeably.

OPTIONS:
    --opt <O0|O1|O2|O3>              Set LLVM optimization level (default: O2)
    -o <output>                      Specify output binary path for `build`",
        ver = VERSION,
        cmd = cmd
    );
}

fn require_file_arg(args: &[String], idx: usize, cmd: &str) -> PathBuf {
    let Some(raw) = args.get(idx) else {
        eprintln!("error: missing <file.lx> argument\nUsage: {} {} <file.lx>", cmd, args[0]);
        process::exit(1);
    };
    let path = PathBuf::from(raw);
    if path.extension().and_then(|e| e.to_str()) != Some("lx") {
        eprintln!("error: Lityx source files must use the '.lx' extension: {}", path.display());
        process::exit(1);
    }
    path
}

fn parse_flag(args: &[String], flag: &str) -> Option<String> {
    args.windows(2)
        .find(|w| w[0] == flag)
        .map(|w| w[1].clone())
}

fn parse_opt(args: &[String]) -> OptLevel {
    match parse_flag(args, "--opt").as_deref() {
        Some("O0") => OptLevel::O0,
        Some("O1") => OptLevel::O1,
        Some("O3") => OptLevel::O3,
        _ => OptLevel::O2,
    }
}

fn read_source(path: &Path) -> String {
    fs::read_to_string(path).unwrap_or_else(|e| {
        eprintln!("error: failed to read '{}': {}", path.display(), e);
        process::exit(1);
    })
}

fn compile_frontend(path: &Path) -> Module {
    let src = read_source(path);
    let file_str = path.display().to_string();

    let tokens = Lexer::new(&src).tokenize().unwrap_or_else(|diags| {
        for d in diags {
            eprint!("{}", d.render(&file_str, &src));
        }
        process::exit(1);
    });

    let module = Parser::new(tokens).parse_module().unwrap_or_else(|diags| {
        for d in diags {
            eprint!("{}", d.render(&file_str, &src));
        }
        process::exit(1);
    });

    let project_root = detect_project_root(path);
    SemanticAnalyzer::new()
        .analyze(&module, Some(path), project_root.as_deref())
        .unwrap_or_else(|diags| {
            for d in diags {
                eprint!("{}", d.render(&file_str, &src));
            }
            process::exit(1);
        });

    module
}

fn detect_project_root(file_path: &Path) -> Option<PathBuf> {
    let abs = file_path.canonicalize().unwrap_or_else(|_| file_path.to_path_buf());
    let mut cur = abs.parent();
    while let Some(dir) = cur {
        if dir.join("lityx.toml").exists() {
            return Some(dir.to_path_buf());
        }
        cur = dir.parent();
    }
    None
}

extern "C" {
    fn lityx_rt_ai_runai_repl(lai_ptr: *const u8, lai_len: usize) -> i32;
}

fn cmd_runai(model_path: &Path) {
    if model_path.extension().and_then(|e| e.to_str()) != Some("lai") {
        eprintln!("error: AI model files must use the '.lai' extension: {}", model_path.display());
        process::exit(1);
    }
    let s = model_path.to_string_lossy();
    let code = unsafe { lityx_rt_ai_runai_repl(s.as_ptr(), s.len()) };
    if code != 0 {
        process::exit(code);
    }
}

fn cmd_run(path: &Path) {
    let module = compile_frontend(path);
    let cg = LlvmCodegen::compile_module(&module).unwrap_or_else(|e| fatal(&e));
    let exit_code = cg.jit_run(OptLevel::O1).unwrap_or_else(|e| fatal(&e));
    if exit_code != 0 {
        process::exit(exit_code);
    }
}

fn cmd_build(path: &Path, out_override: Option<&str>, opt: OptLevel) {
    let module = compile_frontend(path);
    let cg = LlvmCodegen::compile_module(&module).unwrap_or_else(|e| fatal(&e));
    let obj_path = path.with_extension("o");
    cg.emit_object(&obj_path, opt).unwrap_or_else(|e| fatal(&e));

    let out_bin = out_override
        .map(PathBuf::from)
        .unwrap_or_else(|| path.with_extension(""));

    let rt_path = detect_project_root(path)
        .map(|r| r.join("runtime/lityx_rt.cpp"))
        .filter(|p| p.exists())
        .or_else(|| {
            let p = PathBuf::from("runtime/lityx_rt.cpp");
            if p.exists() { Some(p) } else { None }
        })
        .unwrap_or_else(|| PathBuf::from("runtime/lityx_rt.cpp"));

    let ai_rt_path = detect_project_root(path)
        .map(|r| r.join("runtime/lityx_ai.cpp"))
        .filter(|p| p.exists())
        .or_else(|| {
            let p = PathBuf::from("runtime/lityx_ai.cpp");
            if p.exists() { Some(p) } else { None }
        })
        .unwrap_or_else(|| PathBuf::from("runtime/lityx_ai.cpp"));

    let mut cmd = Command::new("c++");
    cmd.arg(&obj_path)
        .arg(&rt_path)
        .arg(&ai_rt_path)
        .arg("-std=c++17")
        .arg("-O2")
        .arg("-o")
        .arg(&out_bin);

    #[cfg(unix)]
    cmd.args(["-lm", "-pthread", "-ldl"]);

    let status = cmd
        .status()
        .unwrap_or_else(|e| fatal(&format!("linker invocation failed: {}", e)));

    let _ = fs::remove_file(&obj_path);
    if !status.success() {
        fatal("native linking failed");
    }
    println!("compiled {} -> {}", path.display(), out_bin.display());
}

fn fatal(msg: &str) -> ! {
    eprintln!("error: {}", msg);
    process::exit(1);
}
