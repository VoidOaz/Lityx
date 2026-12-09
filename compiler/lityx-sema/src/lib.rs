use std::collections::{HashMap, HashSet};
use std::path::Path;
use lityx_ast::*;
use lityx_span::{Diagnostic, Span};

const KNOWLEDGE_PACK_NAMES: &[&str] = &[
    "aimath",
    "ailang",
    "aiscience",
    "aicode",
    "ailogic",
    "aiturkce",
    "aihistory",
    "aigeo",
    "aicompute",
    "aihealth",
    "aiecon",
    "aichat",
];

fn normalize_knowledge_pack(raw: &str) -> Option<&'static str> {
    let trimmed = raw.trim().to_ascii_lowercase();
    let stripped = trimmed
        .strip_prefix("std.")
        .or_else(|| trimmed.strip_prefix("std:"))
        .unwrap_or(&trimmed);
    if stripped == "aiall" {
        return Some("aiall");
    }
    KNOWLEDGE_PACK_NAMES
        .iter()
        .copied()
        .find(|&p| p == stripped)
}

fn std_leaf_to_module(name: &str) -> Option<&'static str> {
    match name {
        "io" => Some("std.io"),
        "math" => Some("std.math"),
        "mem" => Some("std.mem"),
        "time" => Some("std.time"),
        "hw" => Some("std.hw"),
        "sys" => Some("std.sys"),
        "os" => Some("std.os"),
        "fs" => Some("std.fs"),
        "gfx" => Some("std.gfx"),
        "game" => Some("std.game"),
        "net" => Some("std.net"),
        "remote" => Some("std.remote"),
        "json" => Some("std.json"),
        "map" => Some("std.map"),
        "str" => Some("std.str"),
        "rand" => Some("std.rand"),
        "ai" => Some("std.ai"),
        _ => None,
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Type {
    I8,
    I16,
    I32,
    I64,
    Isize,
    U8,
    U16,
    U32,
    U64,
    Usize,
    F32,
    F64,
    Bool,
    Char,
    Str,
    Void,
    NullPtr,
    Pointer { mutable: bool, inner: Box<Type> },
    Array { size: usize, inner: Box<Type> },
    Slice { inner: Box<Type> },
    Tuple(Vec<Type>),
    Struct(String),
    Enum(String),
    Func { params: Vec<Type>, ret: Box<Type> },
    Unknown,
}

impl Type {
    pub fn is_integer(&self) -> bool {
        matches!(
            self,
            Type::I8
                | Type::I16
                | Type::I32
                | Type::I64
                | Type::Isize
                | Type::U8
                | Type::U16
                | Type::U32
                | Type::U64
                | Type::Usize
        )
    }

    pub fn is_float(&self) -> bool {
        matches!(self, Type::F32 | Type::F64)
    }

    pub fn is_numeric(&self) -> bool {
        self.is_integer() || self.is_float()
    }

    pub fn compatible_with(&self, other: &Type) -> bool {
        if self == other || matches!(self, Type::Unknown) || matches!(other, Type::Unknown) {
            return true;
        }
        if matches!(self, Type::Pointer { .. }) && matches!(other, Type::NullPtr) {
            return true;
        }
        if matches!(other, Type::Pointer { .. }) && matches!(self, Type::NullPtr) {
            return true;
        }
        // Allow compatible pointer mutability decay (*mut T -> *T)
        if let (
            Type::Pointer { mutable: m1, inner: i1 },
            Type::Pointer { mutable: m2, inner: i2 },
        ) = (self, other)
        {
            return (*m1 <= *m2) && i1.compatible_with(i2);
        }
        if let (Type::Tuple(a), Type::Tuple(b)) = (self, other) {
            return a.len() == b.len() && a.iter().zip(b.iter()).all(|(x, y)| x.compatible_with(y));
        }
        false
    }
}

#[derive(Debug, Clone)]
struct VarSymbol {
    ty: Type,
    mutable: bool,
}

#[derive(Debug, Clone)]
pub struct FuncSig {
    pub params: Vec<Type>,
    pub ret: Type,
}

#[derive(Debug, Clone)]
pub struct StructInfo {
    pub fields: Vec<(String, Type)>,
    pub methods: HashMap<String, FuncSig>,
}

pub struct SemanticAnalyzer {
    diagnostics: Vec<Diagnostic>,
    scopes: Vec<HashMap<String, VarSymbol>>,
    functions: HashMap<String, FuncSig>,
    min_args: HashMap<String, usize>,
    structs: HashMap<String, StructInfo>,
    enums: HashMap<String, Vec<String>>,
    type_aliases: HashMap<String, Type>,
    namespaces: HashMap<String, String>,
    imported_packs: HashSet<String>,
    current_return: Option<Type>,
    in_unsafe: bool,
    in_loop: bool,
}

impl SemanticAnalyzer {
    pub fn new() -> Self {
        let mut analyzer = Self {
            diagnostics: Vec::new(),
            scopes: vec![HashMap::new()],
            functions: HashMap::new(),
            min_args: HashMap::new(),
            structs: HashMap::new(),
            enums: HashMap::new(),
            type_aliases: HashMap::new(),
            namespaces: HashMap::new(),
            imported_packs: HashSet::new(),
            current_return: None,
            in_unsafe: false,
            in_loop: false,
        };
        analyzer.register_builtins();
        analyzer
    }

    fn register_builtins(&mut self) {
        self.type_aliases.insert("byte".to_string(), Type::U8);
    }

    pub fn analyze(
        mut self,
        module: &Module,
        file_path: Option<&Path>,
        project_root: Option<&Path>,
    ) -> Result<(), Vec<Diagnostic>> {
        // 1. Validate package declaration against file location:
        //    - With `lityx.toml` root: exact relative path from `lityx.toml` dir
        //    - Standalone (no `lityx.toml`): trailing segments must match filename + parent subdirs
        //      so `C:\Users\Admin\Downloads\testler\hardware_monitor.lx` accepts `package hardware_monitor`
        //      and `.../core/modules/maintest.lx` accepts `package core.modules.maintest`.
        if let Some(path) = file_path {
            if let Some(root) = project_root {
                let expected_parts = compute_expected_package_parts(path, Some(root));
                if !expected_parts.is_empty() && module.package.path != expected_parts {
                    let expected = expected_parts.join(".");
                    let actual = module.package.path.join(".");
                    self.diagnostics.push(
                        Diagnostic::error(
                            "E0212",
                            format!(
                                "Package declaration '{}' does not match file path; expected 'package {}'",
                                actual, expected
                            ),
                            module.package.span,
                        )
                        .with_hint(format!("Change the first line to `package {}`", expected)),
                    );
                }
            } else {
                let chain = compute_expected_package_parts(path, None);
                let actual = &module.package.path;
                let stem = chain.last().cloned().unwrap_or_default();
                let valid = !actual.is_empty()
                    && actual.len() <= chain.len()
                    && chain[chain.len() - actual.len()..] == actual[..];
                if !valid {
                    self.diagnostics.push(
                        Diagnostic::error(
                            "E0212",
                            format!(
                                "Package declaration '{}' does not match file name/folder; expected 'package {}'",
                                actual.join("."),
                                stem
                            ),
                            module.package.span,
                        )
                        .with_hint(format!("Change the first line to `package {}`", stem)),
                    );
                }
            }
        }

        // 2. Register imported stdlib signatures
        for imp in &module.imports {
            self.register_import(imp);
        }

        // 3. First pass: collect type declarations & function signatures
        for item in &module.items {
            match item {
                TopLevelItem::TypeAlias(ta) => {
                    let t = self.resolve_type(&ta.target);
                    self.type_aliases.insert(ta.name.clone(), t);
                }
                TopLevelItem::Struct(s) => {
                    let mut fields = Vec::new();
                    for f in &s.fields {
                        fields.push((f.name.clone(), self.resolve_type(&f.ty)));
                    }
                    self.structs.insert(
                        s.name.clone(),
                        StructInfo {
                            fields,
                            methods: HashMap::new(),
                        },
                    );
                }
                TopLevelItem::Union(u) => {
                    let mut fields = Vec::new();
                    for f in &u.fields {
                        fields.push((f.name.clone(), self.resolve_type(&f.ty)));
                    }
                    self.structs.insert(
                        u.name.clone(),
                        StructInfo {
                            fields,
                            methods: HashMap::new(),
                        },
                    );
                }
                TopLevelItem::Enum(e) => {
                    let variants = e.variants.iter().map(|v| v.name.clone()).collect();
                    self.enums.insert(e.name.clone(), variants);
                }
                TopLevelItem::Function(f) => {
                    let min_p = f.params.iter().filter(|p| p.default_expr.is_none()).count();
                    let params: Vec<Type> = f.params.iter().map(|p| self.resolve_type(&p.ty)).collect();
                    let ret = f
                        .return_type
                        .as_ref()
                        .map(|t| self.resolve_type(t))
                        .unwrap_or(Type::Void);
                    if min_p < params.len() {
                        self.min_args.insert(f.name.clone(), min_p);
                    }
                    self.functions.insert(f.name.clone(), FuncSig { params, ret });
                }
                TopLevelItem::ExternFunc(ef) => {
                    let params = ef.params.iter().map(|p| self.resolve_type(&p.ty)).collect();
                    let ret = ef
                        .return_type
                        .as_ref()
                        .map(|t| self.resolve_type(t))
                        .unwrap_or(Type::Void);
                    self.functions.insert(ef.name.clone(), FuncSig { params, ret });
                }
                TopLevelItem::Const(c) => {
                    let ty = self.resolve_type(&c.ty);
                    self.define_var(c.name.clone(), ty, false, c.span);
                }
                _ => {}
            }
        }

        // Register impl methods
        for item in &module.items {
            if let TopLevelItem::Impl(imp) = item {
                if !self.structs.contains_key(&imp.target_name) {
                    self.diagnostics.push(Diagnostic::error(
                        "E0214",
                        format!("Cannot implement methods for unknown type '{}'", imp.target_name),
                        imp.span,
                    ));
                    continue;
                }
                for m in &imp.methods {
                    let min_p = m.params.iter().filter(|p| p.default_expr.is_none()).count();
                    let params: Vec<Type> = m.params.iter().map(|p| self.resolve_type(&p.ty)).collect();
                    let ret = m
                        .return_type
                        .as_ref()
                        .map(|t| self.resolve_type(t))
                        .unwrap_or(Type::Void);
                    let sig = FuncSig { params, ret };
                    let qual = format!("{}::{}", imp.target_name, m.name);
                    if min_p < sig.params.len() {
                        self.min_args.insert(qual.clone(), min_p);
                    }
                    if let Some(info) = self.structs.get_mut(&imp.target_name) {
                        info.methods.insert(m.name.clone(), sig.clone());
                    }
                    self.functions.insert(qual, sig);
                }
            }
        }

        // 4. Second pass: check const initializers, function bodies, & top-level statements
        for item in &module.items {
            match item {
                TopLevelItem::Const(c) => {
                    let expected = self.resolve_type(&c.ty);
                    let actual = self.check_expr(&c.value);
                    if !self.assign_compatible(&expected, &actual) {
                        self.diagnostics.push(Diagnostic::error(
                            "E0202",
                            format!(
                                "Type mismatch in const '{}': expected {:?}, found {:?}",
                                c.name, expected, actual
                            ),
                            c.span,
                        ));
                    }
                }
                TopLevelItem::Function(f) => self.check_function(f),
                TopLevelItem::Impl(imp) => {
                    for m in &imp.methods {
                        self.check_function(m);
                    }
                }
                TopLevelItem::Stmt(s) => self.check_stmt(s),
                _ => {}
            }
        }

        let errors: Vec<_> = self
            .diagnostics
            .iter()
            .filter(|d| matches!(d.severity, lityx_span::Severity::Error))
            .cloned()
            .collect();

        if errors.is_empty() {
            Ok(())
        } else {
            Err(errors)
        }
    }

    fn assign_compatible(&self, expected: &Type, actual: &Type) -> bool {
        if expected.compatible_with(actual) {
            return true;
        }
        if expected.is_integer() && actual.is_integer() {
            return true;
        }
        if expected.is_float() && actual.is_float() {
            return true;
        }
        false
    }

    fn register_trainer_namespace(&mut self, ns: &str) {
        self.namespaces.insert(ns.to_string(), "std.trainer".to_string());
        for (name, params, ret) in [
            ("enable", vec![Type::Str], Type::Bool),
            ("deep", vec![Type::Str], Type::Bool),
            ("train", vec![Type::Str, Type::Str], Type::Bool),
            ("set_name", vec![Type::Str], Type::Void),
            ("set_preset", vec![Type::Str], Type::Void),
            ("set_epochs", vec![Type::I64], Type::Void),
            ("set_precision", vec![Type::Str], Type::Void),
            ("set_system", vec![Type::Str], Type::Void),
            ("ask", vec![Type::Str], Type::Str),
            ("ask_opts", vec![Type::Str, Type::I64, Type::F64], Type::Str),
            ("load", vec![Type::Str], Type::Bool),
            ("info", vec![], Type::Str),
            ("reset", vec![], Type::Void),
        ] {
            self.functions
                .insert(format!("{}.{}", ns, name), FuncSig { params, ret });
        }
    }

    fn register_std_fn(
        &mut self,
        imp: &ImportDecl,
        ns: &str,
        name: &str,
        params: Vec<Type>,
        ret: Type,
    ) {
        let sig = FuncSig { params, ret };
        self.functions.insert(format!("{}.{}", ns, name), sig.clone());
        if imp
            .symbols
            .as_ref()
            .is_some_and(|syms| syms.contains(&name.to_string()))
        {
            self.functions.insert(name.to_string(), sig);
        }
    }

    fn register_std_fn_opt(
        &mut self,
        imp: &ImportDecl,
        ns: &str,
        name: &str,
        params: Vec<Type>,
        min_params: usize,
        ret: Type,
    ) {
        self.register_std_fn(imp, ns, name, params, ret);
        self.min_args.insert(format!("{}.{}", ns, name), min_params);
        if imp
            .symbols
            .as_ref()
            .is_some_and(|syms| syms.contains(&name.to_string()))
        {
            self.min_args.insert(name.to_string(), min_params);
        }
    }

    fn register_import(&mut self, imp: &ImportDecl) {
        let joined = imp.path.join(".");
        let ns = imp
            .alias
            .clone()
            .unwrap_or_else(|| imp.path.last().cloned().unwrap_or_default());

        if imp.symbols.is_none() {
            if joined.starts_with("std.") {
                self.namespaces.insert(ns.clone(), joined.clone());
            } else if joined == "trainer" {
                self.namespaces.insert(ns.clone(), "std.trainer".to_string());
            }
        }

        match joined.as_str() {
            "std.io" => {
                self.register_std_fn(imp, &ns, "print", vec![Type::Unknown], Type::Void);
                self.register_std_fn(imp, &ns, "println", vec![Type::Unknown], Type::Void);
                self.register_std_fn(imp, &ns, "eprint", vec![Type::Unknown], Type::Void);
                if imp.symbols.is_none() {
                    self.functions.insert(
                        "print".to_string(),
                        FuncSig {
                            params: vec![Type::Unknown],
                            ret: Type::Void,
                        },
                    );
                    self.functions.insert(
                        "println".to_string(),
                        FuncSig {
                            params: vec![Type::Unknown],
                            ret: Type::Void,
                        },
                    );
                    self.functions.insert(
                        "eprint".to_string(),
                        FuncSig {
                            params: vec![Type::Unknown],
                            ret: Type::Void,
                        },
                    );
                }
                self.register_std_fn(imp, &ns, "print_int", vec![Type::I64], Type::Void);
                self.register_std_fn(imp, &ns, "print_float", vec![Type::F64], Type::Void);
                self.register_std_fn(imp, &ns, "read_line", vec![], Type::Str);
                self.register_std_fn(imp, &ns, "flush", vec![], Type::Void);
            }
            "std.math" => {
                for c in ["PI", "E", "TAU"] {
                    self.define_var(format!("{}.{}", ns, c), Type::F64, false, imp.span);
                }
                self.register_std_fn(imp, &ns, "abs", vec![Type::I64], Type::I64);
                self.register_std_fn(imp, &ns, "fabs", vec![Type::F64], Type::F64);
                self.register_std_fn(imp, &ns, "min", vec![Type::I64, Type::I64], Type::I64);
                self.register_std_fn(imp, &ns, "max", vec![Type::I64, Type::I64], Type::I64);
                self.register_std_fn(imp, &ns, "clamp", vec![Type::I64, Type::I64, Type::I64], Type::I64);
                self.register_std_fn(imp, &ns, "fmin", vec![Type::F64, Type::F64], Type::F64);
                self.register_std_fn(imp, &ns, "fmax", vec![Type::F64, Type::F64], Type::F64);
                self.register_std_fn(imp, &ns, "fclamp", vec![Type::F64, Type::F64, Type::F64], Type::F64);
                for name in [
                    "sqrt", "sin", "cos", "tan", "asin", "acos", "floor", "ceil", "round", "log",
                    "log2", "log10", "exp",
                ] {
                    self.register_std_fn(imp, &ns, name, vec![Type::F64], Type::F64);
                }
                self.register_std_fn(imp, &ns, "pow", vec![Type::F64, Type::F64], Type::F64);
                self.register_std_fn(imp, &ns, "atan2", vec![Type::F64, Type::F64], Type::F64);
            }
            "std.mem" => {
                let mut_u8_ptr = Type::Pointer {
                    mutable: true,
                    inner: Box::new(Type::U8),
                };
                let const_u8_ptr = Type::Pointer {
                    mutable: false,
                    inner: Box::new(Type::U8),
                };
                self.register_std_fn(imp, &ns, "alloc", vec![Type::Usize], mut_u8_ptr.clone());
                self.register_std_fn(
                    imp,
                    &ns,
                    "alloc_aligned",
                    vec![Type::Usize, Type::Usize],
                    mut_u8_ptr.clone(),
                );
                self.register_std_fn(
                    imp,
                    &ns,
                    "realloc",
                    vec![mut_u8_ptr.clone(), Type::Usize],
                    mut_u8_ptr.clone(),
                );
                self.register_std_fn(imp, &ns, "free", vec![mut_u8_ptr.clone()], Type::Void);
                self.register_std_fn(
                    imp,
                    &ns,
                    "copy",
                    vec![mut_u8_ptr.clone(), const_u8_ptr, Type::Usize],
                    Type::Void,
                );
                self.register_std_fn(imp, &ns, "zero", vec![mut_u8_ptr, Type::Usize], Type::Void);
            }
            "std.time" => {
                let mut instant_methods = HashMap::new();
                instant_methods.insert(
                    "now".to_string(),
                    FuncSig {
                        params: vec![],
                        ret: Type::Struct("Instant".to_string()),
                    },
                );
                instant_methods.insert(
                    "elapsed_ns".to_string(),
                    FuncSig {
                        params: vec![Type::Pointer {
                            mutable: false,
                            inner: Box::new(Type::Struct("Instant".to_string())),
                        }],
                        ret: Type::U64,
                    },
                );
                instant_methods.insert(
                    "elapsed_ms".to_string(),
                    FuncSig {
                        params: vec![Type::Pointer {
                            mutable: false,
                            inner: Box::new(Type::Struct("Instant".to_string())),
                        }],
                        ret: Type::F64,
                    },
                );
                self.structs.insert(
                    "Instant".to_string(),
                    StructInfo {
                        fields: vec![("nanos".to_string(), Type::U64)],
                        methods: instant_methods,
                    },
                );
                self.functions.insert(
                    "Instant::now".to_string(),
                    FuncSig {
                        params: vec![],
                        ret: Type::Struct("Instant".to_string()),
                    },
                );
                self.register_std_fn(imp, &ns, "now_ms", vec![], Type::U64);
                self.register_std_fn(imp, &ns, "now_ns", vec![], Type::U64);
                self.register_std_fn(imp, &ns, "sleep_ms", vec![Type::U64], Type::Void);
                self.register_std_fn(imp, &ns, "unix_ms", vec![], Type::I64);
                self.register_std_fn(imp, &ns, "unix_sec", vec![], Type::I64);
                self.register_std_fn_opt(imp, &ns, "format_iso", vec![Type::I64], 0, Type::Str);
            }
            "std.hw" => {
                for (name, ret) in [
                    ("cpu_name", Type::Str),
                    ("cpu_cores", Type::U32),
                    ("cpu_threads", Type::U32),
                    ("cpu_arch", Type::Str),
                    ("cpu_freq_mhz", Type::U64),
                    ("cpu_temp_c", Type::F64),
                    ("ram_total_mb", Type::U64),
                    ("ram_free_mb", Type::U64),
                    ("ram_used_mb", Type::U64),
                    ("ssd_model", Type::Str),
                    ("ssd_total_gb", Type::F64),
                    ("ssd_free_gb", Type::F64),
                    ("gpu_name", Type::Str),
                    ("gpu_vram_mb", Type::U64),
                    ("gpu_temp_c", Type::F64),
                    ("cooler_fan_rpm", Type::U32),
                ] {
                    self.register_std_fn(imp, &ns, name, vec![], ret);
                }
            }
            "std.os" => {
                self.register_std_fn(imp, &ns, "name", vec![], Type::Str);
                self.register_std_fn(imp, &ns, "arch", vec![], Type::Str);
                self.register_std_fn(imp, &ns, "hostname", vec![], Type::Str);
                self.register_std_fn(imp, &ns, "arg_count", vec![], Type::I32);
                self.register_std_fn(imp, &ns, "arg", vec![Type::I32], Type::Str);
                self.register_std_fn(imp, &ns, "exec", vec![Type::Str], Type::I32);
                self.register_std_fn(imp, &ns, "exec_output", vec![Type::Str], Type::Str);
                self.register_std_fn(imp, &ns, "env_get", vec![Type::Str], Type::Str);
                self.register_std_fn(imp, &ns, "exit", vec![Type::I32], Type::Void);
            }
            "std.fs" => {
                self.register_std_fn(imp, &ns, "exists", vec![Type::Str], Type::Bool);
                self.register_std_fn(imp, &ns, "write_text", vec![Type::Str, Type::Str], Type::Bool);
                self.register_std_fn(imp, &ns, "append_text", vec![Type::Str, Type::Str], Type::Bool);
                self.register_std_fn(imp, &ns, "read_text", vec![Type::Str], Type::Str);
                self.register_std_fn(imp, &ns, "read_lines", vec![Type::Str], Type::Slice { inner: Box::new(Type::Str) });
                self.register_std_fn(
                    imp,
                    &ns,
                    "write_bytes",
                    vec![
                        Type::Str,
                        Type::Pointer {
                            mutable: false,
                            inner: Box::new(Type::U8),
                        },
                        Type::Usize,
                    ],
                    Type::Bool,
                );
                self.register_std_fn(imp, &ns, "mkdir", vec![Type::Str], Type::Bool);
                self.register_std_fn(imp, &ns, "remove", vec![Type::Str], Type::Bool);
                self.register_std_fn(imp, &ns, "file_size", vec![Type::Str], Type::U64);
                self.register_std_fn(imp, &ns, "list_dir", vec![Type::Str], Type::Slice { inner: Box::new(Type::Str) });
                self.register_std_fn(imp, &ns, "is_dir", vec![Type::Str], Type::Bool);
                self.register_std_fn(imp, &ns, "copy_file", vec![Type::Str, Type::Str], Type::Bool);
            }
            "std.gfx" => {
                let canvas_ty = Type::Struct("Canvas".to_string());
                self.structs.insert(
                    "Canvas".to_string(),
                    StructInfo {
                        fields: vec![
                            ("id".to_string(), Type::U64),
                            ("width".to_string(), Type::U32),
                            ("height".to_string(), Type::U32),
                        ],
                        methods: HashMap::new(),
                    },
                );
                self.register_std_fn(imp, &ns, "create", vec![Type::U32, Type::U32], canvas_ty.clone());
                self.register_std_fn_opt(
                    imp,
                    &ns,
                    "clear",
                    vec![canvas_ty.clone(), Type::U8, Type::U8, Type::U8, Type::U8],
                    4,
                    Type::Void,
                );
                self.register_std_fn_opt(
                    imp,
                    &ns,
                    "set_pixel",
                    vec![
                        canvas_ty.clone(),
                        Type::I32,
                        Type::I32,
                        Type::U8,
                        Type::U8,
                        Type::U8,
                        Type::U8,
                    ],
                    6,
                    Type::Void,
                );
                self.register_std_fn(
                    imp,
                    &ns,
                    "get_pixel",
                    vec![canvas_ty.clone(), Type::I32, Type::I32],
                    Type::U32,
                );
                self.register_std_fn_opt(
                    imp,
                    &ns,
                    "fill_rect",
                    vec![
                        canvas_ty.clone(),
                        Type::I32,
                        Type::I32,
                        Type::I32,
                        Type::I32,
                        Type::U8,
                        Type::U8,
                        Type::U8,
                        Type::U8,
                    ],
                    8,
                    Type::Void,
                );
                self.register_std_fn_opt(
                    imp,
                    &ns,
                    "draw_rect",
                    vec![
                        canvas_ty.clone(),
                        Type::I32,
                        Type::I32,
                        Type::I32,
                        Type::I32,
                        Type::U8,
                        Type::U8,
                        Type::U8,
                        Type::U8,
                    ],
                    8,
                    Type::Void,
                );
                self.register_std_fn_opt(
                    imp,
                    &ns,
                    "draw_line",
                    vec![
                        canvas_ty.clone(),
                        Type::I32,
                        Type::I32,
                        Type::I32,
                        Type::I32,
                        Type::U8,
                        Type::U8,
                        Type::U8,
                        Type::U8,
                    ],
                    8,
                    Type::Void,
                );
                self.register_std_fn_opt(
                    imp,
                    &ns,
                    "draw_circle",
                    vec![
                        canvas_ty.clone(),
                        Type::I32,
                        Type::I32,
                        Type::I32,
                        Type::U8,
                        Type::U8,
                        Type::U8,
                        Type::U8,
                    ],
                    7,
                    Type::Void,
                );
                self.register_std_fn_opt(
                    imp,
                    &ns,
                    "draw_circle_outline",
                    vec![
                        canvas_ty.clone(),
                        Type::I32,
                        Type::I32,
                        Type::I32,
                        Type::U8,
                        Type::U8,
                        Type::U8,
                        Type::U8,
                    ],
                    7,
                    Type::Void,
                );
                self.register_std_fn_opt(
                    imp,
                    &ns,
                    "fill_triangle",
                    vec![
                        canvas_ty.clone(),
                        Type::I32,
                        Type::I32,
                        Type::I32,
                        Type::I32,
                        Type::I32,
                        Type::I32,
                        Type::U8,
                        Type::U8,
                        Type::U8,
                        Type::U8,
                    ],
                    10,
                    Type::Void,
                );
                self.register_std_fn(
                    imp,
                    &ns,
                    "blit",
                    vec![canvas_ty.clone(), canvas_ty.clone(), Type::I32, Type::I32],
                    Type::Void,
                );
                self.register_std_fn(
                    imp,
                    &ns,
                    "blit_region",
                    vec![
                        canvas_ty.clone(),
                        canvas_ty.clone(),
                        Type::I32,
                        Type::I32,
                        Type::I32,
                        Type::I32,
                        Type::I32,
                        Type::I32,
                    ],
                    Type::Void,
                );
                self.register_std_fn_opt(
                    imp,
                    &ns,
                    "draw_text",
                    vec![
                        canvas_ty.clone(),
                        Type::I32,
                        Type::I32,
                        Type::Str,
                        Type::U8,
                        Type::U8,
                        Type::U8,
                        Type::U8,
                        Type::I32,
                    ],
                    7,
                    Type::Void,
                );
                self.register_std_fn(imp, &ns, "to_ansi", vec![canvas_ty.clone()], Type::Str);
                self.register_std_fn(
                    imp,
                    &ns,
                    "save_png",
                    vec![canvas_ty.clone(), Type::Str],
                    Type::Bool,
                );
                self.register_std_fn(imp, &ns, "destroy", vec![canvas_ty], Type::Void);
            }
            "std.game" => {
                let win_ty = Type::Struct("Window".to_string());
                let vec2_ty = Type::Struct("Vec2".to_string());
                let rect_ty = Type::Struct("Rect".to_string());
                let canvas_ty = Type::Struct("Canvas".to_string());
                self.structs.insert(
                    "Window".to_string(),
                    StructInfo {
                        fields: vec![
                            ("id".to_string(), Type::U64),
                            ("width".to_string(), Type::U32),
                            ("height".to_string(), Type::U32),
                        ],
                        methods: HashMap::new(),
                    },
                );
                let mut vec2_methods = HashMap::new();
                vec2_methods.insert("new".to_string(), FuncSig { params: vec![Type::F64, Type::F64], ret: vec2_ty.clone() });
                vec2_methods.insert("add".to_string(), FuncSig { params: vec![vec2_ty.clone(), vec2_ty.clone()], ret: vec2_ty.clone() });
                vec2_methods.insert("sub".to_string(), FuncSig { params: vec![vec2_ty.clone(), vec2_ty.clone()], ret: vec2_ty.clone() });
                vec2_methods.insert("scale".to_string(), FuncSig { params: vec![vec2_ty.clone(), Type::F64], ret: vec2_ty.clone() });
                vec2_methods.insert("len".to_string(), FuncSig { params: vec![vec2_ty.clone()], ret: Type::F64 });
                self.structs.insert(
                    "Vec2".to_string(),
                    StructInfo {
                        fields: vec![("x".to_string(), Type::F64), ("y".to_string(), Type::F64)],
                        methods: vec2_methods,
                    },
                );
                self.functions.insert("Vec2::new".to_string(), FuncSig { params: vec![Type::F64, Type::F64], ret: vec2_ty.clone() });

                let mut rect_methods = HashMap::new();
                rect_methods.insert("new".to_string(), FuncSig { params: vec![Type::F64, Type::F64, Type::F64, Type::F64], ret: rect_ty.clone() });
                rect_methods.insert("overlaps".to_string(), FuncSig { params: vec![rect_ty.clone(), rect_ty.clone()], ret: Type::Bool });
                rect_methods.insert("contains".to_string(), FuncSig { params: vec![rect_ty.clone(), Type::F64, Type::F64], ret: Type::Bool });
                self.structs.insert(
                    "Rect".to_string(),
                    StructInfo {
                        fields: vec![
                            ("x".to_string(), Type::F64),
                            ("y".to_string(), Type::F64),
                            ("w".to_string(), Type::F64),
                            ("h".to_string(), Type::F64),
                        ],
                        methods: rect_methods,
                    },
                );
                self.functions.insert("Rect::new".to_string(), FuncSig { params: vec![Type::F64, Type::F64, Type::F64, Type::F64], ret: rect_ty });

                self.register_std_fn_opt(imp, &ns, "create_window", vec![Type::Str, Type::I32, Type::I32, Type::I32], 3, win_ty.clone());
                self.register_std_fn_opt(imp, &ns, "open_live", vec![win_ty.clone(), Type::I32], 1, Type::Str);
                self.register_std_fn(imp, &ns, "is_open", vec![win_ty.clone()], Type::Bool);
                self.register_std_fn(imp, &ns, "close", vec![win_ty.clone()], Type::Void);
                self.register_std_fn_opt(imp, &ns, "clear", vec![win_ty.clone(), Type::U8, Type::U8, Type::U8, Type::U8], 4, Type::Void);
                self.register_std_fn_opt(imp, &ns, "fill_rect", vec![win_ty.clone(), Type::I32, Type::I32, Type::I32, Type::I32, Type::U8, Type::U8, Type::U8, Type::U8], 8, Type::Void);
                self.register_std_fn_opt(imp, &ns, "draw_rect", vec![win_ty.clone(), Type::I32, Type::I32, Type::I32, Type::I32, Type::U8, Type::U8, Type::U8, Type::U8], 8, Type::Void);
                self.register_std_fn_opt(imp, &ns, "draw_circle", vec![win_ty.clone(), Type::I32, Type::I32, Type::I32, Type::U8, Type::U8, Type::U8, Type::U8], 7, Type::Void);
                self.register_std_fn_opt(imp, &ns, "draw_circle_outline", vec![win_ty.clone(), Type::I32, Type::I32, Type::I32, Type::U8, Type::U8, Type::U8, Type::U8], 7, Type::Void);
                self.register_std_fn_opt(imp, &ns, "draw_line", vec![win_ty.clone(), Type::I32, Type::I32, Type::I32, Type::I32, Type::U8, Type::U8, Type::U8, Type::U8], 8, Type::Void);
                self.register_std_fn_opt(imp, &ns, "fill_triangle", vec![win_ty.clone(), Type::I32, Type::I32, Type::I32, Type::I32, Type::I32, Type::I32, Type::U8, Type::U8, Type::U8, Type::U8], 10, Type::Void);
                self.register_std_fn_opt(imp, &ns, "draw_text", vec![win_ty.clone(), Type::I32, Type::I32, Type::Str, Type::U8, Type::U8, Type::U8, Type::U8, Type::I32], 7, Type::Void);
                self.register_std_fn(imp, &ns, "blit", vec![win_ty.clone(), canvas_ty.clone(), Type::I32, Type::I32], Type::Void);
                self.register_std_fn(imp, &ns, "blit_region", vec![win_ty.clone(), canvas_ty, Type::I32, Type::I32, Type::I32, Type::I32, Type::I32, Type::I32], Type::Void);
                self.register_std_fn(imp, &ns, "present", vec![win_ty.clone()], Type::Void);
                self.register_std_fn(imp, &ns, "fps", vec![win_ty.clone()], Type::F64);
                self.register_std_fn(imp, &ns, "dt", vec![win_ty.clone()], Type::F64);
                self.register_std_fn(imp, &ns, "key_down", vec![win_ty.clone(), Type::Str], Type::Bool);
                self.register_std_fn(imp, &ns, "inject_key", vec![win_ty.clone(), Type::Str, Type::Bool], Type::Void);
                self.register_std_fn(imp, &ns, "mouse_x", vec![win_ty.clone()], Type::I64);
                self.register_std_fn(imp, &ns, "mouse_y", vec![win_ty.clone()], Type::I64);
                self.register_std_fn(imp, &ns, "mouse_down", vec![win_ty.clone()], Type::Bool);
                self.register_std_fn(imp, &ns, "save_frame", vec![win_ty.clone(), Type::Str], Type::Bool);
                self.register_std_fn(imp, &ns, "render_ansi", vec![win_ty], Type::Str);
                self.register_std_fn(imp, &ns, "aabb_overlap", vec![Type::F64; 8], Type::Bool);
                self.register_std_fn(imp, &ns, "circle_overlap", vec![Type::F64; 6], Type::Bool);
                self.register_std_fn(imp, &ns, "point_in_rect", vec![Type::F64; 6], Type::Bool);
                self.register_std_fn(imp, &ns, "lerp", vec![Type::F64, Type::F64, Type::F64], Type::F64);
                self.register_std_fn(imp, &ns, "clamp_f", vec![Type::F64, Type::F64, Type::F64], Type::F64);
                self.register_std_fn(imp, &ns, "dist", vec![Type::F64, Type::F64, Type::F64, Type::F64], Type::F64);
            }
            "std.net" => {
                self.register_std_fn(imp, &ns, "tcp_listen", vec![Type::Str, Type::I32], Type::I64);
                self.register_std_fn_opt(imp, &ns, "tcp_accept", vec![Type::I64, Type::I32], 1, Type::I64);
                self.register_std_fn_opt(imp, &ns, "tcp_connect", vec![Type::Str, Type::I32, Type::I32], 2, Type::I64);
                self.register_std_fn(imp, &ns, "tcp_send", vec![Type::I64, Type::Str], Type::I64);
                self.register_std_fn_opt(imp, &ns, "tcp_recv", vec![Type::I64, Type::I32, Type::I32], 1, Type::Str);
                self.register_std_fn(imp, &ns, "tcp_send_msg", vec![Type::I64, Type::Str], Type::Bool);
                self.register_std_fn_opt(imp, &ns, "tcp_recv_msg", vec![Type::I64, Type::I32], 1, Type::Str);
                self.register_std_fn(imp, &ns, "tcp_close", vec![Type::I64], Type::Bool);
                self.register_std_fn(imp, &ns, "port", vec![Type::I64], Type::I32);
                self.register_std_fn(imp, &ns, "udp_bind", vec![Type::Str, Type::I32], Type::I64);
                self.register_std_fn(imp, &ns, "udp_send", vec![Type::I64, Type::Str, Type::I32, Type::Str], Type::I64);
                self.register_std_fn_opt(imp, &ns, "udp_recv", vec![Type::I64, Type::I32], 1, Type::Str);
                self.register_std_fn(imp, &ns, "udp_last_peer", vec![], Type::Str);
                self.register_std_fn(imp, &ns, "udp_close", vec![Type::I64], Type::Bool);
                self.register_std_fn(imp, &ns, "http_get", vec![Type::Str], Type::Str);
                self.register_std_fn_opt(imp, &ns, "http_post", vec![Type::Str, Type::Str, Type::Str], 2, Type::Str);
                self.register_std_fn(imp, &ns, "http_status", vec![], Type::I32);
                self.register_std_fn(imp, &ns, "resolve", vec![Type::Str], Type::Str);
                self.register_std_fn(imp, &ns, "local_ip", vec![], Type::Str);
                self.register_std_fn_opt(imp, &ns, "ping_tcp", vec![Type::Str, Type::I32, Type::I32], 2, Type::F64);
            }
            "std.remote" => {
                self.register_std_fn(imp, &ns, "serve", vec![Type::Str, Type::I32, Type::Str], Type::I64);
                self.register_std_fn(imp, &ns, "port", vec![Type::I64], Type::I32);
                self.register_std_fn(imp, &ns, "allow_action", vec![Type::I64, Type::Str, Type::Unknown], Type::Bool);
                self.register_std_fn(imp, &ns, "allow_command", vec![Type::I64, Type::Str, Type::Str], Type::Bool);
                self.register_std_fn(imp, &ns, "set_file_root", vec![Type::I64, Type::Str], Type::Bool);
                self.register_std_fn_opt(imp, &ns, "poll", vec![Type::I64, Type::I32], 1, Type::I64);
                self.register_std_fn(imp, &ns, "stop", vec![Type::I64], Type::Bool);
                self.register_std_fn_opt(imp, &ns, "connect", vec![Type::Str, Type::I32, Type::Str, Type::I32], 3, Type::Unknown);
                self.register_std_fn(imp, &ns, "ping", vec![Type::Unknown], Type::Bool);
                self.register_std_fn(imp, &ns, "sys_info", vec![Type::Unknown], Type::Str);
                self.register_std_fn_opt(imp, &ns, "call", vec![Type::Unknown, Type::Str, Type::Str], 2, Type::Str);
                self.register_std_fn_opt(imp, &ns, "exec", vec![Type::Unknown, Type::Str, Type::Str], 2, Type::Str);
                self.register_std_fn(imp, &ns, "send_file", vec![Type::Unknown, Type::Str, Type::Str], Type::Bool);
                self.register_std_fn(imp, &ns, "recv_file", vec![Type::Unknown, Type::Str, Type::Str], Type::Bool);
                self.register_std_fn(imp, &ns, "last_ok", vec![], Type::Bool);
                self.register_std_fn(imp, &ns, "last_error", vec![], Type::Str);
                self.register_std_fn(imp, &ns, "close", vec![Type::Unknown], Type::Void);
            }
            "std.json" => {
                self.register_std_fn(imp, &ns, "parse", vec![Type::Str], Type::Unknown);
                self.register_std_fn(imp, &ns, "stringify", vec![Type::Unknown], Type::Str);
                self.register_std_fn(imp, &ns, "pretty", vec![Type::Unknown], Type::Str);
                self.register_std_fn(imp, &ns, "get", vec![Type::Unknown, Type::Str], Type::Unknown);
                self.register_std_fn(imp, &ns, "has", vec![Type::Unknown, Type::Str], Type::Bool);
                self.register_std_fn(imp, &ns, "set", vec![Type::Unknown, Type::Str, Type::Unknown], Type::Unknown);
                self.register_std_fn(imp, &ns, "keys", vec![Type::Unknown], Type::Slice { inner: Box::new(Type::Str) });
            }
            "std.map" => {
                self.register_std_fn(imp, &ns, "create", vec![], Type::Unknown);
                self.register_std_fn(imp, &ns, "set", vec![Type::Unknown, Type::Str, Type::Unknown], Type::Unknown);
                self.register_std_fn_opt(imp, &ns, "get", vec![Type::Unknown, Type::Str, Type::Unknown], 2, Type::Unknown);
                self.register_std_fn(imp, &ns, "has", vec![Type::Unknown, Type::Str], Type::Bool);
                self.register_std_fn(imp, &ns, "remove", vec![Type::Unknown, Type::Str], Type::Bool);
                self.register_std_fn(imp, &ns, "keys", vec![Type::Unknown], Type::Slice { inner: Box::new(Type::Str) });
                self.register_std_fn(imp, &ns, "values", vec![Type::Unknown], Type::Slice { inner: Box::new(Type::Unknown) });
                self.register_std_fn(imp, &ns, "len", vec![Type::Unknown], Type::I64);
                self.register_std_fn(imp, &ns, "clear", vec![Type::Unknown], Type::Void);
            }
            "std.sys" => {
                self.register_std_fn(imp, &ns, "rdtsc", vec![], Type::U64);
                self.register_std_fn(imp, &ns, "cpu_pause", vec![], Type::Void);
                self.register_std_fn(imp, &ns, "cpu_halt", vec![], Type::Void);
                self.register_std_fn(imp, &ns, "cli", vec![], Type::Void);
                self.register_std_fn(imp, &ns, "sti", vec![], Type::Void);
                self.register_std_fn(imp, &ns, "volatile_read_u8", vec![Type::Usize], Type::U8);
                self.register_std_fn(imp, &ns, "volatile_write_u8", vec![Type::Usize, Type::U8], Type::Void);
                self.register_std_fn(imp, &ns, "volatile_read_u32", vec![Type::Usize], Type::U32);
                self.register_std_fn(imp, &ns, "volatile_write_u32", vec![Type::Usize, Type::U32], Type::Void);
                self.register_std_fn(imp, &ns, "volatile_read_u64", vec![Type::Usize], Type::U64);
                self.register_std_fn(imp, &ns, "volatile_write_u64", vec![Type::Usize, Type::U64], Type::Void);
            }
            "std.str" => {
                self.register_std_fn(imp, &ns, "len", vec![Type::Str], Type::Usize);
                self.register_std_fn(imp, &ns, "is_empty", vec![Type::Str], Type::Bool);
                self.register_std_fn(imp, &ns, "eq", vec![Type::Str, Type::Str], Type::Bool);
                self.register_std_fn(imp, &ns, "concat", vec![Type::Str, Type::Str], Type::Str);
                self.register_std_fn(imp, &ns, "contains", vec![Type::Str, Type::Str], Type::Bool);
                self.register_std_fn(imp, &ns, "starts_with", vec![Type::Str, Type::Str], Type::Bool);
                self.register_std_fn(imp, &ns, "ends_with", vec![Type::Str, Type::Str], Type::Bool);
                self.register_std_fn(imp, &ns, "slice", vec![Type::Str, Type::Usize, Type::Usize], Type::Str);
                self.register_std_fn(imp, &ns, "index_of", vec![Type::Str, Type::Str], Type::I64);
                self.register_std_fn(imp, &ns, "to_upper", vec![Type::Str], Type::Str);
                self.register_std_fn(imp, &ns, "to_lower", vec![Type::Str], Type::Str);
                self.register_std_fn(imp, &ns, "trim", vec![Type::Str], Type::Str);
                self.register_std_fn(imp, &ns, "replace", vec![Type::Str, Type::Str, Type::Str], Type::Str);
                self.register_std_fn(imp, &ns, "split", vec![Type::Str, Type::Str], Type::Slice { inner: Box::new(Type::Str) });
                self.register_std_fn(imp, &ns, "join", vec![Type::Slice { inner: Box::new(Type::Str) }, Type::Str], Type::Str);
                self.register_std_fn(imp, &ns, "repeat", vec![Type::Str, Type::I64], Type::Str);
                self.register_std_fn_opt(imp, &ns, "pad_left", vec![Type::Str, Type::I64, Type::Str], 2, Type::Str);
                self.register_std_fn(imp, &ns, "char_at", vec![Type::Str, Type::I64], Type::Str);
                self.register_std_fn(imp, &ns, "from_int", vec![Type::I64], Type::Str);
                self.register_std_fn(imp, &ns, "from_float", vec![Type::F64], Type::Str);
                self.register_std_fn(imp, &ns, "to_int", vec![Type::Str], Type::I64);
                self.register_std_fn(imp, &ns, "to_float", vec![Type::Str], Type::F64);
            }
            "std.rand" => {
                self.register_std_fn(imp, &ns, "seed", vec![Type::U64], Type::Void);
                self.register_std_fn(imp, &ns, "next_u64", vec![], Type::U64);
                self.register_std_fn(imp, &ns, "range_i64", vec![Type::I64, Type::I64], Type::I64);
                self.register_std_fn(imp, &ns, "next_f64", vec![], Type::F64);
            }
            "std.ai" => {
                let model_ty = Type::Struct("AiModel".to_string());
                self.structs.insert(
                    "AiModel".to_string(),
                    StructInfo {
                        fields: vec![("id".to_string(), Type::U64)],
                        methods: HashMap::new(),
                    },
                );
                self.register_std_fn(imp, &ns, "create", vec![Type::Str], model_ty.clone());
                self.register_std_fn(imp, &ns, "create_sized", vec![Type::Str, Type::Str], model_ty.clone());
                self.register_std_fn(imp, &ns, "set_epochs", vec![model_ty.clone(), Type::I64], Type::Void);
                self.register_std_fn(imp, &ns, "set_precision", vec![model_ty.clone(), Type::Str], Type::Void);
                self.register_std_fn(imp, &ns, "set_system", vec![model_ty.clone(), Type::Str], Type::Void);
                self.register_std_fn(imp, &ns, "train", vec![model_ty.clone(), Type::Str, Type::Str], Type::Bool);
                self.register_std_fn(imp, &ns, "train_file", vec![Type::Str, Type::Str], Type::Bool);
                self.register_std_fn(imp, &ns, "load", vec![Type::Str], model_ty.clone());
                self.register_std_fn(imp, &ns, "ask", vec![model_ty.clone(), Type::Str], Type::Str);
                self.register_std_fn(imp, &ns, "ask_opts", vec![model_ty.clone(), Type::Str, Type::I64, Type::F64], Type::Str);
                self.register_std_fn(imp, &ns, "info", vec![model_ty.clone()], Type::Str);
                self.register_std_fn(imp, &ns, "enable", vec![model_ty.clone(), Type::Str], Type::Bool);
                self.register_std_fn(imp, &ns, "deep", vec![model_ty.clone(), Type::Str], Type::Bool);
                self.register_std_fn(imp, &ns, "free", vec![model_ty], Type::Void);
                self.register_trainer_namespace("trainer");
            }
            "std.trainer" | "trainer" => {
                self.register_trainer_namespace(&ns);
            }
            _ => {
                if let Some(pack) = normalize_knowledge_pack(&joined) {
                    if pack == "aiall" {
                        for &pk in KNOWLEDGE_PACK_NAMES {
                            self.imported_packs.insert(pk.to_string());
                        }
                        self.imported_packs.insert("aiall".to_string());
                    } else {
                        self.imported_packs.insert(pack.to_string());
                    }
                    self.define_var(ns, Type::Str, false, imp.span);
                    if !self.namespaces.contains_key("trainer") {
                        self.register_trainer_namespace("trainer");
                    }
                }
            }
        }
    }

    fn resolve_type(&mut self, ty: &TypeExpr) -> Type {
        match &ty.kind {
            TypeKind::Void => Type::Void,
            TypeKind::Named(name) => match name.as_str() {
                "i8" => Type::I8,
                "i16" => Type::I16,
                "i32" => Type::I32,
                "i64" => Type::I64,
                "isize" => Type::Isize,
                "u8" => Type::U8,
                "u16" => Type::U16,
                "u32" => Type::U32,
                "u64" => Type::U64,
                "usize" => Type::Usize,
                "f32" => Type::F32,
                "f64" => Type::F64,
                "bool" => Type::Bool,
                "char" => Type::Char,
                "str" => Type::Str,
                _ => {
                    if let Some(alias) = self.type_aliases.get(name) {
                        alias.clone()
                    } else if self.structs.contains_key(name) {
                        Type::Struct(name.clone())
                    } else if self.enums.contains_key(name) {
                        Type::Enum(name.clone())
                    } else {
                        self.diagnostics.push(Diagnostic::error(
                            "E0201",
                            format!("Unknown type '{}'", name),
                            ty.span,
                        ));
                        Type::Unknown
                    }
                }
            },
            TypeKind::Pointer { mutable, inner } => Type::Pointer {
                mutable: *mutable,
                inner: Box::new(self.resolve_type(inner)),
            },
            TypeKind::Array { size, inner } => Type::Array {
                size: *size,
                inner: Box::new(self.resolve_type(inner)),
            },
            TypeKind::Slice { inner } => Type::Slice {
                inner: Box::new(self.resolve_type(inner)),
            },
        }
    }

    fn push_scope(&mut self) {
        self.scopes.push(HashMap::new());
    }

    fn pop_scope(&mut self) {
        self.scopes.pop();
    }

    fn define_var(&mut self, name: String, ty: Type, mutable: bool, _span: Span) {
        if let Some(scope) = self.scopes.last_mut() {
            scope.insert(name, VarSymbol { ty, mutable });
        }
    }

    fn lookup_var(&self, name: &str) -> Option<&VarSymbol> {
        for scope in self.scopes.iter().rev() {
            if let Some(v) = scope.get(name) {
                return Some(v);
            }
        }
        None
    }

    fn check_function(&mut self, func: &FunctionDecl) {
        self.push_scope();
        let ret = func
            .return_type
            .as_ref()
            .map(|t| self.resolve_type(t))
            .unwrap_or(Type::Void);
        self.current_return = Some(ret);

        for p in &func.params {
            if let Some(def) = &p.default_expr {
                self.check_expr(def);
            }
            let p_ty = self.resolve_type(&p.ty);
            self.define_var(p.name.clone(), p_ty, false, p.span);
        }

        for stmt in &func.body.stmts {
            self.check_stmt(stmt);
        }

        self.current_return = None;
        self.pop_scope();
    }

    fn check_block(&mut self, block: &Block) {
        self.push_scope();
        for stmt in &block.stmts {
            self.check_stmt(stmt);
        }
        self.pop_scope();
    }

    fn root_ident_name(expr: &Expr) -> Option<&str> {
        match &expr.kind {
            ExprKind::Ident(name) => Some(name.as_str()),
            ExprKind::Field { object, .. } | ExprKind::Index { object, .. } => {
                Self::root_ident_name(object)
            }
            _ => None,
        }
    }

    fn check_stmt(&mut self, stmt: &Stmt) {
        match &stmt.kind {
            StmtKind::Let {
                mutable,
                name,
                ty,
                init,
            } => {
                let init_ty = self.check_expr(init);
                let final_ty = if let Some(t) = ty {
                    let declared = self.resolve_type(t);
                    if !self.assign_compatible(&declared, &init_ty) {
                        self.diagnostics.push(Diagnostic::error(
                            "E0202",
                            format!(
                                "Type mismatch in binding '{}': expected {:?}, found {:?}",
                                name, declared, init_ty
                            ),
                            stmt.span,
                        ));
                    }
                    declared
                } else {
                    init_ty
                };
                self.define_var(name.clone(), final_ty, *mutable, stmt.span);
            }
            StmtKind::LetTuple { names, init } => {
                let init_ty = self.check_expr(init);
                let elem_tys = match init_ty {
                    Type::Tuple(v) => Some(v),
                    _ => None,
                };
                for (idx, (name, ty, span)) in names.iter().enumerate() {
                    let inferred = elem_tys
                        .as_ref()
                        .and_then(|v| v.get(idx))
                        .cloned()
                        .unwrap_or(Type::Unknown);
                    let final_ty = if let Some(t) = ty {
                        self.resolve_type(t)
                    } else {
                        inferred
                    };
                    self.define_var(name.clone(), final_ty, false, *span);
                }
            }
            StmtKind::Assign { target, value, .. } => {
                if let Some(root_name) = Self::root_ident_name(target) {
                    if let Some(sym) = self.lookup_var(root_name) {
                        if !sym.mutable && !matches!(sym.ty, Type::Pointer { mutable: true, .. }) {
                            self.diagnostics.push(
                                Diagnostic::error(
                                    "E0203",
                                    format!("Cannot assign to immutable variable '{}'", root_name),
                                    stmt.span,
                                )
                                .with_hint(format!(
                                    "Declare '{}' using `var` instead of `let`",
                                    root_name
                                )),
                            );
                        }
                    }
                }
                let lhs_ty = self.check_expr(target);
                let rhs_ty = self.check_expr(value);
                if !self.assign_compatible(&lhs_ty, &rhs_ty) {
                    self.diagnostics.push(Diagnostic::error(
                        "E0204",
                        format!("Cannot assign {:?} to {:?}", rhs_ty, lhs_ty),
                        stmt.span,
                    ));
                }
            }
            StmtKind::Expr(e) => {
                self.check_expr(e);
            }
            StmtKind::Return(val) => {
                let actual = val
                    .as_ref()
                    .map(|e| self.check_expr(e))
                    .unwrap_or(Type::Void);
                if let Some(expected) = &self.current_return {
                    if !self.assign_compatible(expected, &actual) {
                        self.diagnostics.push(Diagnostic::error(
                            "E0205",
                            format!(
                                "Return type mismatch: expected {:?}, found {:?}",
                                expected, actual
                            ),
                            stmt.span,
                        ));
                    }
                }
            }
            StmtKind::If {
                cond,
                then_block,
                else_block,
            } => {
                let cond_ty = self.check_expr(cond);
                if !matches!(cond_ty, Type::Bool | Type::Unknown) {
                    self.diagnostics.push(Diagnostic::error(
                        "E0206",
                        "`if` condition must evaluate to `bool`",
                        cond.span,
                    ));
                }
                self.check_block(then_block);
                if let Some(eb) = else_block {
                    self.check_block(eb);
                }
            }
            StmtKind::While { cond, body } => {
                let cond_ty = self.check_expr(cond);
                if !matches!(cond_ty, Type::Bool | Type::Unknown) {
                    self.diagnostics.push(Diagnostic::error(
                        "E0206",
                        "`while` condition must evaluate to `bool`",
                        cond.span,
                    ));
                }
                let prev = self.in_loop;
                self.in_loop = true;
                self.check_block(body);
                self.in_loop = prev;
            }
            StmtKind::For {
                index_name,
                var_name,
                iterable,
                body,
            } => {
                let iter_ty = self.check_expr(iterable);
                let elem_ty = match iter_ty {
                    Type::Array { inner, .. } | Type::Slice { inner } => *inner,
                    _ => Type::I64,
                };
                self.push_scope();
                if let Some(idx_name) = index_name {
                    self.define_var(idx_name.clone(), Type::I64, false, stmt.span);
                }
                self.define_var(var_name.clone(), elem_ty, false, stmt.span);
                let prev = self.in_loop;
                self.in_loop = true;
                for s in &body.stmts {
                    self.check_stmt(s);
                }
                self.in_loop = prev;
                self.pop_scope();
            }
            StmtKind::Loop { body } => {
                let prev = self.in_loop;
                self.in_loop = true;
                self.check_block(body);
                self.in_loop = prev;
            }
            StmtKind::Match { scrutinee, arms } => {
                let scr_ty = self.check_expr(scrutinee);
                for arm in arms {
                    if let Some(pat) = &arm.pattern {
                        let pat_ty = self.check_expr(pat);
                        if !self.assign_compatible(&scr_ty, &pat_ty) {
                            self.diagnostics.push(Diagnostic::error(
                                "E0217",
                                format!(
                                    "Match arm pattern type {:?} does not match scrutinee type {:?}",
                                    pat_ty, scr_ty
                                ),
                                pat.span,
                            ));
                        }
                    }
                    self.check_stmt(&arm.body);
                }
            }
            StmtKind::Defer(inner) => self.check_stmt(inner),
            StmtKind::Block(block) => self.check_block(block),
            StmtKind::Unsafe(block) => {
                let prev = self.in_unsafe;
                self.in_unsafe = true;
                self.check_block(block);
                self.in_unsafe = prev;
            }
            StmtKind::InlineAsm { .. } => {
                if !self.in_unsafe {
                    self.diagnostics.push(
                        Diagnostic::error(
                            "E0213",
                            "Inline assembly `asm` requires an `unsafe` block",
                            stmt.span,
                        )
                        .with_hint("Wrap `asm { ... }` inside `unsafe { ... }`"),
                    );
                }
            }
            StmtKind::Break | StmtKind::Continue => {
                if !self.in_loop {
                    self.diagnostics.push(Diagnostic::error(
                        "E0207",
                        "`break` / `continue` is only allowed inside a loop",
                        stmt.span,
                    ));
                }
            }
        }
    }

    fn validate_call_args_ex(&mut self, sig: &FuncSig, sig_key: Option<&str>, args: &[Expr], arg_tys: &[Type], span: Span, skip_self: bool) {
        let expected_params = if skip_self && !sig.params.is_empty() {
            &sig.params[1..]
        } else {
            &sig.params[..]
        };
        let min_len = sig_key
            .and_then(|k| self.min_args.get(k).copied())
            .map(|m| if skip_self { m.saturating_sub(1) } else { m })
            .unwrap_or(expected_params.len());
        if arg_tys.len() < min_len || arg_tys.len() > expected_params.len() {
            self.diagnostics.push(Diagnostic::error(
                "E0216",
                if min_len == expected_params.len() {
                    format!(
                        "Expected {} argument(s), found {}",
                        expected_params.len(),
                        arg_tys.len()
                    )
                } else {
                    format!(
                        "Expected {}..={} argument(s), found {}",
                        min_len,
                        expected_params.len(),
                        arg_tys.len()
                    )
                },
                span,
            ));
            return;
        }
        for ((expected, actual), arg_expr) in expected_params.iter().zip(arg_tys.iter()).zip(args.iter()) {
            if !self.assign_compatible(expected, actual) {
                self.diagnostics.push(Diagnostic::error(
                    "E0202",
                    format!(
                        "Argument type mismatch: expected {:?}, found {:?}",
                        expected, actual
                    ),
                    arg_expr.span,
                ));
            }
        }
    }

    fn check_expr(&mut self, expr: &Expr) -> Type {
        match &expr.kind {
            ExprKind::Int(_) => Type::I64,
            ExprKind::Float(_) => Type::F64,
            ExprKind::Bool(_) => Type::Bool,
            ExprKind::Char(_) => Type::Char,
            ExprKind::Str(_) => Type::Str,
            ExprKind::FStr(parts) => {
                for p in parts {
                    if let FStrPart::Expr(e) = p {
                        self.check_expr(e);
                    }
                }
                Type::Str
            }
            ExprKind::Null => Type::NullPtr,
            ExprKind::SelfExpr => self
                .lookup_var("self")
                .map(|v| v.ty.clone())
                .unwrap_or(Type::Unknown),
            ExprKind::Ident(name) => {
                if let Some(sym) = self.lookup_var(name) {
                    sym.ty.clone()
                } else if self.functions.contains_key(name) || self.namespaces.contains_key(name) {
                    Type::Unknown
                } else {
                    self.emit_missing_ident_or_import(name, expr.span, false);
                    Type::Unknown
                }
            }
            ExprKind::Path(segments) => {
                if segments.len() == 2 {
                    let type_name = &segments[0];
                    let member = &segments[1];
                    if let Some(variants) = self.enums.get(type_name) {
                        if variants.contains(member) {
                            return Type::Enum(type_name.clone());
                        }
                        self.diagnostics.push(Diagnostic::error(
                            "E0218",
                            format!("Enum '{}' has no variant '{}'", type_name, member),
                            expr.span,
                        ));
                        return Type::Enum(type_name.clone());
                    }
                    if type_name == "Instant" && !self.structs.contains_key("Instant") {
                        self.diagnostics.push(
                            Diagnostic::error(
                                "E0219",
                                format!("Missing required import 'std.time' for 'Instant::{}'", member),
                                expr.span,
                            )
                            .with_hint("Add `import std.time` at the top of the file"),
                        );
                        return Type::Unknown;
                    }
                    let qualified = format!("{}::{}", type_name, member);
                    if let Some(sig) = self.functions.get(&qualified) {
                        return sig.ret.clone();
                    }
                    if let Some(info) = self.structs.get(type_name) {
                        if let Some(sig) = info.methods.get(member) {
                            return sig.ret.clone();
                        }
                    }
                }
                Type::Unknown
            }
            ExprKind::Tuple(elems) => {
                let tys = elems.iter().map(|e| self.check_expr(e)).collect();
                Type::Tuple(tys)
            }
            ExprKind::Lambda { params, return_type, body } => {
                self.push_scope();
                let mut p_tys = Vec::new();
                for p in params {
                    if let Some(def) = &p.default_expr {
                        self.check_expr(def);
                    }
                    let pt = p.ty.as_ref().map(|t| self.resolve_type(t)).unwrap_or(Type::Unknown);
                    p_tys.push(pt.clone());
                    self.define_var(p.name.clone(), pt, true, p.span);
                }
                let prev_ret = self.current_return.take();
                let ret_ty = return_type.as_ref().map(|t| self.resolve_type(t));
                if let Some(ref rt) = ret_ty {
                    self.current_return = Some(rt.clone());
                }
                let inferred_ret = match body {
                    LambdaBody::Block(b) => {
                        self.check_block(b);
                        ret_ty.unwrap_or(Type::Unknown)
                    }
                    LambdaBody::Expr(e) => self.check_expr(e),
                };
                self.current_return = prev_ret;
                self.pop_scope();
                Type::Func {
                    params: p_tys,
                    ret: Box::new(inferred_ret),
                }
            }
            ExprKind::IfExpr { cond, then_block, else_block } => {
                let cond_ty = self.check_expr(cond);
                if !matches!(cond_ty, Type::Bool | Type::Unknown) {
                    self.diagnostics.push(Diagnostic::error(
                        "E0206",
                        "`if` condition must evaluate to `bool`",
                        cond.span,
                    ));
                }
                self.check_block(then_block);
                if let Some(eb) = else_block {
                    self.check_block(eb);
                }
                Type::Unknown
            }
            ExprKind::Binary { op, left, right } => {
                let lt = self.check_expr(left);
                let rt = self.check_expr(right);
                match op {
                    BinaryOp::NullCoalesce => {
                        if matches!(lt, Type::NullPtr | Type::Unknown) {
                            rt
                        } else {
                            lt
                        }
                    }
                    BinaryOp::Eq
                    | BinaryOp::Ne
                    | BinaryOp::Lt
                    | BinaryOp::Le
                    | BinaryOp::Gt
                    | BinaryOp::Ge
                    | BinaryOp::And
                    | BinaryOp::Or => Type::Bool,
                    _ => {
                        if !lt.compatible_with(&rt) && !(lt.is_numeric() && rt.is_numeric()) {
                            self.diagnostics.push(Diagnostic::error(
                                "E0209",
                                format!("Incompatible operand types {:?} and {:?}", lt, rt),
                                expr.span,
                            ));
                        }
                        lt
                    }
                }
            }
            ExprKind::Unary { op, operand } => {
                let inner = self.check_expr(operand);
                match op {
                    UnaryOp::Deref => {
                        if !self.in_unsafe {
                            self.diagnostics.push(
                                Diagnostic::error(
                                    "E0210",
                                    "Dereferencing a raw pointer requires an `unsafe` block",
                                    expr.span,
                                )
                                .with_hint("Wrap pointer dereference inside `unsafe { ... }`"),
                            );
                        }
                        match inner {
                            Type::Pointer { inner, .. } => *inner,
                            _ => Type::Unknown,
                        }
                    }
                    UnaryOp::AddrOf => Type::Pointer {
                        mutable: false,
                        inner: Box::new(inner),
                    },
                    UnaryOp::AddrOfMut => {
                        if let ExprKind::Ident(name) = &operand.kind {
                            if let Some(sym) = self.lookup_var(name) {
                                if !sym.mutable {
                                    self.diagnostics.push(Diagnostic::error(
                                        "E0203",
                                        format!("Cannot take mutable reference `&mut {}` to immutable binding", name),
                                        expr.span,
                                    ));
                                }
                            }
                        }
                        Type::Pointer {
                            mutable: true,
                            inner: Box::new(inner),
                        }
                    }
                    UnaryOp::Not => Type::Bool,
                    _ => inner,
                }
            }
            ExprKind::Call { callee, args } => {
                let mut skip_arg_check = false;
                if let ExprKind::Field { object, field } = &callee.kind {
                    if let ExprKind::Ident(mod_name) = &object.kind {
                        let ns_mod = self.namespaces.get(mod_name).cloned();
                        if ns_mod.as_deref() == Some("std.trainer")
                            && (field == "enable" || field == "deep")
                        {
                            skip_arg_check = true;
                            if args.is_empty() {
                                self.diagnostics.push(Diagnostic::error(
                                    "E0216",
                                    format!("trainer.{} expects at least 1 knowledge pack argument", field),
                                    expr.span,
                                ));
                            }
                            for a in args {
                                self.check_pack_arg(a, &format!("{}.{}", mod_name, field));
                            }
                            return Type::Bool;
                        }
                        if ns_mod.as_deref() == Some("std.ai")
                            && (field == "enable" || field == "deep")
                        {
                            skip_arg_check = true;
                            if args.len() < 2 {
                                self.diagnostics.push(Diagnostic::error(
                                    "E0216",
                                    format!("ai.{} expects (model, pack) arguments", field),
                                    expr.span,
                                ));
                            }
                            if let Some(first) = args.first() {
                                self.check_expr(first);
                            }
                            for a in args.iter().skip(1) {
                                self.check_pack_arg(a, &format!("{}.{}", mod_name, field));
                            }
                            return Type::Bool;
                        }
                    }
                }
                let _ = skip_arg_check;
                let arg_tys: Vec<Type> = args.iter().map(|a| self.check_expr(a)).collect();
                match &callee.kind {
                    ExprKind::Ident(name) => {
                        if let Some(sig) = self.functions.get(name).cloned() {
                            if !matches!(name.as_str(), "print" | "println" | "eprint") {
                                self.validate_call_args_ex(&sig, Some(name.as_str()), args, &arg_tys, expr.span, false);
                            }
                            return sig.ret;
                        }
                        if let Some(sym) = self.lookup_var(name).cloned() {
                            return match sym.ty {
                                Type::Func { ret, .. } => *ret,
                                _ => Type::Unknown,
                            };
                        }
                        self.emit_missing_ident_or_import(name, callee.span, true);
                        Type::Unknown
                    }
                    ExprKind::Path(segments) if segments.len() == 2 => {
                        if segments[0] == "Instant" && !self.structs.contains_key("Instant") {
                            self.diagnostics.push(
                                Diagnostic::error(
                                    "E0219",
                                    format!("Missing required import 'std.time' for 'Instant::{}'", segments[1]),
                                    expr.span,
                                )
                                .with_hint("Add `import std.time` at the top of the file"),
                            );
                            return Type::Unknown;
                        }
                        let qualified = format!("{}::{}", segments[0], segments[1]);
                        if let Some(sig) = self.functions.get(&qualified).cloned() {
                            self.validate_call_args_ex(&sig, Some(qualified.as_str()), args, &arg_tys, expr.span, false);
                            return sig.ret;
                        }
                        if let Some(sig) = self
                            .structs
                            .get(&segments[0])
                            .and_then(|info| info.methods.get(&segments[1]))
                            .cloned()
                        {
                            self.validate_call_args_ex(&sig, Some(qualified.as_str()), args, &arg_tys, expr.span, false);
                            return sig.ret;
                        }
                        Type::Unknown
                    }
                    ExprKind::Field { object, field } => {
                        if let ExprKind::Ident(mod_name) = &object.kind {
                            let qualified = format!("{}.{}", mod_name, field);
                            if let Some(sig) = self.functions.get(&qualified).cloned() {
                                if self.namespaces.get(mod_name).map(String::as_str) == Some("std.trainer")
                                    && field == "train"
                                {
                                    if args.len() > 2 {
                                        self.diagnostics.push(Diagnostic::error(
                                            "E0216",
                                            format!("trainer.train expects 0..2 arguments, found {}", args.len()),
                                            expr.span,
                                        ));
                                    }
                                    return sig.ret;
                                }
                                if !matches!(field.as_str(), "print" | "println" | "eprint") {
                                    self.validate_call_args_ex(&sig, Some(qualified.as_str()), args, &arg_tys, expr.span, false);
                                }
                                return sig.ret;
                            }
                            if let Some(ns_mod) = self.namespaces.get(mod_name).cloned() {
                                self.diagnostics.push(Diagnostic::error(
                                    "E0215",
                                    format!("Module '{}' has no member '{}'", ns_mod, field),
                                    expr.span,
                                ));
                                return Type::Unknown;
                            }
                        }
                        let obj_ty = self.check_expr(object);
                        let s_name = match obj_ty.clone() {
                            Type::Struct(n) => Some(n),
                            Type::Pointer { inner, .. } => match *inner {
                                Type::Struct(n) => Some(n),
                                _ => None,
                            },
                            _ => None,
                        };
                        if let Some(name) = s_name {
                            if let Some(sig) = self
                                .structs
                                .get(&name)
                                .and_then(|info| info.methods.get(field))
                                .cloned()
                            {
                                let mkey = format!("{}::{}", name, field);
                                self.validate_call_args_ex(&sig, Some(mkey.as_str()), args, &arg_tys, expr.span, true);
                                return sig.ret;
                            }
                        }
                        match field.as_str() {
                            "len" => Type::I64,
                            "contains" | "starts_with" | "ends_with" | "has" | "is_empty" => Type::Bool,
                            "join" | "trim" | "to_upper" | "to_lower" | "replace" | "slice" => Type::Str,
                            _ => Type::Unknown,
                        }
                    }
                    _ => Type::Unknown,
                }
            }
            ExprKind::Field { object, field } => {
                if let ExprKind::Ident(mod_name) = &object.kind {
                    let qualified = format!("{}.{}", mod_name, field);
                    if let Some(sym) = self.lookup_var(&qualified) {
                        return sym.ty.clone();
                    }
                }
                let obj_ty = self.check_expr(object);
                if let Type::Tuple(elems) = &obj_ty {
                    if let Ok(idx) = field.parse::<usize>() {
                        if let Some(t) = elems.get(idx) {
                            return t.clone();
                        }
                    }
                }
                let s_name = match obj_ty {
                    Type::Struct(n) => Some(n),
                    Type::Pointer { inner, .. } => match *inner {
                        Type::Struct(n) => Some(n),
                        _ => None,
                    },
                    _ => None,
                };
                if let Some(name) = s_name {
                    if let Some(info) = self.structs.get(&name) {
                        for (f_name, f_ty) in &info.fields {
                            if f_name == field {
                                return f_ty.clone();
                            }
                        }
                    }
                }
                Type::Unknown
            }
            ExprKind::Index { object, index } => {
                let obj_ty = self.check_expr(object);
                let idx_ty = self.check_expr(index);
                if !idx_ty.is_integer() && !matches!(idx_ty, Type::Unknown) {
                    self.diagnostics.push(Diagnostic::error(
                        "E0209",
                        format!("Array index must be an integer, found {:?}", idx_ty),
                        index.span,
                    ));
                }
                match obj_ty {
                    Type::Array { inner, .. } | Type::Slice { inner } => *inner,
                    Type::Str => Type::U8,
                    _ => Type::Unknown,
                }
            }
            ExprKind::StructInit { name, fields } => {
                let info = self.structs.get(name).cloned();
                if info.is_none() {
                    self.diagnostics.push(Diagnostic::error(
                        "E0211",
                        format!("Unknown struct '{}'", name),
                        expr.span,
                    ));
                }
                for (fname, val) in fields {
                    let val_ty = self.check_expr(val);
                    if let Some(ref sinfo) = info {
                        if let Some((_, f_ty)) = sinfo.fields.iter().find(|(n, _)| n == fname) {
                            if !self.assign_compatible(f_ty, &val_ty) {
                                self.diagnostics.push(Diagnostic::error(
                                    "E0202",
                                    format!(
                                        "Field '{}' on '{}' expects {:?}, found {:?}",
                                        fname, name, f_ty, val_ty
                                    ),
                                    val.span,
                                ));
                            }
                        } else {
                            self.diagnostics.push(Diagnostic::error(
                                "E0215",
                                format!("Struct '{}' has no field named '{}'", name, fname),
                                val.span,
                            ));
                        }
                    }
                }
                Type::Struct(name.clone())
            }
            ExprKind::ArrayInit(elems) => {
                let elem_ty = elems.first().map(|e| self.check_expr(e)).unwrap_or(Type::Void);
                for e in elems.iter().skip(1) {
                    self.check_expr(e);
                }
                Type::Array {
                    size: elems.len(),
                    inner: Box::new(elem_ty),
                }
            }
            ExprKind::ArrayRepeat { value, count } => {
                let elem_ty = self.check_expr(value);
                Type::Array {
                    size: *count,
                    inner: Box::new(elem_ty),
                }
            }
            ExprKind::Range { start, end, .. } => {
                let st = self.check_expr(start);
                let et = self.check_expr(end);
                if (!st.is_integer() && !matches!(st, Type::Unknown))
                    || (!et.is_integer() && !matches!(et, Type::Unknown))
                {
                    self.diagnostics.push(Diagnostic::error(
                        "E0209",
                        "Range bounds must be integers",
                        expr.span,
                    ));
                }
                Type::Unknown
            }
            ExprKind::Cast { target_ty, expr } => {
                self.check_expr(expr);
                self.resolve_type(target_ty)
            }
            ExprKind::SizeOf(ty) | ExprKind::AlignOf(ty) => {
                self.resolve_type(ty);
                Type::Usize
            }
        }
    }

    fn emit_missing_ident_or_import(&mut self, name: &str, span: Span, is_call: bool) {
        if matches!(name, "print" | "println" | "eprint") {
            self.diagnostics.push(
                Diagnostic::error(
                    "E0219",
                    format!("Missing required import 'std.io' for '{}(...)'", name),
                    span,
                )
                .with_hint("Add `import std.io` at the top of the file"),
            );
            return;
        }
        if name == "trainer" {
            self.diagnostics.push(
                Diagnostic::error(
                    "E0219",
                    "Missing required import for 'trainer'",
                    span,
                )
                .with_hint("Add `import std.ai` or an AI knowledge pack like `import std:aimath`"),
            );
            return;
        }
        if let Some(pack) = normalize_knowledge_pack(name) {
            self.diagnostics.push(
                Diagnostic::error(
                    "E0219",
                    format!("Missing required import for AI knowledge pack '{}'", pack),
                    span,
                )
                .with_hint(format!("Add `import std:{}` or `import {}`", pack, pack)),
            );
            return;
        }
        if let Some(std_mod) = std_leaf_to_module(name) {
            self.diagnostics.push(
                Diagnostic::error(
                    "E0219",
                    format!("Missing required import '{}' to use '{}'", std_mod, name),
                    span,
                )
                .with_hint(format!("Add `import {}` at the top of the file", std_mod)),
            );
            return;
        }
        self.diagnostics.push(Diagnostic::error(
            "E0208",
            if is_call {
                format!("Undefined function '{}'", name)
            } else {
                format!("Undefined identifier '{}'", name)
            },
            span,
        ));
    }

    fn check_pack_arg(&mut self, arg: &Expr, method_name: &str) {
        match &arg.kind {
            ExprKind::Ident(name) => {
                if let Some(pack) = normalize_knowledge_pack(name) {
                    if !self.imported_packs.contains(pack) {
                        self.diagnostics.push(
                            Diagnostic::error(
                                "E0219",
                                format!(
                                    "Missing required import for AI knowledge pack '{}' used in '{}'",
                                    pack, method_name
                                ),
                                arg.span,
                            )
                            .with_hint(format!("Add `import std:{}` or `import {}`", pack, pack)),
                        );
                        return;
                    }
                }
                self.check_expr(arg);
            }
            ExprKind::Str(s) => {
                if let Some(pack) = normalize_knowledge_pack(s) {
                    if !self.imported_packs.contains(pack) {
                        self.diagnostics.push(
                            Diagnostic::error(
                                "E0219",
                                format!(
                                    "Missing required import for AI knowledge pack '{}' used in '{}'",
                                    pack, method_name
                                ),
                                arg.span,
                            )
                            .with_hint(format!("Add `import std:{}` or `import {}`", pack, pack)),
                        );
                    }
                } else {
                    self.diagnostics.push(Diagnostic::error(
                        "E0219",
                        format!("Unknown AI knowledge pack '{}' passed to '{}'", s, method_name),
                        arg.span,
                    ));
                }
            }
            _ => {
                self.check_expr(arg);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use lityx_lexer::Lexer;
    use lityx_parser::Parser;

    #[test]
    fn validates_immutable_assignment_error() {
        let src = r#"
package app.main
import std.io
let x: i64 = 10
x = 20
"#;
        let tokens = Lexer::new(src).tokenize().unwrap();
        let module = Parser::new(tokens).parse_module().unwrap();
        let res = SemanticAnalyzer::new().analyze(&module, None, None);
        assert!(res.is_err());
    }

    #[test]
    fn rejects_unsafe_pointer_deref_inside_match_block() {
        let src = r#"
package app.main
func main() -> i32 {
    let x: i64 = 5
    let p: *i64 = &x
    match x {
        case 5 => {
            let y = *p
        }
        default => {}
    }
    return 0
}
"#;
        let tokens = Lexer::new(src).tokenize().unwrap();
        let module = Parser::new(tokens).parse_module().unwrap();
        let res = SemanticAnalyzer::new().analyze(&module, None, None);
        assert!(res.is_err());
    }

    #[test]
    fn validates_stdlib_calls_and_paths() {
        let src = r#"
package app.main
import std.time
import std.str
import std.fs
import std.rand

func main() -> i32 {
    let inst = Instant::now()
    let s = str.concat("hello ", "world")
    let n = str.len(s)
    rand.seed(42)
    let r = rand.range_i64(1, 10)
    let ok = fs.exists(".")
    return 0
}
"#;
        let tokens = Lexer::new(src).tokenize().unwrap();
        let module = Parser::new(tokens).parse_module().unwrap();
        let res = SemanticAnalyzer::new().analyze(&module, None, None);
        assert!(res.is_ok(), "unexpected sema errors: {:?}", res);
    }

    #[test]
    fn validates_root_and_nested_package_paths() {
        let root = Path::new("/proj");
        let root_src = "package maintest\nimport std.io\nprint(\"ok\")\n";
        let tokens = Lexer::new(root_src).tokenize().unwrap();
        let module = Parser::new(tokens).parse_module().unwrap();
        assert!(SemanticAnalyzer::new()
            .analyze(&module, Some(Path::new("/proj/maintest.lx")), Some(root))
            .is_ok());

        let nested_src = "package core.modules.maintest\nimport std.io\nprint(\"ok\")\n";
        let tokens2 = Lexer::new(nested_src).tokenize().unwrap();
        let module2 = Parser::new(tokens2).parse_module().unwrap();
        assert!(SemanticAnalyzer::new()
            .analyze(
                &module2,
                Some(Path::new("/proj/core/modules/maintest.lx")),
                Some(root)
            )
            .is_ok());

        // Standalone file without project_root: `package hardware_monitor` inside Downloads/testler/
        let hw_src = "package hardware_monitor\nimport std.io\nprint(\"ok\")\n";
        let tokens3 = Lexer::new(hw_src).tokenize().unwrap();
        let module3 = Parser::new(tokens3).parse_module().unwrap();
        assert!(SemanticAnalyzer::new()
            .analyze(
                &module3,
                Some(Path::new("/Users/Administrator/Downloads/testler/hardware_monitor.lx")),
                None
            )
            .is_ok());

        // Mismatched path must error
        assert!(SemanticAnalyzer::new()
            .analyze(&module, Some(Path::new("/proj/core/modules/maintest.lx")), Some(root))
            .is_err());
    }

    #[test]
    fn enforces_context_required_imports() {
        // 1. Pure code without stdlib needs NO imports
        let pure_src = r#"
package app.pure
func add(a: i64, b: i64) -> i64 { return a + b }
func main() -> i32 { return cast<i32>(add(20, 22) - 42) }
"#;
        let t1 = Lexer::new(pure_src).tokenize().unwrap();
        let m1 = Parser::new(t1).parse_module().unwrap();
        assert!(SemanticAnalyzer::new().analyze(&m1, None, None).is_ok());

        // 2. Calling println without import std.io MUST fail
        let missing_io = r#"
package app.bad
func main() -> i32 {
    println("missing import")
    return 0
}
"#;
        let t2 = Lexer::new(missing_io).tokenize().unwrap();
        let m2 = Parser::new(t2).parse_module().unwrap();
        assert!(SemanticAnalyzer::new().analyze(&m2, None, None).is_err());

        // 3. Using knowledge pack + trainer with `import std:aimath` & command syntax MUST pass
        let trainer_src = r#"
package app.train
import std:aimath

func main() -> i32 {
    trainer.enable(aimath)
    trainer.deep aimath
    trainer.train("veriler.jsonl")
    return 0
}
"#;
        let t3 = Lexer::new(trainer_src).tokenize().unwrap();
        let m3 = Parser::new(t3).parse_module().unwrap();
        assert!(SemanticAnalyzer::new().analyze(&m3, None, None).is_ok());

        // 4. Using trainer.enable(aimath) without importing aimath MUST fail
        let missing_pack = r#"
package app.badpack
import std.ai
func main() -> i32 {
    trainer.enable(aimath)
    return 0
}
"#;
        let t4 = Lexer::new(missing_pack).tokenize().unwrap();
        let m4 = Parser::new(t4).parse_module().unwrap();
        assert!(SemanticAnalyzer::new().analyze(&m4, None, None).is_err());
    }
}

fn compute_expected_package_parts(file_path: &Path, project_root: Option<&Path>) -> Vec<String> {
    let rel = if let Some(root) = project_root {
        let norm_file = file_path.canonicalize().unwrap_or_else(|_| file_path.to_path_buf());
        let norm_root = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
        norm_file
            .strip_prefix(&norm_root)
            .map(|p| p.to_path_buf())
            .unwrap_or_else(|_| file_path.to_path_buf())
    } else {
        file_path.to_path_buf()
    };

    let mut parts: Vec<String> = rel
        .components()
        .filter_map(|c| match c {
            std::path::Component::Normal(os) => os.to_str().map(|s| s.to_string()),
            _ => None,
        })
        .collect();

    if let Some(last) = parts.last_mut() {
        if let Some(stem) = Path::new(last).file_stem().and_then(|s| s.to_str()) {
            *last = stem.to_string();
        }
    }
    parts
}
