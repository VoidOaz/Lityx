use std::collections::HashMap;
use std::path::Path;
use lityx_ast::*;
use lityx_span::{Diagnostic, Span};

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
    structs: HashMap<String, StructInfo>,
    enums: HashMap<String, Vec<String>>,
    type_aliases: HashMap<String, Type>,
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
            structs: HashMap::new(),
            enums: HashMap::new(),
            type_aliases: HashMap::new(),
            current_return: None,
            in_unsafe: false,
            in_loop: false,
        };
        analyzer.register_builtins();
        analyzer
    }

    fn register_builtins(&mut self) {
        self.type_aliases.insert("byte".to_string(), Type::U8);

        // Core std.io intrinsics available directly or via `import std.io`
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
                    let params = f.params.iter().map(|p| self.resolve_type(&p.ty)).collect();
                    let ret = f
                        .return_type
                        .as_ref()
                        .map(|t| self.resolve_type(t))
                        .unwrap_or(Type::Void);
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
                for m in &imp.methods {
                    let params = m.params.iter().map(|p| self.resolve_type(&p.ty)).collect();
                    let ret = m
                        .return_type
                        .as_ref()
                        .map(|t| self.resolve_type(t))
                        .unwrap_or(Type::Void);
                    if let Some(info) = self.structs.get_mut(&imp.target_name) {
                        info.methods.insert(m.name.clone(), FuncSig { params, ret });
                    }
                }
            }
        }

        // 4. Second pass: check function bodies & top-level statements
        for item in &module.items {
            match item {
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

    fn register_import(&mut self, imp: &ImportDecl) {
        let joined = imp.path.join(".");
        let ns = imp
            .alias
            .clone()
            .unwrap_or_else(|| imp.path.last().cloned().unwrap_or_default());

        match joined.as_str() {
            "std.math" => {
                for name in ["sqrt", "pow", "sin", "cos", "tan", "floor", "ceil", "round"] {
                    let sig = FuncSig {
                        params: if name == "pow" {
                            vec![Type::F64, Type::F64]
                        } else {
                            vec![Type::F64]
                        },
                        ret: Type::F64,
                    };
                    self.functions.insert(format!("{}.{}", ns, name), sig.clone());
                    if imp.symbols.as_ref().is_some_and(|syms| syms.contains(&name.to_string())) {
                        self.functions.insert(name.to_string(), sig);
                    }
                }
            }
            "std.mem" => {
                self.functions.insert(
                    format!("{}.alloc", ns),
                    FuncSig {
                        params: vec![Type::Usize],
                        ret: Type::Pointer {
                            mutable: true,
                            inner: Box::new(Type::U8),
                        },
                    },
                );
                self.functions.insert(
                    format!("{}.free", ns),
                    FuncSig {
                        params: vec![Type::Pointer {
                            mutable: true,
                            inner: Box::new(Type::U8),
                        }],
                        ret: Type::Void,
                    },
                );
            }
            "std.time" => {
                self.functions.insert(
                    format!("{}.now_ms", ns),
                    FuncSig {
                        params: vec![],
                        ret: Type::U64,
                    },
                );
                self.functions.insert(
                    format!("{}.now_ns", ns),
                    FuncSig {
                        params: vec![],
                        ret: Type::U64,
                    },
                );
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
                    self.functions.insert(
                        format!("{}.{}", ns, name),
                        FuncSig {
                            params: vec![],
                            ret,
                        },
                    );
                }
            }
            "std.os" => {
                for (name, ret) in [
                    ("name", Type::Str),
                    ("arch", Type::Str),
                    ("hostname", Type::Str),
                    ("exec", Type::I32),
                    ("exec_output", Type::Str),
                    ("env_get", Type::Str),
                    ("exit", Type::Void),
                ] {
                    self.functions.insert(
                        format!("{}.{}", ns, name),
                        FuncSig {
                            params: vec![],
                            ret,
                        },
                    );
                }
            }
            "std.gfx" => {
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
                self.functions.insert(
                    format!("{}.create", ns),
                    FuncSig {
                        params: vec![Type::U32, Type::U32],
                        ret: Type::Struct("Canvas".to_string()),
                    },
                );
                for name in ["clear", "set_pixel", "fill_rect", "draw_line", "draw_circle", "destroy"] {
                    self.functions.insert(
                        format!("{}.{}", ns, name),
                        FuncSig {
                            params: vec![],
                            ret: Type::Void,
                        },
                    );
                }
                self.functions.insert(
                    format!("{}.save_png", ns),
                    FuncSig {
                        params: vec![],
                        ret: Type::Bool,
                    },
                );
            }
            "std.sys" => {
                self.functions.insert(
                    format!("{}.rdtsc", ns),
                    FuncSig {
                        params: vec![],
                        ret: Type::U64,
                    },
                );
                self.functions.insert(
                    format!("{}.cpu_pause", ns),
                    FuncSig {
                        params: vec![],
                        ret: Type::Void,
                    },
                );
            }
            _ => {}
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
                    if !declared.compatible_with(&init_ty) {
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
            StmtKind::Assign { target, value, .. } => {
                if let ExprKind::Ident(name) = &target.kind {
                    if let Some(sym) = self.lookup_var(name) {
                        if !sym.mutable {
                            self.diagnostics.push(
                                Diagnostic::error(
                                    "E0203",
                                    format!("Cannot assign to immutable variable '{}'", name),
                                    stmt.span,
                                )
                                .with_hint(format!("Declare '{}' using `var` instead of `let`", name)),
                            );
                        }
                    }
                }
                let lhs_ty = self.check_expr(target);
                let rhs_ty = self.check_expr(value);
                if !lhs_ty.compatible_with(&rhs_ty) {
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
                    if !expected.compatible_with(&actual) {
                        self.diagnostics.push(Diagnostic::error(
                            "E0205",
                            format!("Return type mismatch: expected {:?}, found {:?}", expected, actual),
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
                var_name,
                iterable,
                body,
            } => {
                self.check_expr(iterable);
                self.push_scope();
                self.define_var(var_name.clone(), Type::I64, false, stmt.span);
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
                self.check_expr(scrutinee);
                for arm in arms {
                    if let Some(pat) = &arm.pattern {
                        self.check_expr(pat);
                    }
                    self.check_stmt(&arm.body);
                }
            }
            StmtKind::Defer(inner) => self.check_stmt(inner),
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

    fn check_expr(&mut self, expr: &Expr) -> Type {
        match &expr.kind {
            ExprKind::Int(_) => Type::I64,
            ExprKind::Float(_) => Type::F64,
            ExprKind::Bool(_) => Type::Bool,
            ExprKind::Char(_) => Type::Char,
            ExprKind::Str(_) => Type::Str,
            ExprKind::Null => Type::NullPtr,
            ExprKind::SelfExpr => self
                .lookup_var("self")
                .map(|v| v.ty.clone())
                .unwrap_or(Type::Unknown),
            ExprKind::Ident(name) => {
                if let Some(sym) = self.lookup_var(name) {
                    sym.ty.clone()
                } else if self.functions.contains_key(name) {
                    Type::Unknown
                } else {
                    self.diagnostics.push(Diagnostic::error(
                        "E0208",
                        format!("Undefined identifier '{}'", name),
                        expr.span,
                    ));
                    Type::Unknown
                }
            }
            ExprKind::Binary { op, left, right } => {
                let lt = self.check_expr(left);
                let rt = self.check_expr(right);
                match op {
                    BinaryOp::Eq | BinaryOp::Ne | BinaryOp::Lt | BinaryOp::Le | BinaryOp::Gt | BinaryOp::Ge => {
                        Type::Bool
                    }
                    BinaryOp::And | BinaryOp::Or => Type::Bool,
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
                    UnaryOp::Not => Type::Bool,
                    _ => inner,
                }
            }
            ExprKind::Call { callee, args } => {
                for a in args {
                    self.check_expr(a);
                }
                match &callee.kind {
                    ExprKind::Ident(name) => self
                        .functions
                        .get(name)
                        .map(|f| f.ret.clone())
                        .unwrap_or(Type::Unknown),
                    ExprKind::Field { object, field } => {
                        if let ExprKind::Ident(mod_name) = &object.kind {
                            let qualified = format!("{}.{}", mod_name, field);
                            if let Some(sig) = self.functions.get(&qualified) {
                                return sig.ret.clone();
                            }
                        }
                        let obj_ty = self.check_expr(object);
                        if let Type::Struct(s_name) = obj_ty {
                            if let Some(info) = self.structs.get(&s_name) {
                                if let Some(sig) = info.methods.get(field) {
                                    return sig.ret.clone();
                                }
                            }
                        }
                        Type::Unknown
                    }
                    _ => Type::Unknown,
                }
            }
            ExprKind::Field { object, field } => {
                let obj_ty = self.check_expr(object);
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
                self.check_expr(index);
                match obj_ty {
                    Type::Array { inner, .. } | Type::Slice { inner } => *inner,
                    _ => Type::Unknown,
                }
            }
            ExprKind::StructInit { name, fields } => {
                for (_, val) in fields {
                    self.check_expr(val);
                }
                if !self.structs.contains_key(name) {
                    self.diagnostics.push(Diagnostic::error(
                        "E0211",
                        format!("Unknown struct '{}'", name),
                        expr.span,
                    ));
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
            ExprKind::Range { start, end, .. } => {
                self.check_expr(start);
                self.check_expr(end);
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
