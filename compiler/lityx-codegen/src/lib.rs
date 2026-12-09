use std::collections::HashMap;
use std::ffi::{CStr, CString};
use std::os::raw::c_char;
use std::path::Path;
use lityx_ast::*;

#[repr(C)]
#[derive(Clone, Copy)]
pub enum OptLevel {
    O0 = 0,
    O1 = 1,
    O2 = 2,
    O3 = 3,
}

#[repr(C)]
struct LityxLlvmModule {
    _private: [u8; 0],
}
#[repr(C)]
struct LityxLlvmFunction {
    _private: [u8; 0],
}
#[repr(C)]
struct LityxLlvmBlock {
    _private: [u8; 0],
}
#[repr(C)]
struct LityxLlvmValue {
    _private: [u8; 0],
}
#[repr(C)]
struct LityxLlvmType {
    _private: [u8; 0],
}

extern "C" {
    fn lityx_llvm_module_create(name: *const c_char) -> *mut LityxLlvmModule;
    fn lityx_llvm_module_destroy(m: *mut LityxLlvmModule);
    fn lityx_llvm_ty_void(m: *mut LityxLlvmModule) -> *mut LityxLlvmType;
    fn lityx_llvm_ty_bool(m: *mut LityxLlvmModule) -> *mut LityxLlvmType;
    fn lityx_llvm_ty_int(m: *mut LityxLlvmModule, bits: u32) -> *mut LityxLlvmType;
    fn lityx_llvm_ty_f32(m: *mut LityxLlvmModule) -> *mut LityxLlvmType;
    fn lityx_llvm_ty_f64(m: *mut LityxLlvmModule) -> *mut LityxLlvmType;
    fn lityx_llvm_ty_ptr(m: *mut LityxLlvmModule) -> *mut LityxLlvmType;
    fn lityx_llvm_ty_str(m: *mut LityxLlvmModule) -> *mut LityxLlvmType;
    fn lityx_llvm_ty_struct(
        m: *mut LityxLlvmModule,
        name: *const c_char,
        field_tys: *mut *mut LityxLlvmType,
        field_count: usize,
        is_packed: bool,
    ) -> *mut LityxLlvmType;
    fn lityx_llvm_ty_array(
        m: *mut LityxLlvmModule,
        elem_ty: *mut LityxLlvmType,
        count: u64,
    ) -> *mut LityxLlvmType;
    fn lityx_llvm_sizeof(m: *mut LityxLlvmModule, ty: *mut LityxLlvmType) -> u64;
    fn lityx_llvm_alignof(m: *mut LityxLlvmModule, ty: *mut LityxLlvmType) -> u64;

    fn lityx_llvm_declare_func(
        m: *mut LityxLlvmModule,
        name: *const c_char,
        ret: *mut LityxLlvmType,
        params: *mut *mut LityxLlvmType,
        count: usize,
        is_external: bool,
    ) -> *mut LityxLlvmFunction;
    fn lityx_llvm_get_func(
        m: *mut LityxLlvmModule,
        name: *const c_char,
    ) -> *mut LityxLlvmFunction;
    fn lityx_llvm_set_section(f: *mut LityxLlvmFunction, section: *const c_char);
    fn lityx_llvm_append_block(
        m: *mut LityxLlvmModule,
        f: *mut LityxLlvmFunction,
        name: *const c_char,
    ) -> *mut LityxLlvmBlock;
    fn lityx_llvm_position_at_end(m: *mut LityxLlvmModule, bb: *mut LityxLlvmBlock);
    fn lityx_llvm_block_has_terminator(m: *mut LityxLlvmModule) -> bool;

    fn lityx_llvm_const_i32(m: *mut LityxLlvmModule, val: i32) -> *mut LityxLlvmValue;
    fn lityx_llvm_const_i64(m: *mut LityxLlvmModule, val: i64) -> *mut LityxLlvmValue;
    fn lityx_llvm_const_int(
        m: *mut LityxLlvmModule,
        ty: *mut LityxLlvmType,
        val: u64,
        is_signed: bool,
    ) -> *mut LityxLlvmValue;
    fn lityx_llvm_const_f64(m: *mut LityxLlvmModule, val: f64) -> *mut LityxLlvmValue;
    fn lityx_llvm_const_fp(
        m: *mut LityxLlvmModule,
        ty: *mut LityxLlvmType,
        val: f64,
    ) -> *mut LityxLlvmValue;
    fn lityx_llvm_const_bool(m: *mut LityxLlvmModule, val: bool) -> *mut LityxLlvmValue;
    fn lityx_llvm_const_null(ty: *mut LityxLlvmType) -> *mut LityxLlvmValue;
    fn lityx_llvm_undef(ty: *mut LityxLlvmType) -> *mut LityxLlvmValue;
    fn lityx_llvm_const_str_slice(
        m: *mut LityxLlvmModule,
        text: *const c_char,
        len: usize,
    ) -> *mut LityxLlvmValue;
    fn lityx_llvm_func_param(f: *mut LityxLlvmFunction, idx: usize) -> *mut LityxLlvmValue;

    fn lityx_llvm_alloca_entry(
        m: *mut LityxLlvmModule,
        f: *mut LityxLlvmFunction,
        ty: *mut LityxLlvmType,
        name: *const c_char,
    ) -> *mut LityxLlvmValue;
    fn lityx_llvm_store(m: *mut LityxLlvmModule, val: *mut LityxLlvmValue, ptr: *mut LityxLlvmValue);
    fn lityx_llvm_load(
        m: *mut LityxLlvmModule,
        ty: *mut LityxLlvmType,
        ptr: *mut LityxLlvmValue,
        name: *const c_char,
    ) -> *mut LityxLlvmValue;
    fn lityx_llvm_struct_gep(
        m: *mut LityxLlvmModule,
        struct_ty: *mut LityxLlvmType,
        ptr: *mut LityxLlvmValue,
        field_idx: u32,
        name: *const c_char,
    ) -> *mut LityxLlvmValue;
    fn lityx_llvm_array_gep(
        m: *mut LityxLlvmModule,
        array_ty: *mut LityxLlvmType,
        ptr: *mut LityxLlvmValue,
        idx: *mut LityxLlvmValue,
        name: *const c_char,
    ) -> *mut LityxLlvmValue;
    fn lityx_llvm_ptr_gep(
        m: *mut LityxLlvmModule,
        elem_ty: *mut LityxLlvmType,
        ptr: *mut LityxLlvmValue,
        idx: *mut LityxLlvmValue,
        name: *const c_char,
    ) -> *mut LityxLlvmValue;
    fn lityx_llvm_insert_value(
        m: *mut LityxLlvmModule,
        agg: *mut LityxLlvmValue,
        val: *mut LityxLlvmValue,
        idx: u32,
    ) -> *mut LityxLlvmValue;
    fn lityx_llvm_extract_value(
        m: *mut LityxLlvmModule,
        agg: *mut LityxLlvmValue,
        idx: u32,
        name: *const c_char,
    ) -> *mut LityxLlvmValue;

    fn lityx_llvm_binop_ex(
        m: *mut LityxLlvmModule,
        op: i32,
        lhs: *mut LityxLlvmValue,
        rhs: *mut LityxLlvmValue,
        is_float: bool,
        is_unsigned: bool,
    ) -> *mut LityxLlvmValue;
    fn lityx_llvm_unop(
        m: *mut LityxLlvmModule,
        op: i32,
        val: *mut LityxLlvmValue,
        is_float: bool,
    ) -> *mut LityxLlvmValue;
    fn lityx_llvm_cast(
        m: *mut LityxLlvmModule,
        val: *mut LityxLlvmValue,
        target_ty: *mut LityxLlvmType,
        src_is_signed: bool,
        dst_is_signed: bool,
    ) -> *mut LityxLlvmValue;
    fn lityx_llvm_select(
        m: *mut LityxLlvmModule,
        cond: *mut LityxLlvmValue,
        true_val: *mut LityxLlvmValue,
        false_val: *mut LityxLlvmValue,
        name: *const c_char,
    ) -> *mut LityxLlvmValue;
    fn lityx_llvm_call(
        m: *mut LityxLlvmModule,
        f: *mut LityxLlvmFunction,
        args: *mut *mut LityxLlvmValue,
        count: usize,
        name: *const c_char,
    ) -> *mut LityxLlvmValue;
    fn lityx_llvm_br(m: *mut LityxLlvmModule, dest: *mut LityxLlvmBlock);
    fn lityx_llvm_br_if_unterminated(m: *mut LityxLlvmModule, dest: *mut LityxLlvmBlock);
    fn lityx_llvm_cond_br(
        m: *mut LityxLlvmModule,
        cond: *mut LityxLlvmValue,
        then_bb: *mut LityxLlvmBlock,
        else_bb: *mut LityxLlvmBlock,
    );
    fn lityx_llvm_inline_asm(m: *mut LityxLlvmModule, asm_str: *const c_char, has_side_effects: bool);
    fn lityx_llvm_ret(m: *mut LityxLlvmModule, val: *mut LityxLlvmValue);
    fn lityx_llvm_ret_void(m: *mut LityxLlvmModule);
    fn lityx_llvm_optimize(m: *mut LityxLlvmModule, opt: OptLevel, err: *mut *mut c_char) -> bool;
    fn lityx_llvm_emit_ir_string(m: *mut LityxLlvmModule) -> *mut c_char;
    fn lityx_llvm_free_string(s: *mut c_char);
    fn lityx_llvm_emit_object(
        m: *mut LityxLlvmModule,
        path: *const c_char,
        opt: OptLevel,
        err: *mut *mut c_char,
    ) -> bool;
    fn lityx_llvm_emit_asm(
        m: *mut LityxLlvmModule,
        path: *const c_char,
        opt: OptLevel,
        err: *mut *mut c_char,
    ) -> bool;
    fn lityx_llvm_jit_run_main(
        m: *mut LityxLlvmModule,
        opt: OptLevel,
        err: *mut *mut c_char,
    ) -> i32;
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum CgType {
    Void,
    Bool,
    Int { bits: u32, signed: bool },
    Float { bits: u32 },
    Str,
    Ptr { inner: Box<CgType> },
    Struct(String),
    Array { inner: Box<CgType>, count: usize },
}

impl CgType {
    fn i8() -> Self { Self::Int { bits: 8, signed: true } }
    fn i16() -> Self { Self::Int { bits: 16, signed: true } }
    fn i32() -> Self { Self::Int { bits: 32, signed: true } }
    fn i64() -> Self { Self::Int { bits: 64, signed: true } }
    fn u8() -> Self { Self::Int { bits: 8, signed: false } }
    fn u16() -> Self { Self::Int { bits: 16, signed: false } }
    fn u32() -> Self { Self::Int { bits: 32, signed: false } }
    fn u64() -> Self { Self::Int { bits: 64, signed: false } }
    fn f32() -> Self { Self::Float { bits: 32 } }
    fn f64() -> Self { Self::Float { bits: 64 } }
    fn ptr_u8() -> Self { Self::Ptr { inner: Box::new(Self::u8()) } }

    fn is_float(&self) -> bool {
        matches!(self, Self::Float { .. })
    }

    fn is_signed(&self) -> bool {
        matches!(self, Self::Int { signed: true, .. })
    }

    fn is_unsigned(&self) -> bool {
        matches!(self, Self::Int { signed: false, .. })
    }

    fn is_int(&self) -> bool {
        matches!(self, Self::Int { .. })
    }
}

#[derive(Clone)]
struct LocalSlot {
    ptr: *mut LityxLlvmValue,
    llvm_ty: *mut LityxLlvmType,
    ty: CgType,
}

#[derive(Clone)]
struct FuncInfo {
    ptr: *mut LityxLlvmFunction,
    params: Vec<CgType>,
    default_exprs: Vec<Option<Expr>>,
    ret: CgType,
}

#[derive(Clone)]
struct StructLayout {
    llvm_ty: *mut LityxLlvmType,
    fields: Vec<(String, CgType)>,
    is_union: bool,
}

#[derive(Clone)]
struct LoopTarget {
    continue_bb: *mut LityxLlvmBlock,
    break_bb: *mut LityxLlvmBlock,
    defer_depth: usize,
}

pub struct LlvmCodegen {
    raw: *mut LityxLlvmModule,
    functions: HashMap<String, FuncInfo>,
    methods: HashMap<(String, String), FuncInfo>,
    locals: HashMap<String, LocalSlot>,
    structs: HashMap<String, StructLayout>,
    type_aliases: HashMap<String, CgType>,
    enum_variants: HashMap<String, i64>,
    consts: HashMap<String, (CgType, Expr)>,
    imports: HashMap<String, String>, // alias/leaf -> full module path (e.g., "io" -> "std.io")
    imported_symbols: HashMap<String, String>, // symbol -> full module path
    current_fn: Option<*mut LityxLlvmFunction>,
    current_ret_ty: CgType,
    loop_stack: Vec<LoopTarget>,
    defer_stack: Vec<Vec<Stmt>>,
    block_counter: usize,
}

impl LlvmCodegen {
    pub fn compile_module(module: &Module) -> Result<Self, String> {
        let name = module.package.path.join(".");
        let c_name = CString::new(name).map_err(|_| "Invalid module name".to_string())?;
        let raw = unsafe { lityx_llvm_module_create(c_name.as_ptr()) };

        let mut cg = Self {
            raw,
            functions: HashMap::new(),
            methods: HashMap::new(),
            locals: HashMap::new(),
            structs: HashMap::new(),
            type_aliases: HashMap::new(),
            enum_variants: HashMap::new(),
            consts: HashMap::new(),
            imports: HashMap::new(),
            imported_symbols: HashMap::new(),
            current_fn: None,
            current_ret_ty: CgType::Void,
            loop_stack: Vec::new(),
            defer_stack: Vec::new(),
            block_counter: 0,
        };
        cg.register_stdlib_types();
        cg.lower_module(module)?;
        Ok(cg)
    }

    fn next_id(&mut self) -> usize {
        self.block_counter += 1;
        self.block_counter
    }

    fn register_stdlib_types(&mut self) {
        unsafe {
            let u64_ty = lityx_llvm_ty_int(self.raw, 64);
            let u32_ty = lityx_llvm_ty_int(self.raw, 32);

            let mut instant_fields = [u64_ty];
            let instant_llvm = lityx_llvm_ty_struct(
                self.raw,
                c"std.time.Instant".as_ptr(),
                instant_fields.as_mut_ptr(),
                1,
                false,
            );
            self.structs.insert(
                "Instant".into(),
                StructLayout {
                    llvm_ty: instant_llvm,
                    fields: vec![("nanos".into(), CgType::u64())],
                    is_union: false,
                },
            );

            let mut canvas_fields = [u64_ty, u32_ty, u32_ty];
            let canvas_llvm = lityx_llvm_ty_struct(
                self.raw,
                c"std.gfx.Canvas".as_ptr(),
                canvas_fields.as_mut_ptr(),
                3,
                false,
            );
            self.structs.insert(
                "Canvas".into(),
                StructLayout {
                    llvm_ty: canvas_llvm,
                    fields: vec![
                        ("id".into(), CgType::u64()),
                        ("width".into(), CgType::u32()),
                        ("height".into(), CgType::u32()),
                    ],
                    is_union: false,
                },
            );

            let mut aimodel_fields = [u64_ty];
            let aimodel_llvm = lityx_llvm_ty_struct(
                self.raw,
                c"std.ai.AiModel".as_ptr(),
                aimodel_fields.as_mut_ptr(),
                1,
                false,
            );
            self.structs.insert(
                "AiModel".into(),
                StructLayout {
                    llvm_ty: aimodel_llvm,
                    fields: vec![("id".into(), CgType::u64())],
                    is_union: false,
                },
            );
        }
    }

    fn resolve_cg_type(&self, ty: &TypeExpr) -> CgType {
        match &ty.kind {
            TypeKind::Void => CgType::Void,
            TypeKind::Pointer { inner, .. } => CgType::Ptr {
                inner: Box::new(self.resolve_cg_type(inner)),
            },
            TypeKind::Array { size, inner } => CgType::Array {
                inner: Box::new(self.resolve_cg_type(inner)),
                count: *size,
            },
            TypeKind::Slice { inner } => {
                // Represented as { ptr, len } fat slice (or str-like struct)
                let _ = inner;
                CgType::Str
            }
            TypeKind::Named(n) => match n.as_str() {
                "i8" => CgType::i8(),
                "i16" => CgType::i16(),
                "i32" | "char" => CgType::i32(),
                "i64" | "isize" => CgType::i64(),
                "u8" | "byte" => CgType::u8(),
                "u16" => CgType::u16(),
                "u32" => CgType::u32(),
                "u64" | "usize" => CgType::u64(),
                "f32" => CgType::f32(),
                "f64" => CgType::f64(),
                "bool" => CgType::Bool,
                "str" => CgType::Str,
                other => {
                    if let Some(aliased) = self.type_aliases.get(other) {
                        aliased.clone()
                    } else if self.structs.contains_key(other) {
                        CgType::Struct(other.to_string())
                    } else {
                        CgType::i64()
                    }
                }
            },
        }
    }

    fn llvm_type_of(&self, ty: &CgType) -> *mut LityxLlvmType {
        unsafe {
            match ty {
                CgType::Void => lityx_llvm_ty_void(self.raw),
                CgType::Bool => lityx_llvm_ty_bool(self.raw),
                CgType::Int { bits, .. } => lityx_llvm_ty_int(self.raw, *bits),
                CgType::Float { bits: 32 } => lityx_llvm_ty_f32(self.raw),
                CgType::Float { .. } => lityx_llvm_ty_f64(self.raw),
                CgType::Str => lityx_llvm_ty_str(self.raw),
                CgType::Ptr { .. } => lityx_llvm_ty_ptr(self.raw),
                CgType::Struct(name) => self
                    .structs
                    .get(name)
                    .map(|s| s.llvm_ty)
                    .unwrap_or_else(|| lityx_llvm_ty_int(self.raw, 64)),
                CgType::Array { inner, count } => {
                    let elem = self.llvm_type_of(inner);
                    lityx_llvm_ty_array(self.raw, elem, *count as u64)
                }
            }
        }
    }

    fn get_or_declare_rt(
        &self,
        rt_name: &str,
        params: &[CgType],
        ret: &CgType,
    ) -> *mut LityxLlvmFunction {
        unsafe {
            let cname = CString::new(rt_name).unwrap();
            let existing = lityx_llvm_get_func(self.raw, cname.as_ptr());
            if !existing.is_null() {
                return existing;
            }
            let mut param_tys: Vec<*mut LityxLlvmType> =
                params.iter().map(|t| self.llvm_type_of(t)).collect();
            let ret_ty = self.llvm_type_of(ret);
            lityx_llvm_declare_func(
                self.raw,
                cname.as_ptr(),
                ret_ty,
                param_tys.as_mut_ptr(),
                param_tys.len(),
                true,
            )
        }
    }

    fn coerce_val(
        &self,
        val: *mut LityxLlvmValue,
        from: &CgType,
        to: &CgType,
    ) -> *mut LityxLlvmValue {
        if from == to || matches!(to, CgType::Void) {
            return val;
        }
        unsafe {
            let dst_ty = self.llvm_type_of(to);
            lityx_llvm_cast(self.raw, val, dst_ty, from.is_signed(), to.is_signed())
        }
    }

    fn lower_module(&mut self, module: &Module) -> Result<(), String> {
        for imp in &module.imports {
            let joined = imp.path.join(".");
            let ns = imp
                .alias
                .clone()
                .unwrap_or_else(|| imp.path.last().cloned().unwrap_or_default());
            let trimmed = joined.trim().to_ascii_lowercase();
            let stripped = trimmed
                .strip_prefix("std.")
                .or_else(|| trimmed.strip_prefix("std:"))
                .unwrap_or(&trimmed);
            let is_pack = matches!(
                stripped,
                "aimath"
                    | "ailang"
                    | "aiscience"
                    | "aicode"
                    | "ailogic"
                    | "aiturkce"
                    | "aihistory"
                    | "aigeo"
                    | "aicompute"
                    | "aihealth"
                    | "aiecon"
                    | "aichat"
                    | "aiall"
            );
            if is_pack {
                let canonical = stripped.to_string();
                self.consts.insert(
                    ns.clone(),
                    (
                        CgType::Str,
                        Expr {
                            kind: ExprKind::Str(canonical),
                            span: imp.span,
                        },
                    ),
                );
                if !self.imports.contains_key("trainer") {
                    self.imports.insert("trainer".to_string(), "std.trainer".to_string());
                }
            } else if joined == "trainer" || joined == "std.trainer" {
                self.imports.insert(ns, "std.trainer".to_string());
            } else {
                self.imports.insert(ns, joined.clone());
                if joined == "std.ai" && !self.imports.contains_key("trainer") {
                    self.imports.insert("trainer".to_string(), "std.trainer".to_string());
                }
                if let Some(syms) = &imp.symbols {
                    for sym in syms {
                        self.imported_symbols.insert(sym.clone(), joined.clone());
                    }
                }
            }
        }

        // Pass 0: Type aliases, structs, unions, enums, consts
        for item in &module.items {
            match item {
                TopLevelItem::TypeAlias(ta) => {
                    let resolved = self.resolve_cg_type(&ta.target);
                    self.type_aliases.insert(ta.name.clone(), resolved);
                }
                TopLevelItem::Struct(s) => {
                    let is_packed = s.attributes.iter().any(|a| a.name == "packed");
                    let fields: Vec<(String, CgType)> = s
                        .fields
                        .iter()
                        .map(|f| (f.name.clone(), self.resolve_cg_type(&f.ty)))
                        .collect();
                    let mut field_llvm: Vec<*mut LityxLlvmType> =
                        fields.iter().map(|(_, t)| self.llvm_type_of(t)).collect();
                    let cname = CString::new(s.name.as_str()).unwrap();
                    let llvm_ty = unsafe {
                        lityx_llvm_ty_struct(
                            self.raw,
                            cname.as_ptr(),
                            field_llvm.as_mut_ptr(),
                            field_llvm.len(),
                            is_packed,
                        )
                    };
                    self.structs.insert(
                        s.name.clone(),
                        StructLayout {
                            llvm_ty,
                            fields,
                            is_union: false,
                        },
                    );
                }
                TopLevelItem::Union(u) => {
                    let fields: Vec<(String, CgType)> = u
                        .fields
                        .iter()
                        .map(|f| (f.name.clone(), self.resolve_cg_type(&f.ty)))
                        .collect();
                    let mut max_bytes = 1u64;
                    unsafe {
                        for (_, ft) in &fields {
                            let sz = lityx_llvm_sizeof(self.raw, self.llvm_type_of(ft));
                            if sz > max_bytes {
                                max_bytes = sz;
                            }
                        }
                        let byte_ty = lityx_llvm_ty_int(self.raw, 8);
                        let storage_ty = lityx_llvm_ty_array(self.raw, byte_ty, max_bytes);
                        let mut union_fields = [storage_ty];
                        let cname = CString::new(u.name.as_str()).unwrap();
                        let llvm_ty = lityx_llvm_ty_struct(
                            self.raw,
                            cname.as_ptr(),
                            union_fields.as_mut_ptr(),
                            1,
                            true,
                        );
                        self.structs.insert(
                            u.name.clone(),
                            StructLayout {
                                llvm_ty,
                                fields,
                                is_union: true,
                            },
                        );
                    }
                }
                TopLevelItem::Enum(e) => {
                    for (idx, v) in e.variants.iter().enumerate() {
                        self.enum_variants
                            .insert(format!("{}::{}", e.name, v.name), idx as i64);
                    }
                    self.type_aliases.insert(e.name.clone(), CgType::i64());
                }
                TopLevelItem::Const(c) => {
                    let ty = self.resolve_cg_type(&c.ty);
                    self.consts.insert(c.name.clone(), (ty, c.value.clone()));
                }
                _ => {}
            }
        }

        let mut top_level_stmts = Vec::new();
        let mut has_explicit_main = false;

        // Pass 1: declare all functions, externs, and impl methods
        for item in &module.items {
            match item {
                TopLevelItem::Function(f) => {
                    if f.name == "main" {
                        has_explicit_main = true;
                    }
                    self.declare_function(f, &f.name.clone(), None);
                }
                TopLevelItem::ExternFunc(ef) => self.declare_extern(ef),
                TopLevelItem::Impl(imp) => {
                    for m in &imp.methods {
                        let llvm_name = format!("{}__{}", imp.target_name, m.name);
                        self.declare_function(
                            m,
                            &llvm_name,
                            Some((imp.target_name.clone(), m.name.clone())),
                        );
                    }
                }
                _ => {}
            }
        }

        // Pass 2: emit function & method bodies & collect top-level statements
        for item in &module.items {
            match item {
                TopLevelItem::Function(f) => self.emit_function(f, &f.name)?,
                TopLevelItem::Impl(imp) => {
                    for m in &imp.methods {
                        let llvm_name = format!("{}__{}", imp.target_name, m.name);
                        self.emit_function(m, &llvm_name)?;
                    }
                }
                TopLevelItem::Stmt(s) => top_level_stmts.push(s.clone()),
                _ => {}
            }
        }

        // Synthesize native `main() -> i32` when top-level executable statements exist
        if !has_explicit_main {
            unsafe {
                let i32_ty = lityx_llvm_ty_int(self.raw, 32);
                let main_fn = lityx_llvm_declare_func(
                    self.raw,
                    c"main".as_ptr(),
                    i32_ty,
                    std::ptr::null_mut(),
                    0,
                    false,
                );
                let entry = lityx_llvm_append_block(self.raw, main_fn, c"entry".as_ptr());
                lityx_llvm_position_at_end(self.raw, entry);
                self.locals.clear();
                self.current_fn = Some(main_fn);
                self.current_ret_ty = CgType::i32();
                self.defer_stack.clear();
                self.defer_stack.push(Vec::new());
                self.loop_stack.clear();

                for s in &top_level_stmts {
                    if lityx_llvm_block_has_terminator(self.raw) {
                        break;
                    }
                    self.emit_stmt(main_fn, s)?;
                }
                self.emit_scope_defers(main_fn)?;
                if !lityx_llvm_block_has_terminator(self.raw) {
                    lityx_llvm_ret(self.raw, lityx_llvm_const_i32(self.raw, 0));
                }
                self.defer_stack.pop();
                self.current_fn = None;
            }
        }

        Ok(())
    }

    fn declare_function(
        &mut self,
        f: &FunctionDecl,
        llvm_name: &str,
        method_key: Option<(String, String)>,
    ) {
        unsafe {
            let params: Vec<CgType> = f.params.iter().map(|p| self.resolve_cg_type(&p.ty)).collect();
            let mut param_tys: Vec<*mut LityxLlvmType> =
                params.iter().map(|t| self.llvm_type_of(t)).collect();
            let ret = f
                .return_type
                .as_ref()
                .map(|t| self.resolve_cg_type(t))
                .unwrap_or(CgType::Void);
            let ret_ty = self.llvm_type_of(&ret);
            let cname = CString::new(llvm_name).unwrap();
            let fn_ptr = lityx_llvm_declare_func(
                self.raw,
                cname.as_ptr(),
                ret_ty,
                param_tys.as_mut_ptr(),
                param_tys.len(),
                false,
            );
            for attr in &f.attributes {
                if attr.name == "section" {
                    if let Some(sec) = &attr.arg {
                        if let Ok(csec) = CString::new(sec.as_str()) {
                            lityx_llvm_set_section(fn_ptr, csec.as_ptr());
                        }
                    }
                }
            }
            let default_exprs: Vec<Option<Expr>> =
                f.params.iter().map(|p| p.default_expr.clone()).collect();
            let info = FuncInfo {
                ptr: fn_ptr,
                params,
                default_exprs,
                ret,
            };
            self.functions.insert(llvm_name.to_string(), info.clone());
            if let Some((ty_name, m_name)) = method_key {
                self.functions.insert(format!("{}::{}", ty_name, m_name), info.clone());
                self.methods.insert((ty_name, m_name), info);
            }
        }
    }

    fn declare_extern(&mut self, ef: &ExternFuncDecl) {
        unsafe {
            let params: Vec<CgType> = ef.params.iter().map(|p| self.resolve_cg_type(&p.ty)).collect();
            let mut param_tys: Vec<*mut LityxLlvmType> =
                params.iter().map(|t| self.llvm_type_of(t)).collect();
            let ret = ef
                .return_type
                .as_ref()
                .map(|t| self.resolve_cg_type(t))
                .unwrap_or(CgType::Void);
            let ret_ty = self.llvm_type_of(&ret);
            let cname = CString::new(ef.name.as_str()).unwrap();
            let fn_ptr = lityx_llvm_declare_func(
                self.raw,
                cname.as_ptr(),
                ret_ty,
                param_tys.as_mut_ptr(),
                param_tys.len(),
                true,
            );
            let default_exprs = vec![None; params.len()];
            self.functions.insert(
                ef.name.clone(),
                FuncInfo {
                    ptr: fn_ptr,
                    params,
                    default_exprs,
                    ret,
                },
            );
        }
    }

    fn emit_function(&mut self, f: &FunctionDecl, llvm_name: &str) -> Result<(), String> {
        let info = self.functions[llvm_name].clone();
        let fn_ptr = info.ptr;
        unsafe {
            let entry = lityx_llvm_append_block(self.raw, fn_ptr, c"entry".as_ptr());
            lityx_llvm_position_at_end(self.raw, entry);
            self.locals.clear();
            self.current_fn = Some(fn_ptr);
            self.current_ret_ty = info.ret.clone();
            self.defer_stack.clear();
            self.defer_stack.push(Vec::new());
            self.loop_stack.clear();

            for (i, p) in f.params.iter().enumerate() {
                let ty = info.params[i].clone();
                let llvm_ty = self.llvm_type_of(&ty);
                let cname = CString::new(p.name.as_str()).unwrap();
                let slot = lityx_llvm_alloca_entry(self.raw, fn_ptr, llvm_ty, cname.as_ptr());
                let arg = lityx_llvm_func_param(fn_ptr, i);
                lityx_llvm_store(self.raw, arg, slot);
                self.locals.insert(
                    p.name.clone(),
                    LocalSlot {
                        ptr: slot,
                        llvm_ty,
                        ty,
                    },
                );
            }

            for s in &f.body.stmts {
                if lityx_llvm_block_has_terminator(self.raw) {
                    break;
                }
                self.emit_stmt(fn_ptr, s)?;
            }

            if !lityx_llvm_block_has_terminator(self.raw) {
                self.emit_scope_defers(fn_ptr)?;
                if !lityx_llvm_block_has_terminator(self.raw) {
                    if matches!(info.ret, CgType::Void) {
                        lityx_llvm_ret_void(self.raw);
                    } else {
                        let zero = lityx_llvm_const_null(self.llvm_type_of(&info.ret));
                        lityx_llvm_ret(self.raw, zero);
                    }
                }
            }

            self.defer_stack.pop();
            self.current_fn = None;
        }
        Ok(())
    }

    fn emit_defers_from_depth(
        &mut self,
        fn_ptr: *mut LityxLlvmFunction,
        target_depth: usize,
    ) -> Result<(), String> {
        let len = self.defer_stack.len();
        for d in (target_depth..len).rev() {
            let stmts = self.defer_stack[d].clone();
            for s in stmts.iter().rev() {
                self.emit_stmt(fn_ptr, s)?;
            }
        }
        Ok(())
    }

    fn emit_scope_defers(&mut self, fn_ptr: *mut LityxLlvmFunction) -> Result<(), String> {
        if let Some(top) = self.defer_stack.last().cloned() {
            for s in top.iter().rev() {
                self.emit_stmt(fn_ptr, s)?;
            }
        }
        Ok(())
    }

    fn emit_block_stmts(&mut self, fn_ptr: *mut LityxLlvmFunction, block: &Block) -> Result<(), String> {
        self.defer_stack.push(Vec::new());
        unsafe {
            for s in &block.stmts {
                if lityx_llvm_block_has_terminator(self.raw) {
                    break;
                }
                self.emit_stmt(fn_ptr, s)?;
            }
            if !lityx_llvm_block_has_terminator(self.raw) {
                self.emit_scope_defers(fn_ptr)?;
            }
        }
        self.defer_stack.pop();
        Ok(())
    }

    fn emit_stmt(&mut self, fn_ptr: *mut LityxLlvmFunction, stmt: &Stmt) -> Result<(), String> {
        unsafe {
            if lityx_llvm_block_has_terminator(self.raw) {
                return Ok(());
            }
            match &stmt.kind {
                StmtKind::Let { name, ty, init, .. } => {
                    let (mut val, val_ty) = self.emit_expr(init)?;
                    let target_ty = ty.as_ref().map(|t| self.resolve_cg_type(t)).unwrap_or_else(|| val_ty.clone());
                    val = self.coerce_val(val, &val_ty, &target_ty);
                    let llvm_ty = self.llvm_type_of(&target_ty);
                    let cname = CString::new(name.as_str()).unwrap();
                    let slot = lityx_llvm_alloca_entry(self.raw, fn_ptr, llvm_ty, cname.as_ptr());
                    lityx_llvm_store(self.raw, val, slot);
                    self.locals.insert(
                        name.clone(),
                        LocalSlot {
                            ptr: slot,
                            llvm_ty,
                            ty: target_ty,
                        },
                    );
                }
                StmtKind::LetTuple { .. } => {
                    return Err("Tuple destructuring requires JIT/VM runtime mode".to_string());
                }
                StmtKind::Assign { target, op, value } => {
                    let (ptr, target_ty) = self.emit_lvalue_ptr(target)?;
                    let (rhs_raw, rhs_ty) = self.emit_expr(value)?;
                    let rhs = self.coerce_val(rhs_raw, &rhs_ty, &target_ty);
                    let final_val = if *op == AssignOp::Assign {
                        rhs
                    } else {
                        let cur = lityx_llvm_load(self.raw, self.llvm_type_of(&target_ty), ptr, c"cur".as_ptr());
                        let bin_code = match op {
                            AssignOp::AddAssign => 0,
                            AssignOp::SubAssign => 1,
                            AssignOp::MulAssign => 2,
                            AssignOp::DivAssign => 3,
                            AssignOp::ModAssign => 4,
                            AssignOp::BitAndAssign => 11,
                            AssignOp::BitOrAssign => 12,
                            AssignOp::BitXorAssign => 13,
                            AssignOp::ShlAssign => 14,
                            AssignOp::ShrAssign => 15,
                            AssignOp::Assign => unreachable!(),
                        };
                        lityx_llvm_binop_ex(
                            self.raw,
                            bin_code,
                            cur,
                            rhs,
                            target_ty.is_float(),
                            target_ty.is_unsigned(),
                        )
                    };
                    lityx_llvm_store(self.raw, final_val, ptr);
                }
                StmtKind::Expr(e) => {
                    self.emit_expr(e)?;
                }
                StmtKind::Return(val) => {
                    if let Some(v) = val {
                        let (rv, rt) = self.emit_expr(v)?;
                        let expected_ret = self.current_ret_ty.clone();
                        let coerced = self.coerce_val(rv, &rt, &expected_ret);
                        self.emit_defers_from_depth(fn_ptr, 0)?;
                        if !lityx_llvm_block_has_terminator(self.raw) {
                            lityx_llvm_ret(self.raw, coerced);
                        }
                    } else {
                        self.emit_defers_from_depth(fn_ptr, 0)?;
                        if !lityx_llvm_block_has_terminator(self.raw) {
                            lityx_llvm_ret_void(self.raw);
                        }
                    }
                }
                StmtKind::If {
                    cond,
                    then_block,
                    else_block,
                } => {
                    let (cond_raw, cond_ty) = self.emit_expr(cond)?;
                    let cond_val = self.coerce_val(cond_raw, &cond_ty, &CgType::Bool);
                    let id = self.next_id();
                    let then_name = CString::new(format!("if.then.{}", id)).unwrap();
                    let else_name = CString::new(format!("if.else.{}", id)).unwrap();
                    let merge_name = CString::new(format!("if.merge.{}", id)).unwrap();
                    let then_bb = lityx_llvm_append_block(self.raw, fn_ptr, then_name.as_ptr());
                    let else_bb = lityx_llvm_append_block(self.raw, fn_ptr, else_name.as_ptr());
                    let merge_bb = lityx_llvm_append_block(self.raw, fn_ptr, merge_name.as_ptr());
                    lityx_llvm_cond_br(self.raw, cond_val, then_bb, else_bb);

                    lityx_llvm_position_at_end(self.raw, then_bb);
                    self.emit_block_stmts(fn_ptr, then_block)?;
                    lityx_llvm_br_if_unterminated(self.raw, merge_bb);

                    lityx_llvm_position_at_end(self.raw, else_bb);
                    if let Some(eb) = else_block {
                        self.emit_block_stmts(fn_ptr, eb)?;
                    }
                    lityx_llvm_br_if_unterminated(self.raw, merge_bb);

                    lityx_llvm_position_at_end(self.raw, merge_bb);
                }
                StmtKind::While { cond, body } => {
                    let id = self.next_id();
                    let cond_name = CString::new(format!("while.cond.{}", id)).unwrap();
                    let body_name = CString::new(format!("while.body.{}", id)).unwrap();
                    let exit_name = CString::new(format!("while.exit.{}", id)).unwrap();
                    let cond_bb = lityx_llvm_append_block(self.raw, fn_ptr, cond_name.as_ptr());
                    let body_bb = lityx_llvm_append_block(self.raw, fn_ptr, body_name.as_ptr());
                    let exit_bb = lityx_llvm_append_block(self.raw, fn_ptr, exit_name.as_ptr());
                    lityx_llvm_br(self.raw, cond_bb);

                    lityx_llvm_position_at_end(self.raw, cond_bb);
                    let (c_raw, c_ty) = self.emit_expr(cond)?;
                    let c_val = self.coerce_val(c_raw, &c_ty, &CgType::Bool);
                    lityx_llvm_cond_br(self.raw, c_val, body_bb, exit_bb);

                    lityx_llvm_position_at_end(self.raw, body_bb);
                    self.loop_stack.push(LoopTarget {
                        continue_bb: cond_bb,
                        break_bb: exit_bb,
                        defer_depth: self.defer_stack.len(),
                    });
                    self.emit_block_stmts(fn_ptr, body)?;
                    self.loop_stack.pop();
                    lityx_llvm_br_if_unterminated(self.raw, cond_bb);

                    lityx_llvm_position_at_end(self.raw, exit_bb);
                }
                StmtKind::For {
                    index_name,
                    var_name,
                    iterable,
                    body,
                } => {
                    let id = self.next_id();
                    let cond_name = CString::new(format!("for.cond.{}", id)).unwrap();
                    let body_name = CString::new(format!("for.body.{}", id)).unwrap();
                    let step_name = CString::new(format!("for.step.{}", id)).unwrap();
                    let exit_name = CString::new(format!("for.exit.{}", id)).unwrap();

                    if let ExprKind::Range {
                        start,
                        end,
                        inclusive,
                    } = &iterable.kind
                    {
                        let (s_raw, s_ty) = self.emit_expr(start)?;
                        let (e_raw, e_ty) = self.emit_expr(end)?;
                        let s_val = self.coerce_val(s_raw, &s_ty, &CgType::i64());
                        let e_val = self.coerce_val(e_raw, &e_ty, &CgType::i64());

                        let i64_ty = lityx_llvm_ty_int(self.raw, 64);
                        let cname = CString::new(var_name.as_str()).unwrap();
                        let loop_slot = lityx_llvm_alloca_entry(self.raw, fn_ptr, i64_ty, cname.as_ptr());
                        lityx_llvm_store(self.raw, s_val, loop_slot);
                        let prev_local = self.locals.insert(
                            var_name.clone(),
                            LocalSlot {
                                ptr: loop_slot,
                                llvm_ty: i64_ty,
                                ty: CgType::i64(),
                            },
                        );

                        let idx_info = if let Some(idx_n) = index_name {
                            let icname = CString::new(idx_n.as_str()).unwrap();
                            let islot = lityx_llvm_alloca_entry(self.raw, fn_ptr, i64_ty, icname.as_ptr());
                            lityx_llvm_store(self.raw, lityx_llvm_const_i64(self.raw, 0), islot);
                            let prev_i = self.locals.insert(
                                idx_n.clone(),
                                LocalSlot {
                                    ptr: islot,
                                    llvm_ty: i64_ty,
                                    ty: CgType::i64(),
                                },
                            );
                            Some((idx_n.clone(), islot, prev_i))
                        } else {
                            None
                        };

                        let cond_bb = lityx_llvm_append_block(self.raw, fn_ptr, cond_name.as_ptr());
                        let body_bb = lityx_llvm_append_block(self.raw, fn_ptr, body_name.as_ptr());
                        let step_bb = lityx_llvm_append_block(self.raw, fn_ptr, step_name.as_ptr());
                        let exit_bb = lityx_llvm_append_block(self.raw, fn_ptr, exit_name.as_ptr());
                        lityx_llvm_br(self.raw, cond_bb);

                        lityx_llvm_position_at_end(self.raw, cond_bb);
                        let cur = lityx_llvm_load(self.raw, i64_ty, loop_slot, cname.as_ptr());
                        let cmp_op = if *inclusive { 8 } else { 7 }; // SLE : SLT
                        let cond_val = lityx_llvm_binop_ex(self.raw, cmp_op, cur, e_val, false, false);
                        lityx_llvm_cond_br(self.raw, cond_val, body_bb, exit_bb);

                        lityx_llvm_position_at_end(self.raw, body_bb);
                        self.loop_stack.push(LoopTarget {
                            continue_bb: step_bb,
                            break_bb: exit_bb,
                            defer_depth: self.defer_stack.len(),
                        });
                        self.emit_block_stmts(fn_ptr, body)?;
                        self.loop_stack.pop();
                        lityx_llvm_br_if_unterminated(self.raw, step_bb);

                        lityx_llvm_position_at_end(self.raw, step_bb);
                        let cur_step = lityx_llvm_load(self.raw, i64_ty, loop_slot, c"step".as_ptr());
                        let next_val = lityx_llvm_binop_ex(
                            self.raw,
                            0,
                            cur_step,
                            lityx_llvm_const_i64(self.raw, 1),
                            false,
                            false,
                        );
                        lityx_llvm_store(self.raw, next_val, loop_slot);
                        if let Some((_, islot, _)) = &idx_info {
                            let cur_i = lityx_llvm_load(self.raw, i64_ty, *islot, c"istep".as_ptr());
                            let next_i = lityx_llvm_binop_ex(
                                self.raw,
                                0,
                                cur_i,
                                lityx_llvm_const_i64(self.raw, 1),
                                false,
                                false,
                            );
                            lityx_llvm_store(self.raw, next_i, *islot);
                        }
                        lityx_llvm_br(self.raw, cond_bb);

                        lityx_llvm_position_at_end(self.raw, exit_bb);
                        if let Some((idx_n, _, prev_i)) = idx_info {
                            if let Some(old) = prev_i {
                                self.locals.insert(idx_n, old);
                            } else {
                                self.locals.remove(&idx_n);
                            }
                        }
                        if let Some(old) = prev_local {
                            self.locals.insert(var_name.clone(), old);
                        } else {
                            self.locals.remove(var_name);
                        }
                    } else {
                        let (arr_val, arr_ty) = self.emit_expr(iterable)?;
                        if let CgType::Array { inner, count } = arr_ty {
                            let arr_llvm = self.llvm_type_of(&CgType::Array {
                                inner: inner.clone(),
                                count,
                            });
                            let arr_ptr = lityx_llvm_alloca_entry(self.raw, fn_ptr, arr_llvm, c"for.arr".as_ptr());
                            lityx_llvm_store(self.raw, arr_val, arr_ptr);

                            let i64_ty = lityx_llvm_ty_int(self.raw, 64);
                            let idx_slot = lityx_llvm_alloca_entry(self.raw, fn_ptr, i64_ty, c"for.idx".as_ptr());
                            lityx_llvm_store(self.raw, lityx_llvm_const_i64(self.raw, 0), idx_slot);

                            let prev_idx_local = index_name.as_ref().map(|idx_n| {
                                let prev_i = self.locals.insert(
                                    idx_n.clone(),
                                    LocalSlot {
                                        ptr: idx_slot,
                                        llvm_ty: i64_ty,
                                        ty: CgType::i64(),
                                    },
                                );
                                (idx_n.clone(), prev_i)
                            });

                            let elem_llvm = self.llvm_type_of(&inner);
                            let cname = CString::new(var_name.as_str()).unwrap();
                            let var_slot = lityx_llvm_alloca_entry(self.raw, fn_ptr, elem_llvm, cname.as_ptr());
                            let prev_local = self.locals.insert(
                                var_name.clone(),
                                LocalSlot {
                                    ptr: var_slot,
                                    llvm_ty: elem_llvm,
                                    ty: *inner,
                                },
                            );

                            let cond_bb = lityx_llvm_append_block(self.raw, fn_ptr, cond_name.as_ptr());
                            let body_bb = lityx_llvm_append_block(self.raw, fn_ptr, body_name.as_ptr());
                            let step_bb = lityx_llvm_append_block(self.raw, fn_ptr, step_name.as_ptr());
                            let exit_bb = lityx_llvm_append_block(self.raw, fn_ptr, exit_name.as_ptr());
                            lityx_llvm_br(self.raw, cond_bb);

                            lityx_llvm_position_at_end(self.raw, cond_bb);
                            let cur_idx = lityx_llvm_load(self.raw, i64_ty, idx_slot, c"idx".as_ptr());
                            let cond_val = lityx_llvm_binop_ex(
                                self.raw,
                                7,
                                cur_idx,
                                lityx_llvm_const_i64(self.raw, count as i64),
                                false,
                                false,
                            );
                            lityx_llvm_cond_br(self.raw, cond_val, body_bb, exit_bb);

                            lityx_llvm_position_at_end(self.raw, body_bb);
                            let e_ptr = lityx_llvm_array_gep(self.raw, arr_llvm, arr_ptr, cur_idx, c"elem".as_ptr());
                            let e_val = lityx_llvm_load(self.raw, elem_llvm, e_ptr, cname.as_ptr());
                            lityx_llvm_store(self.raw, e_val, var_slot);
                            self.loop_stack.push(LoopTarget {
                                continue_bb: step_bb,
                                break_bb: exit_bb,
                                defer_depth: self.defer_stack.len(),
                            });
                            self.emit_block_stmts(fn_ptr, body)?;
                            self.loop_stack.pop();
                            lityx_llvm_br_if_unterminated(self.raw, step_bb);

                            lityx_llvm_position_at_end(self.raw, step_bb);
                            let ci = lityx_llvm_load(self.raw, i64_ty, idx_slot, c"idx".as_ptr());
                            let ni = lityx_llvm_binop_ex(
                                self.raw,
                                0,
                                ci,
                                lityx_llvm_const_i64(self.raw, 1),
                                false,
                                false,
                            );
                            lityx_llvm_store(self.raw, ni, idx_slot);
                            lityx_llvm_br(self.raw, cond_bb);

                            lityx_llvm_position_at_end(self.raw, exit_bb);
                            if let Some((idx_n, prev_i)) = prev_idx_local {
                                if let Some(old) = prev_i {
                                    self.locals.insert(idx_n, old);
                                } else {
                                    self.locals.remove(&idx_n);
                                }
                            }
                            if let Some(old) = prev_local {
                                self.locals.insert(var_name.clone(), old);
                            } else {
                                self.locals.remove(var_name);
                            }
                        }
                    }
                }
                StmtKind::Loop { body } => {
                    let id = self.next_id();
                    let body_name = CString::new(format!("loop.body.{}", id)).unwrap();
                    let exit_name = CString::new(format!("loop.exit.{}", id)).unwrap();
                    let body_bb = lityx_llvm_append_block(self.raw, fn_ptr, body_name.as_ptr());
                    let exit_bb = lityx_llvm_append_block(self.raw, fn_ptr, exit_name.as_ptr());
                    lityx_llvm_br(self.raw, body_bb);

                    lityx_llvm_position_at_end(self.raw, body_bb);
                    self.loop_stack.push(LoopTarget {
                        continue_bb: body_bb,
                        break_bb: exit_bb,
                        defer_depth: self.defer_stack.len(),
                    });
                    self.emit_block_stmts(fn_ptr, body)?;
                    self.loop_stack.pop();
                    lityx_llvm_br_if_unterminated(self.raw, body_bb);

                    lityx_llvm_position_at_end(self.raw, exit_bb);
                }
                StmtKind::Break => {
                    if let Some(target) = self.loop_stack.last().cloned() {
                        self.emit_defers_from_depth(fn_ptr, target.defer_depth)?;
                        lityx_llvm_br_if_unterminated(self.raw, target.break_bb);
                    }
                }
                StmtKind::Continue => {
                    if let Some(target) = self.loop_stack.last().cloned() {
                        self.emit_defers_from_depth(fn_ptr, target.defer_depth)?;
                        lityx_llvm_br_if_unterminated(self.raw, target.continue_bb);
                    }
                }
                StmtKind::Match { scrutinee, arms } => {
                    let (scr_val, scr_ty) = self.emit_expr(scrutinee)?;
                    let id = self.next_id();
                    let merge_name = CString::new(format!("match.end.{}", id)).unwrap();
                    let merge_bb = lityx_llvm_append_block(self.raw, fn_ptr, merge_name.as_ptr());

                    for (idx, arm) in arms.iter().enumerate() {
                        if let Some(pat) = &arm.pattern {
                            let (pv_raw, pv_ty) = self.emit_expr(pat)?;
                            let pv = self.coerce_val(pv_raw, &pv_ty, &scr_ty);
                            let eq = lityx_llvm_binop_ex(
                                self.raw,
                                5,
                                scr_val,
                                pv,
                                scr_ty.is_float(),
                                scr_ty.is_unsigned(),
                            );
                            let then_name = CString::new(format!("match.arm.{}.{}", id, idx)).unwrap();
                            let next_name = CString::new(format!("match.next.{}.{}", id, idx)).unwrap();
                            let then_bb = lityx_llvm_append_block(self.raw, fn_ptr, then_name.as_ptr());
                            let next_bb = lityx_llvm_append_block(self.raw, fn_ptr, next_name.as_ptr());
                            lityx_llvm_cond_br(self.raw, eq, then_bb, next_bb);

                            lityx_llvm_position_at_end(self.raw, then_bb);
                            self.emit_stmt(fn_ptr, &arm.body)?;
                            lityx_llvm_br_if_unterminated(self.raw, merge_bb);

                            lityx_llvm_position_at_end(self.raw, next_bb);
                        } else {
                            self.emit_stmt(fn_ptr, &arm.body)?;
                            lityx_llvm_br_if_unterminated(self.raw, merge_bb);
                        }
                    }
                    lityx_llvm_br_if_unterminated(self.raw, merge_bb);
                    lityx_llvm_position_at_end(self.raw, merge_bb);
                }
                StmtKind::Defer(inner) => {
                    if let Some(scope) = self.defer_stack.last_mut() {
                        scope.push((**inner).clone());
                    }
                }
                StmtKind::Block(block) | StmtKind::Unsafe(block) => {
                    self.emit_block_stmts(fn_ptr, block)?;
                }
                StmtKind::InlineAsm {
                    volatile,
                    instructions,
                } => {
                    let joined = instructions.join("\n");
                    let c_asm = CString::new(joined).unwrap();
                    lityx_llvm_inline_asm(self.raw, c_asm.as_ptr(), *volatile);
                }
            }
        }
        Ok(())
    }

    fn emit_lvalue_ptr(&mut self, expr: &Expr) -> Result<(*mut LityxLlvmValue, CgType), String> {
        unsafe {
            match &expr.kind {
                ExprKind::Ident(name) => {
                    let slot = self
                        .locals
                        .get(name)
                        .ok_or_else(|| format!("Unknown variable '{}' during codegen", name))?;
                    Ok((slot.ptr, slot.ty.clone()))
                }
                ExprKind::SelfExpr => {
                    let slot = self
                        .locals
                        .get("self")
                        .ok_or_else(|| "Unknown 'self' during codegen".to_string())?;
                    Ok((slot.ptr, slot.ty.clone()))
                }
                ExprKind::Unary {
                    op: UnaryOp::Deref,
                    operand,
                } => {
                    let (ptr_val, ptr_ty) = self.emit_expr(operand)?;
                    match ptr_ty {
                        CgType::Ptr { inner } => Ok((ptr_val, *inner)),
                        other => Ok((ptr_val, other)),
                    }
                }
                ExprKind::Field { object, field } => {
                    let (mut base_ptr, mut base_ty) = self.emit_lvalue_ptr(object)?;
                    if let CgType::Ptr { inner } = base_ty {
                        let ptr_llvm = self.llvm_type_of(&CgType::Ptr { inner: inner.clone() });
                        base_ptr = lityx_llvm_load(self.raw, ptr_llvm, base_ptr, c"autoderef".as_ptr());
                        base_ty = *inner;
                    }
                    if let CgType::Struct(struct_name) = base_ty {
                        let layout = self
                            .structs
                            .get(&struct_name)
                            .cloned()
                            .ok_or_else(|| format!("Unknown struct '{}' for field '{}'", struct_name, field))?;
                        let (idx, (_, fty)) = layout
                            .fields
                            .iter()
                            .enumerate()
                            .find(|(_, (n, _))| n == field)
                            .ok_or_else(|| format!("Unknown field '{}.{}'", struct_name, field))?;
                        if layout.is_union {
                            Ok((base_ptr, fty.clone()))
                        } else {
                            let cname = CString::new(field.as_str()).unwrap();
                            let fptr = lityx_llvm_struct_gep(
                                self.raw,
                                layout.llvm_ty,
                                base_ptr,
                                idx as u32,
                                cname.as_ptr(),
                            );
                            Ok((fptr, fty.clone()))
                        }
                    } else if matches!(base_ty, CgType::Str) {
                        let str_llvm = self.llvm_type_of(&CgType::Str);
                        match field.as_str() {
                            "ptr" => Ok((
                                lityx_llvm_struct_gep(self.raw, str_llvm, base_ptr, 0, c"str.ptr".as_ptr()),
                                CgType::ptr_u8(),
                            )),
                            "len" => Ok((
                                lityx_llvm_struct_gep(self.raw, str_llvm, base_ptr, 1, c"str.len".as_ptr()),
                                CgType::u64(),
                            )),
                            _ => Err(format!("Unknown field 'str.{}'", field)),
                        }
                    } else {
                        Err(format!("Field access '.{}' on non-struct type", field))
                    }
                }
                ExprKind::Index { object, index } => {
                    let (idx_raw, idx_ty) = self.emit_expr(index)?;
                    let idx_val = self.coerce_val(idx_raw, &idx_ty, &CgType::i64());
                    let (obj_ptr, obj_ty) = self.emit_lvalue_ptr(object)?;
                    match obj_ty {
                        CgType::Array { inner, count } => {
                            let arr_llvm = self.llvm_type_of(&CgType::Array {
                                inner: inner.clone(),
                                count,
                            });
                            let eptr = lityx_llvm_array_gep(
                                self.raw,
                                arr_llvm,
                                obj_ptr,
                                idx_val,
                                c"arr.elem".as_ptr(),
                            );
                            Ok((eptr, *inner))
                        }
                        CgType::Ptr { inner } => {
                            let ptr_llvm = self.llvm_type_of(&CgType::Ptr { inner: inner.clone() });
                            let loaded_ptr = lityx_llvm_load(self.raw, ptr_llvm, obj_ptr, c"ptr.base".as_ptr());
                            let elem_llvm = self.llvm_type_of(&inner);
                            let eptr = lityx_llvm_ptr_gep(
                                self.raw,
                                elem_llvm,
                                loaded_ptr,
                                idx_val,
                                c"ptr.elem".as_ptr(),
                            );
                            Ok((eptr, *inner))
                        }
                        _ => Err("Index target is not an array or pointer".to_string()),
                    }
                }
                _ => {
                    let (val, ty) = self.emit_expr(expr)?;
                    let fn_ptr = self.current_fn.ok_or("No active function for temporary")?;
                    let llvm_ty = self.llvm_type_of(&ty);
                    let slot = lityx_llvm_alloca_entry(self.raw, fn_ptr, llvm_ty, c"tmp.lval".as_ptr());
                    lityx_llvm_store(self.raw, val, slot);
                    Ok((slot, ty))
                }
            }
        }
    }

    fn emit_expr(&mut self, expr: &Expr) -> Result<(*mut LityxLlvmValue, CgType), String> {
        unsafe {
            match &expr.kind {
                ExprKind::Int(v) => Ok((lityx_llvm_const_i64(self.raw, *v as i64), CgType::i64())),
                ExprKind::Float(v) => Ok((lityx_llvm_const_f64(self.raw, *v), CgType::f64())),
                ExprKind::Bool(b) => Ok((lityx_llvm_const_bool(self.raw, *b), CgType::Bool)),
                ExprKind::Char(c) => Ok((lityx_llvm_const_i32(self.raw, *c as i32), CgType::i32())),
                ExprKind::Null => {
                    let p_ty = CgType::ptr_u8();
                    Ok((lityx_llvm_const_null(self.llvm_type_of(&p_ty)), p_ty))
                }
                ExprKind::Str(s) => {
                    let c_s = CString::new(s.as_str()).unwrap_or_else(|_| CString::new("").unwrap());
                    Ok((
                        lityx_llvm_const_str_slice(self.raw, c_s.as_ptr(), s.len()),
                        CgType::Str,
                    ))
                }
                ExprKind::Ident(name) => {
                    if let Some(slot) = self.locals.get(name).cloned() {
                        let cname = CString::new(name.as_str()).unwrap();
                        let val = lityx_llvm_load(self.raw, slot.llvm_ty, slot.ptr, cname.as_ptr());
                        Ok((val, slot.ty))
                    } else if let Some((_, const_expr)) = self.consts.get(name).cloned() {
                        self.emit_expr(&const_expr)
                    } else {
                        Err(format!("Unknown variable '{}' during codegen", name))
                    }
                }
                ExprKind::SelfExpr => {
                    let slot = self
                        .locals
                        .get("self")
                        .cloned()
                        .ok_or_else(|| "Unknown 'self' during codegen".to_string())?;
                    let val = lityx_llvm_load(self.raw, slot.llvm_ty, slot.ptr, c"self".as_ptr());
                    Ok((val, slot.ty))
                }
                ExprKind::Path(segs) => {
                    let key = segs.join("::");
                    if let Some(&val) = self.enum_variants.get(&key) {
                        return Ok((lityx_llvm_const_i64(self.raw, val), CgType::i64()));
                    }
                    Err(format!("Unknown path '{}' in expression", key))
                }
                ExprKind::Unary { op, operand } => match op {
                    UnaryOp::AddrOf | UnaryOp::AddrOfMut => {
                        let (ptr, inner_ty) = self.emit_lvalue_ptr(operand)?;
                        Ok((
                            ptr,
                            CgType::Ptr {
                                inner: Box::new(inner_ty),
                            },
                        ))
                    }
                    UnaryOp::Deref => {
                        let (ptr, ptr_ty) = self.emit_expr(operand)?;
                        let inner = match ptr_ty {
                            CgType::Ptr { inner } => *inner,
                            other => other,
                        };
                        let val = lityx_llvm_load(self.raw, self.llvm_type_of(&inner), ptr, c"deref".as_ptr());
                        Ok((val, inner))
                    }
                    UnaryOp::Neg => {
                        let (v, t) = self.emit_expr(operand)?;
                        Ok((lityx_llvm_unop(self.raw, 0, v, t.is_float()), t))
                    }
                    UnaryOp::Not => {
                        let (v, t) = self.emit_expr(operand)?;
                        let b = self.coerce_val(v, &t, &CgType::Bool);
                        Ok((lityx_llvm_unop(self.raw, 1, b, false), CgType::Bool))
                    }
                    UnaryOp::BitNot => {
                        let (v, t) = self.emit_expr(operand)?;
                        Ok((lityx_llvm_unop(self.raw, 2, v, false), t))
                    }
                },
                ExprKind::Cast { target_ty, expr: inner } => {
                    let (v, src_ty) = self.emit_expr(inner)?;
                    let dst_ty = self.resolve_cg_type(target_ty);
                    Ok((self.coerce_val(v, &src_ty, &dst_ty), dst_ty))
                }
                ExprKind::SizeOf(ty) => {
                    let cg_ty = self.resolve_cg_type(ty);
                    let sz = lityx_llvm_sizeof(self.raw, self.llvm_type_of(&cg_ty));
                    let u64_ty = CgType::u64();
                    Ok((
                        lityx_llvm_const_int(self.raw, self.llvm_type_of(&u64_ty), sz, false),
                        u64_ty,
                    ))
                }
                ExprKind::AlignOf(ty) => {
                    let cg_ty = self.resolve_cg_type(ty);
                    let al = lityx_llvm_alignof(self.raw, self.llvm_type_of(&cg_ty));
                    let u64_ty = CgType::u64();
                    Ok((
                        lityx_llvm_const_int(self.raw, self.llvm_type_of(&u64_ty), al, false),
                        u64_ty,
                    ))
                }
                ExprKind::StructInit { name, fields } => {
                    let layout = self
                        .structs
                        .get(name)
                        .cloned()
                        .ok_or_else(|| format!("Unknown struct '{}'", name))?;
                    let mut agg = lityx_llvm_const_null(layout.llvm_ty);
                    for (fname, fexpr) in fields {
                        let (mut fval, fval_ty) = self.emit_expr(fexpr)?;
                        if let Some((idx, (_, target_ty))) = layout
                            .fields
                            .iter()
                            .enumerate()
                            .find(|(_, (n, _))| n == fname)
                        {
                            fval = self.coerce_val(fval, &fval_ty, target_ty);
                            if !layout.is_union {
                                agg = lityx_llvm_insert_value(self.raw, agg, fval, idx as u32);
                            }
                        }
                    }
                    Ok((agg, CgType::Struct(name.clone())))
                }
                ExprKind::ArrayInit(elems) => {
                    if elems.is_empty() {
                        let ty = CgType::Array {
                            inner: Box::new(CgType::i64()),
                            count: 0,
                        };
                        return Ok((lityx_llvm_const_null(self.llvm_type_of(&ty)), ty));
                    }
                    let (first_v, first_t) = self.emit_expr(&elems[0])?;
                    let arr_ty = CgType::Array {
                        inner: Box::new(first_t.clone()),
                        count: elems.len(),
                    };
                    let mut agg = lityx_llvm_undef(self.llvm_type_of(&arr_ty));
                    agg = lityx_llvm_insert_value(self.raw, agg, first_v, 0);
                    for (i, e) in elems.iter().enumerate().skip(1) {
                        let (ev, et) = self.emit_expr(e)?;
                        let coerced = self.coerce_val(ev, &et, &first_t);
                        agg = lityx_llvm_insert_value(self.raw, agg, coerced, i as u32);
                    }
                    Ok((agg, arr_ty))
                }
                ExprKind::ArrayRepeat { value, count } => {
                    let (v, t) = self.emit_expr(value)?;
                    let arr_ty = CgType::Array {
                        inner: Box::new(t),
                        count: *count,
                    };
                    let mut agg = lityx_llvm_undef(self.llvm_type_of(&arr_ty));
                    for i in 0..*count {
                        agg = lityx_llvm_insert_value(self.raw, agg, v, i as u32);
                    }
                    Ok((agg, arr_ty))
                }
                ExprKind::Field { object, field } => {
                    // Check module constants like `math.PI`, `math.E`, `math.TAU`
                    if let ExprKind::Ident(ns) = &object.kind {
                        if self.imports.get(ns).map(|s| s.as_str()) == Some("std.math") {
                            let val = match field.as_str() {
                                "PI" => Some(std::f64::consts::PI),
                                "E" => Some(std::f64::consts::E),
                                "TAU" => Some(std::f64::consts::TAU),
                                _ => None,
                            };
                            if let Some(c) = val {
                                return Ok((lityx_llvm_const_f64(self.raw, c), CgType::f64()));
                            }
                        }
                    }
                    let (ptr, fty) = self.emit_lvalue_ptr(expr)?;
                    let val = lityx_llvm_load(self.raw, self.llvm_type_of(&fty), ptr, c"field".as_ptr());
                    Ok((val, fty))
                }
                ExprKind::Index { .. } => {
                    let (ptr, ety) = self.emit_lvalue_ptr(expr)?;
                    let val = lityx_llvm_load(self.raw, self.llvm_type_of(&ety), ptr, c"elem".as_ptr());
                    Ok((val, ety))
                }
                ExprKind::Binary { op, left, right } => {
                    if *op == BinaryOp::NullCoalesce {
                        let (lv_raw, lk) = self.emit_expr(left)?;
                        if matches!(lk, CgType::Ptr { .. }) {
                            let (rv_raw, rk) = self.emit_expr(right)?;
                            let rv = self.coerce_val(rv_raw, &rk, &lk);
                            let null_v = lityx_llvm_const_null(self.llvm_type_of(&lk));
                            let is_null = lityx_llvm_binop_ex(self.raw, 5, lv_raw, null_v, false, true);
                            return Ok((lityx_llvm_select(self.raw, is_null, rv, lv_raw, c"nc".as_ptr()), lk));
                        }
                        return Ok((lv_raw, lk));
                    }
                    let (lv_raw, lk) = self.emit_expr(left)?;
                    let (rv_raw, rk) = self.emit_expr(right)?;

                    // Determine common operand type for comparison/arithmetic
                    let common = if lk == rk {
                        lk.clone()
                    } else if lk.is_float() || rk.is_float() {
                        CgType::f64()
                    } else if lk.is_int() && rk.is_int() {
                        let lb = match lk { CgType::Int { bits, .. } => bits, _ => 64 };
                        let rb = match rk { CgType::Int { bits, .. } => bits, _ => 64 };
                        if lb >= rb { lk.clone() } else { rk.clone() }
                    } else {
                        lk.clone()
                    };

                    let (lv, rv, op_ty) = if matches!(op, BinaryOp::And | BinaryOp::Or) {
                        (
                            self.coerce_val(lv_raw, &lk, &CgType::Bool),
                            self.coerce_val(rv_raw, &rk, &CgType::Bool),
                            CgType::Bool,
                        )
                    } else {
                        (
                            self.coerce_val(lv_raw, &lk, &common),
                            self.coerce_val(rv_raw, &rk, &common),
                            common,
                        )
                    };

                    let code = match op {
                        BinaryOp::Add => 0,
                        BinaryOp::Sub => 1,
                        BinaryOp::Mul => 2,
                        BinaryOp::Div => 3,
                        BinaryOp::Mod => 4,
                        BinaryOp::Eq => 5,
                        BinaryOp::Ne => 6,
                        BinaryOp::Lt => 7,
                        BinaryOp::Le => 8,
                        BinaryOp::Gt => 9,
                        BinaryOp::Ge => 10,
                        BinaryOp::And | BinaryOp::BitAnd => 11,
                        BinaryOp::Or | BinaryOp::BitOr => 12,
                        BinaryOp::BitXor => 13,
                        BinaryOp::Shl => 14,
                        BinaryOp::Shr => 15,
                        BinaryOp::NullCoalesce => unreachable!(),
                    };
                    let res_kind = if matches!(
                        op,
                        BinaryOp::Eq
                            | BinaryOp::Ne
                            | BinaryOp::Lt
                            | BinaryOp::Le
                            | BinaryOp::Gt
                            | BinaryOp::Ge
                            | BinaryOp::And
                            | BinaryOp::Or
                    ) {
                        CgType::Bool
                    } else {
                        op_ty.clone()
                    };
                    Ok((
                        lityx_llvm_binop_ex(
                            self.raw,
                            code,
                            lv,
                            rv,
                            op_ty.is_float(),
                            op_ty.is_unsigned(),
                        ),
                        res_kind,
                    ))
                }
                ExprKind::Call { callee, args } => self.emit_call(callee, args),
                ExprKind::Range { .. } => Err("Range expression only valid inside 'for' loop".to_string()),
                ExprKind::FStr(_) => Err("f-string interpolation requires JIT/VM runtime mode".to_string()),
                ExprKind::Tuple(_) => Err("Tuple literals require JIT/VM runtime mode".to_string()),
                ExprKind::Lambda { .. } => Err("Closures/lambdas require JIT/VM runtime mode".to_string()),
                ExprKind::IfExpr { cond, then_block, else_block } => {
                    let fn_ptr = self.current_fn.ok_or("No active function for if-expression")?;
                    let (c_raw, c_ty) = self.emit_expr(cond)?;
                    let c_val = self.coerce_val(c_raw, &c_ty, &CgType::Bool);
                    let id = self.next_id();
                    let then_name = CString::new(format!("ifexpr.then.{}", id)).unwrap();
                    let else_name = CString::new(format!("ifexpr.else.{}", id)).unwrap();
                    let merge_name = CString::new(format!("ifexpr.merge.{}", id)).unwrap();
                    let then_bb = lityx_llvm_append_block(self.raw, fn_ptr, then_name.as_ptr());
                    let else_bb = lityx_llvm_append_block(self.raw, fn_ptr, else_name.as_ptr());
                    let merge_bb = lityx_llvm_append_block(self.raw, fn_ptr, merge_name.as_ptr());

                    let i64_ty = self.llvm_type_of(&CgType::i64());
                    let res_slot = lityx_llvm_alloca_entry(self.raw, fn_ptr, i64_ty, c"ifexpr.res".as_ptr());
                    lityx_llvm_store(self.raw, lityx_llvm_const_i64(self.raw, 0), res_slot);
                    lityx_llvm_cond_br(self.raw, c_val, then_bb, else_bb);

                    lityx_llvm_position_at_end(self.raw, then_bb);
                    if let Some((last, rest)) = then_block.stmts.split_last() {
                        for s in rest { self.emit_stmt(fn_ptr, s)?; }
                        if let StmtKind::Expr(e) = &last.kind {
                            let (v, t) = self.emit_expr(e)?;
                            lityx_llvm_store(self.raw, self.coerce_val(v, &t, &CgType::i64()), res_slot);
                        } else {
                            self.emit_stmt(fn_ptr, last)?;
                        }
                    }
                    lityx_llvm_br_if_unterminated(self.raw, merge_bb);

                    lityx_llvm_position_at_end(self.raw, else_bb);
                    if let Some(eb) = else_block {
                        if let Some((last, rest)) = eb.stmts.split_last() {
                            for s in rest { self.emit_stmt(fn_ptr, s)?; }
                            if let StmtKind::Expr(e) = &last.kind {
                                let (v, t) = self.emit_expr(e)?;
                                lityx_llvm_store(self.raw, self.coerce_val(v, &t, &CgType::i64()), res_slot);
                            } else {
                                self.emit_stmt(fn_ptr, last)?;
                            }
                        }
                    }
                    lityx_llvm_br_if_unterminated(self.raw, merge_bb);

                    lityx_llvm_position_at_end(self.raw, merge_bb);
                    let out = lityx_llvm_load(self.raw, i64_ty, res_slot, c"ifexpr.val".as_ptr());
                    Ok((out, CgType::i64()))
                }
            }
        }
    }

    fn emit_call(
        &mut self,
        callee: &Expr,
        args: &[Expr],
    ) -> Result<(*mut LityxLlvmValue, CgType), String> {
        unsafe {
            match &callee.kind {
                ExprKind::Ident(name) => {
                    if name == "print" || name == "println" || name == "eprint" {
                        return self.emit_builtin_print(name, args);
                    }
                    if let Some(mod_path) = self.imported_symbols.get(name).cloned() {
                        return self.emit_std_call(&mod_path, name, args);
                    }
                    if let Some(info) = self.functions.get(name).cloned() {
                        return self.emit_direct_call(&info, args);
                    }
                    Err(format!("Unknown function '{}' in LLVM codegen", name))
                }
                ExprKind::Path(segs) => {
                    let joined = segs.join("::");
                    if joined == "Instant::now" || joined == "time::Instant::now" {
                        let f = self.get_or_declare_rt("lityx_rt_now_ns", &[], &CgType::u64());
                        let ns = lityx_llvm_call(self.raw, f, std::ptr::null_mut(), 0, c"now".as_ptr());
                        let layout = self.structs["Instant"].clone();
                        let mut agg = lityx_llvm_const_null(layout.llvm_ty);
                        agg = lityx_llvm_insert_value(self.raw, agg, ns, 0);
                        return Ok((agg, CgType::Struct("Instant".into())));
                    }
                    if let Some(info) = self.functions.get(&joined).cloned() {
                        return self.emit_direct_call(&info, args);
                    }
                    Err(format!("Unknown static call '{}' in LLVM codegen", joined))
                }
                ExprKind::Field { object, field } => {
                    // Check module namespace call e.g. `io.print_int(...)`, `hw.cpu_cores()`, `gfx.create(...)`
                    if let ExprKind::Ident(ns) = &object.kind {
                        if let Some(mod_path) = self.imports.get(ns).cloned() {
                            return self.emit_std_call(&mod_path, field, args);
                        }
                    }

                    // Otherwise receiver method call: e.g. `a.dot(&b)` or `t.elapsed_ns()`
                    let (recv_ptr, recv_ty) = self.emit_lvalue_ptr(object)?;
                    let struct_name = match &recv_ty {
                        CgType::Struct(s) => s.clone(),
                        CgType::Ptr { inner } => match inner.as_ref() {
                            CgType::Struct(s) => s.clone(),
                            _ => String::new(),
                        },
                        _ => String::new(),
                    };

                    if struct_name == "Instant" && (field == "elapsed_ns" || field == "elapsed_ms") {
                        let inst_ptr = if matches!(recv_ty, CgType::Ptr { .. }) {
                            lityx_llvm_load(self.raw, self.llvm_type_of(&recv_ty), recv_ptr, c"inst_p".as_ptr())
                        } else {
                            recv_ptr
                        };
                        let layout = self.structs["Instant"].clone();
                        let nanos_ptr = lityx_llvm_struct_gep(self.raw, layout.llvm_ty, inst_ptr, 0, c"nanos_p".as_ptr());
                        let start_ns = lityx_llvm_load(self.raw, self.llvm_type_of(&CgType::u64()), nanos_ptr, c"start_ns".as_ptr());
                        let f = self.get_or_declare_rt("lityx_rt_now_ns", &[], &CgType::u64());
                        let now = lityx_llvm_call(self.raw, f, std::ptr::null_mut(), 0, c"now_ns".as_ptr());
                        let diff = lityx_llvm_binop_ex(self.raw, 1, now, start_ns, false, true);
                        if field == "elapsed_ns" {
                            return Ok((diff, CgType::u64()));
                        }
                        let diff_f = self.coerce_val(diff, &CgType::u64(), &CgType::f64());
                        let div = lityx_llvm_const_f64(self.raw, 1_000_000.0);
                        let ms = lityx_llvm_binop_ex(self.raw, 3, diff_f, div, true, false);
                        return Ok((ms, CgType::f64()));
                    }

                    if let Some(info) = self.methods.get(&(struct_name.clone(), field.clone())).cloned() {
                        let mut call_args = Vec::with_capacity(args.len() + 1);
                        let first_expects_ptr = info
                            .params
                            .first()
                            .is_some_and(|p| matches!(p, CgType::Ptr { .. }));
                        let self_arg = match (&recv_ty, first_expects_ptr) {
                            (CgType::Ptr { .. }, true) => {
                                lityx_llvm_load(self.raw, self.llvm_type_of(&recv_ty), recv_ptr, c"self_p".as_ptr())
                            }
                            (CgType::Ptr { inner }, false) => {
                                let p = lityx_llvm_load(self.raw, self.llvm_type_of(&recv_ty), recv_ptr, c"self_p".as_ptr());
                                lityx_llvm_load(self.raw, self.llvm_type_of(inner), p, c"self_v".as_ptr())
                            }
                            (_, true) => recv_ptr,
                            (_, false) => {
                                lityx_llvm_load(self.raw, self.llvm_type_of(&recv_ty), recv_ptr, c"self_v".as_ptr())
                            }
                        };
                        call_args.push(self_arg);
                        for (i, a) in args.iter().enumerate() {
                            let (av, at) = self.emit_expr(a)?;
                            let target = info.params.get(i + 1).cloned().unwrap_or_else(|| at.clone());
                            call_args.push(self.coerce_val(av, &at, &target));
                        }
                        let res = lityx_llvm_call(
                            self.raw,
                            info.ptr,
                            call_args.as_mut_ptr(),
                            call_args.len(),
                            c"mcall".as_ptr(),
                        );
                        return Ok((res, info.ret));
                    }

                    Err(format!("Unsupported method call '.{}' on '{}'", field, struct_name))
                }
                _ => Err("Unsupported call target in LLVM codegen".to_string()),
            }
        }
    }

    fn emit_direct_call(
        &mut self,
        info: &FuncInfo,
        args: &[Expr],
    ) -> Result<(*mut LityxLlvmValue, CgType), String> {
        unsafe {
            let total = info.params.len().max(args.len());
            let mut call_args = Vec::with_capacity(total);
            for i in 0..total {
                if let Some(a) = args.get(i) {
                    let (av, at) = self.emit_expr(a)?;
                    let target = info.params.get(i).cloned().unwrap_or_else(|| at.clone());
                    call_args.push(self.coerce_val(av, &at, &target));
                } else if let Some(Some(def_expr)) = info.default_exprs.get(i) {
                    let (av, at) = self.emit_expr(def_expr)?;
                    let target = info.params.get(i).cloned().unwrap_or_else(|| at.clone());
                    call_args.push(self.coerce_val(av, &at, &target));
                }
            }
            let res = lityx_llvm_call(
                self.raw,
                info.ptr,
                call_args.as_mut_ptr(),
                call_args.len(),
                c"call".as_ptr(),
            );
            Ok((res, info.ret.clone()))
        }
    }

    fn emit_builtin_print(
        &mut self,
        name: &str,
        args: &[Expr],
    ) -> Result<(*mut LityxLlvmValue, CgType), String> {
        unsafe {
            for arg in args {
                let (av, ak) = self.emit_expr(arg)?;
                match ak {
                    CgType::Str => {
                        let rt_name = if name == "println" {
                            "lityx_rt_println_slice"
                        } else if name == "eprint" {
                            let ptr = lityx_llvm_extract_value(self.raw, av, 0, c"sp".as_ptr());
                            let len = lityx_llvm_extract_value(self.raw, av, 1, c"sl".as_ptr());
                            let f = self.get_or_declare_rt(
                                "lityx_rt_eprint_str",
                                &[CgType::ptr_u8(), CgType::u64()],
                                &CgType::Void,
                            );
                            let mut ca = [ptr, len];
                            lityx_llvm_call(self.raw, f, ca.as_mut_ptr(), 2, c"".as_ptr());
                            continue;
                        } else {
                            "lityx_rt_print_slice"
                        };
                        let f = self.get_or_declare_rt(rt_name, &[CgType::Str], &CgType::Void);
                        let mut ca = [av];
                        lityx_llvm_call(self.raw, f, ca.as_mut_ptr(), 1, c"".as_ptr());
                    }
                    CgType::Float { .. } => {
                        let fv = self.coerce_val(av, &ak, &CgType::f64());
                        let f = self.get_or_declare_rt("lityx_rt_print_f64", &[CgType::f64()], &CgType::Void);
                        let mut ca = [fv];
                        lityx_llvm_call(self.raw, f, ca.as_mut_ptr(), 1, c"".as_ptr());
                    }
                    CgType::Bool => {
                        let f = self.get_or_declare_rt("lityx_rt_print_bool", &[CgType::Bool], &CgType::Void);
                        let mut ca = [av];
                        lityx_llvm_call(self.raw, f, ca.as_mut_ptr(), 1, c"".as_ptr());
                    }
                    _ => {
                        let iv = self.coerce_val(av, &ak, &CgType::i64());
                        let f = self.get_or_declare_rt("lityx_rt_print_i64", &[CgType::i64()], &CgType::Void);
                        let mut ca = [iv];
                        lityx_llvm_call(self.raw, f, ca.as_mut_ptr(), 1, c"".as_ptr());
                    }
                }
            }
            Ok((lityx_llvm_const_i64(self.raw, 0), CgType::Void))
        }
    }

    fn emit_str_parts(&mut self, expr: &Expr) -> Result<(*mut LityxLlvmValue, *mut LityxLlvmValue), String> {
        let (sv, st) = self.emit_expr(expr)?;
        let sv = self.coerce_val(sv, &st, &CgType::Str);
        unsafe {
            let ptr = lityx_llvm_extract_value(self.raw, sv, 0, c"sp".as_ptr());
            let len = lityx_llvm_extract_value(self.raw, sv, 1, c"sl".as_ptr());
            Ok((ptr, len))
        }
    }

    fn call_rt(
        &mut self,
        rt_name: &str,
        param_tys: &[CgType],
        ret_ty: CgType,
        args: &[Expr],
    ) -> Result<(*mut LityxLlvmValue, CgType), String> {
        let mut vals = Vec::with_capacity(args.len());
        for (i, a) in args.iter().enumerate() {
            let (av, at) = self.emit_expr(a)?;
            let target = param_tys.get(i).cloned().unwrap_or_else(|| at.clone());
            vals.push(self.coerce_val(av, &at, &target));
        }
        unsafe {
            let f = self.get_or_declare_rt(rt_name, param_tys, &ret_ty);
            let res = lityx_llvm_call(self.raw, f, vals.as_mut_ptr(), vals.len(), c"rt".as_ptr());
            Ok((res, ret_ty))
        }
    }

    fn call_rt_vals(
        &self,
        rt_name: &str,
        param_tys: &[CgType],
        ret_ty: CgType,
        mut vals: Vec<*mut LityxLlvmValue>,
    ) -> (*mut LityxLlvmValue, CgType) {
        unsafe {
            let f = self.get_or_declare_rt(rt_name, param_tys, &ret_ty);
            let res = lityx_llvm_call(self.raw, f, vals.as_mut_ptr(), vals.len(), c"rt".as_ptr());
            (res, ret_ty)
        }
    }

    fn emit_std_call(
        &mut self,
        mod_path: &str,
        func_name: &str,
        args: &[Expr],
    ) -> Result<(*mut LityxLlvmValue, CgType), String> {
        unsafe {
            match (mod_path, func_name) {
                ("std.io", "print" | "println" | "eprint") => self.emit_builtin_print(func_name, args),
                ("std.io", "print_int") => self.call_rt("lityx_rt_print_i64", &[CgType::i64()], CgType::Void, args),
                ("std.io", "print_float") => self.call_rt("lityx_rt_print_f64", &[CgType::f64()], CgType::Void, args),
                ("std.io", "read_line") => self.call_rt("lityx_rt_read_line", &[], CgType::Str, args),
                ("std.io", "flush") => self.call_rt("lityx_rt_flush_stdout", &[], CgType::Void, args),

                ("std.math", "abs") => {
                    let (v, t) = self.emit_expr(&args[0])?;
                    let iv = self.coerce_val(v, &t, &CgType::i64());
                    let zero = lityx_llvm_const_i64(self.raw, 0);
                    let neg = lityx_llvm_unop(self.raw, 0, iv, false);
                    let is_neg = lityx_llvm_binop_ex(self.raw, 7, iv, zero, false, false);
                    Ok((lityx_llvm_select(self.raw, is_neg, neg, iv, c"abs".as_ptr()), CgType::i64()))
                }
                ("std.math", "fabs") => {
                    let (v, t) = self.emit_expr(&args[0])?;
                    let fv = self.coerce_val(v, &t, &CgType::f64());
                    let zero = lityx_llvm_const_f64(self.raw, 0.0);
                    let neg = lityx_llvm_unop(self.raw, 0, fv, true);
                    let is_neg = lityx_llvm_binop_ex(self.raw, 7, fv, zero, true, false);
                    Ok((lityx_llvm_select(self.raw, is_neg, neg, fv, c"fabs".as_ptr()), CgType::f64()))
                }
                ("std.math", "min" | "max") => {
                    let (a, at) = self.emit_expr(&args[0])?;
                    let (b, bt) = self.emit_expr(&args[1])?;
                    let a = self.coerce_val(a, &at, &CgType::i64());
                    let b = self.coerce_val(b, &bt, &CgType::i64());
                    let op = if func_name == "min" { 7 } else { 9 };
                    let cond = lityx_llvm_binop_ex(self.raw, op, a, b, false, false);
                    Ok((lityx_llvm_select(self.raw, cond, a, b, c"minmax".as_ptr()), CgType::i64()))
                }
                ("std.math", "fmin" | "fmax") => {
                    let (a, at) = self.emit_expr(&args[0])?;
                    let (b, bt) = self.emit_expr(&args[1])?;
                    let a = self.coerce_val(a, &at, &CgType::f64());
                    let b = self.coerce_val(b, &bt, &CgType::f64());
                    let op = if func_name == "fmin" { 7 } else { 9 };
                    let cond = lityx_llvm_binop_ex(self.raw, op, a, b, true, false);
                    Ok((lityx_llvm_select(self.raw, cond, a, b, c"fminmax".as_ptr()), CgType::f64()))
                }
                ("std.math", "clamp") => {
                    let (x, xt) = self.emit_expr(&args[0])?;
                    let (lo, lt) = self.emit_expr(&args[1])?;
                    let (hi, ht) = self.emit_expr(&args[2])?;
                    let x = self.coerce_val(x, &xt, &CgType::i64());
                    let lo = self.coerce_val(lo, &lt, &CgType::i64());
                    let hi = self.coerce_val(hi, &ht, &CgType::i64());
                    let c1 = lityx_llvm_binop_ex(self.raw, 7, x, lo, false, false);
                    let r1 = lityx_llvm_select(self.raw, c1, lo, x, c"clo".as_ptr());
                    let c2 = lityx_llvm_binop_ex(self.raw, 9, r1, hi, false, false);
                    Ok((lityx_llvm_select(self.raw, c2, hi, r1, c"chi".as_ptr()), CgType::i64()))
                }
                ("std.math", "fclamp") => {
                    let (x, xt) = self.emit_expr(&args[0])?;
                    let (lo, lt) = self.emit_expr(&args[1])?;
                    let (hi, ht) = self.emit_expr(&args[2])?;
                    let x = self.coerce_val(x, &xt, &CgType::f64());
                    let lo = self.coerce_val(lo, &lt, &CgType::f64());
                    let hi = self.coerce_val(hi, &ht, &CgType::f64());
                    let c1 = lityx_llvm_binop_ex(self.raw, 7, x, lo, true, false);
                    let r1 = lityx_llvm_select(self.raw, c1, lo, x, c"fclo".as_ptr());
                    let c2 = lityx_llvm_binop_ex(self.raw, 9, r1, hi, true, false);
                    Ok((lityx_llvm_select(self.raw, c2, hi, r1, c"fchi".as_ptr()), CgType::f64()))
                }
                ("std.math", "sqrt" | "sin" | "cos" | "tan" | "asin" | "acos" | "floor" | "ceil" | "round" | "log" | "log2" | "log10" | "exp") => {
                    let rt = format!("lityx_rt_{}", func_name);
                    self.call_rt(&rt, &[CgType::f64()], CgType::f64(), args)
                }
                ("std.math", "pow" | "atan2") => {
                    let rt = format!("lityx_rt_{}", func_name);
                    self.call_rt(&rt, &[CgType::f64(), CgType::f64()], CgType::f64(), args)
                }

                ("std.mem", "alloc") => {
                    let (sz_raw, sz_ty) = self.emit_expr(&args[0])?;
                    let sz = self.coerce_val(sz_raw, &sz_ty, &CgType::u64());
                    let align = lityx_llvm_const_int(self.raw, self.llvm_type_of(&CgType::u64()), 16, false);
                    Ok(self.call_rt_vals("lityx_rt_alloc", &[CgType::u64(), CgType::u64()], CgType::ptr_u8(), vec![sz, align]))
                }
                ("std.mem", "alloc_aligned") => self.call_rt("lityx_rt_alloc", &[CgType::u64(), CgType::u64()], CgType::ptr_u8(), args),
                ("std.mem", "realloc") => self.call_rt("lityx_rt_realloc", &[CgType::ptr_u8(), CgType::u64()], CgType::ptr_u8(), args),
                ("std.mem", "free") => self.call_rt("lityx_rt_free", &[CgType::ptr_u8()], CgType::Void, args),
                ("std.mem", "copy") => self.call_rt("lityx_rt_memcpy", &[CgType::ptr_u8(), CgType::ptr_u8(), CgType::u64()], CgType::Void, args),
                ("std.mem", "zero") => self.call_rt("lityx_rt_memzero", &[CgType::ptr_u8(), CgType::u64()], CgType::Void, args),

                ("std.time", "now_ns") => self.call_rt("lityx_rt_now_ns", &[], CgType::u64(), args),
                ("std.time", "now_ms") => self.call_rt("lityx_rt_now_ms", &[], CgType::u64(), args),
                ("std.time", "sleep_ms") => self.call_rt("lityx_rt_sleep_ms", &[CgType::u64()], CgType::Void, args),

                ("std.hw", name @ ("cpu_name" | "cpu_arch" | "ssd_model" | "gpu_name")) => {
                    self.call_rt(&format!("lityx_rt_hw_{}", name), &[], CgType::Str, args)
                }
                ("std.hw", name @ ("cpu_cores" | "cpu_threads" | "cooler_fan_rpm")) => {
                    self.call_rt(&format!("lityx_rt_hw_{}", name), &[], CgType::u32(), args)
                }
                ("std.hw", name @ ("cpu_freq_mhz" | "ram_total_mb" | "ram_free_mb" | "ram_used_mb" | "gpu_vram_mb")) => {
                    self.call_rt(&format!("lityx_rt_hw_{}", name), &[], CgType::u64(), args)
                }
                ("std.hw", name @ ("cpu_temp_c" | "ssd_total_gb" | "ssd_free_gb" | "gpu_temp_c")) => {
                    self.call_rt(&format!("lityx_rt_hw_{}", name), &[], CgType::f64(), args)
                }

                ("std.os", "name") => self.call_rt("lityx_rt_os_name", &[], CgType::Str, args),
                ("std.os", "arch") => self.call_rt("lityx_rt_os_arch", &[], CgType::Str, args),
                ("std.os", "hostname") => self.call_rt("lityx_rt_os_hostname", &[], CgType::Str, args),
                ("std.os", "arg_count") => self.call_rt("lityx_rt_argc", &[], CgType::i32(), args),
                ("std.os", "arg") => self.call_rt("lityx_rt_arg", &[CgType::i32()], CgType::Str, args),
                ("std.os", "exit") => self.call_rt("lityx_rt_exit", &[CgType::i32()], CgType::Void, args),
                ("std.os", "exec") => {
                    let (p, l) = self.emit_str_parts(&args[0])?;
                    Ok(self.call_rt_vals("lityx_rt_os_exec", &[CgType::ptr_u8(), CgType::u64()], CgType::i32(), vec![p, l]))
                }
                ("std.os", "exec_output") => {
                    let (p, l) = self.emit_str_parts(&args[0])?;
                    Ok(self.call_rt_vals("lityx_rt_os_exec_output", &[CgType::ptr_u8(), CgType::u64()], CgType::Str, vec![p, l]))
                }
                ("std.os", "env_get") => {
                    let (p, l) = self.emit_str_parts(&args[0])?;
                    Ok(self.call_rt_vals("lityx_rt_os_env_get", &[CgType::ptr_u8(), CgType::u64()], CgType::Str, vec![p, l]))
                }

                ("std.fs", "exists") => {
                    let (p, l) = self.emit_str_parts(&args[0])?;
                    Ok(self.call_rt_vals("lityx_rt_fs_exists", &[CgType::ptr_u8(), CgType::u64()], CgType::Bool, vec![p, l]))
                }
                ("std.fs", "write_text") => {
                    let (pp, pl) = self.emit_str_parts(&args[0])?;
                    let (dp, dl) = self.emit_str_parts(&args[1])?;
                    Ok(self.call_rt_vals(
                        "lityx_rt_fs_write_text",
                        &[CgType::ptr_u8(), CgType::u64(), CgType::ptr_u8(), CgType::u64()],
                        CgType::Bool,
                        vec![pp, pl, dp, dl],
                    ))
                }
                ("std.fs", "write_bytes") => {
                    let (pp, pl) = self.emit_str_parts(&args[0])?;
                    let (dp, dt) = self.emit_expr(&args[1])?;
                    let (dl, dlt) = self.emit_expr(&args[2])?;
                    let dp = self.coerce_val(dp, &dt, &CgType::ptr_u8());
                    let dl = self.coerce_val(dl, &dlt, &CgType::u64());
                    Ok(self.call_rt_vals(
                        "lityx_rt_fs_write_text",
                        &[CgType::ptr_u8(), CgType::u64(), CgType::ptr_u8(), CgType::u64()],
                        CgType::Bool,
                        vec![pp, pl, dp, dl],
                    ))
                }
                ("std.fs", "read_text") => {
                    let (p, l) = self.emit_str_parts(&args[0])?;
                    Ok(self.call_rt_vals("lityx_rt_fs_read_text", &[CgType::ptr_u8(), CgType::u64()], CgType::Str, vec![p, l]))
                }
                ("std.fs", "mkdir") => {
                    let (p, l) = self.emit_str_parts(&args[0])?;
                    Ok(self.call_rt_vals("lityx_rt_fs_mkdir", &[CgType::ptr_u8(), CgType::u64()], CgType::Bool, vec![p, l]))
                }
                ("std.fs", "remove") => {
                    let (p, l) = self.emit_str_parts(&args[0])?;
                    Ok(self.call_rt_vals("lityx_rt_fs_remove", &[CgType::ptr_u8(), CgType::u64()], CgType::Bool, vec![p, l]))
                }
                ("std.fs", "file_size") => {
                    let (p, l) = self.emit_str_parts(&args[0])?;
                    Ok(self.call_rt_vals("lityx_rt_fs_file_size", &[CgType::ptr_u8(), CgType::u64()], CgType::u64(), vec![p, l]))
                }

                ("std.gfx", "create") => {
                    let (w_raw, wt) = self.emit_expr(&args[0])?;
                    let (h_raw, ht) = self.emit_expr(&args[1])?;
                    let w = self.coerce_val(w_raw, &wt, &CgType::u32());
                    let h = self.coerce_val(h_raw, &ht, &CgType::u32());
                    let (id, _) = self.call_rt_vals("lityx_rt_gfx_create", &[CgType::u32(), CgType::u32()], CgType::u64(), vec![w, h]);
                    let layout = self.structs["Canvas"].clone();
                    let mut agg = lityx_llvm_const_null(layout.llvm_ty);
                    agg = lityx_llvm_insert_value(self.raw, agg, id, 0);
                    agg = lityx_llvm_insert_value(self.raw, agg, w, 1);
                    agg = lityx_llvm_insert_value(self.raw, agg, h, 2);
                    Ok((agg, CgType::Struct("Canvas".into())))
                }
                ("std.gfx", "clear") => {
                    let (c_val, _) = self.emit_expr(&args[0])?;
                    let cid = lityx_llvm_extract_value(self.raw, c_val, 0, c"cid".as_ptr());
                    let mut vals = vec![cid];
                    for a in &args[1..5] {
                        let (v, t) = self.emit_expr(a)?;
                        vals.push(self.coerce_val(v, &t, &CgType::u8()));
                    }
                    Ok(self.call_rt_vals(
                        "lityx_rt_gfx_clear",
                        &[CgType::u64(), CgType::u8(), CgType::u8(), CgType::u8(), CgType::u8()],
                        CgType::Void,
                        vals,
                    ))
                }
                ("std.gfx", "set_pixel") => {
                    let (c_val, _) = self.emit_expr(&args[0])?;
                    let cid = lityx_llvm_extract_value(self.raw, c_val, 0, c"cid".as_ptr());
                    let (x, xt) = self.emit_expr(&args[1])?;
                    let (y, yt) = self.emit_expr(&args[2])?;
                    let mut vals = vec![cid, self.coerce_val(x, &xt, &CgType::i32()), self.coerce_val(y, &yt, &CgType::i32())];
                    for a in &args[3..7] {
                        let (v, t) = self.emit_expr(a)?;
                        vals.push(self.coerce_val(v, &t, &CgType::u8()));
                    }
                    Ok(self.call_rt_vals(
                        "lityx_rt_gfx_set_pixel",
                        &[CgType::u64(), CgType::i32(), CgType::i32(), CgType::u8(), CgType::u8(), CgType::u8(), CgType::u8()],
                        CgType::Void,
                        vals,
                    ))
                }
                ("std.gfx", "get_pixel") => {
                    let (c_val, _) = self.emit_expr(&args[0])?;
                    let cid = lityx_llvm_extract_value(self.raw, c_val, 0, c"cid".as_ptr());
                    let (x, xt) = self.emit_expr(&args[1])?;
                    let (y, yt) = self.emit_expr(&args[2])?;
                    let vals = vec![cid, self.coerce_val(x, &xt, &CgType::i32()), self.coerce_val(y, &yt, &CgType::i32())];
                    Ok(self.call_rt_vals(
                        "lityx_rt_gfx_get_pixel",
                        &[CgType::u64(), CgType::i32(), CgType::i32()],
                        CgType::u32(),
                        vals,
                    ))
                }
                ("std.gfx", "fill_rect" | "draw_rect" | "draw_line" | "draw_circle" | "draw_circle_outline" | "fill_triangle") => {
                    let (c_val, _) = self.emit_expr(&args[0])?;
                    let cid = lityx_llvm_extract_value(self.raw, c_val, 0, c"cid".as_ptr());
                    let mut vals = vec![cid];
                    let mut ptys = vec![CgType::u64()];
                    let coord_count = match func_name {
                        "draw_circle" | "draw_circle_outline" => 3,
                        "fill_triangle" => 6,
                        _ => 4,
                    };
                    for a in &args[1..1 + coord_count] {
                        let (v, t) = self.emit_expr(a)?;
                        vals.push(self.coerce_val(v, &t, &CgType::i32()));
                        ptys.push(CgType::i32());
                    }
                    for a in &args[1 + coord_count..] {
                        let (v, t) = self.emit_expr(a)?;
                        vals.push(self.coerce_val(v, &t, &CgType::u8()));
                        ptys.push(CgType::u8());
                    }
                    while ptys.len() < 1 + coord_count + 4 {
                        vals.push(lityx_llvm_const_int(self.raw, self.llvm_type_of(&CgType::u8()), 255, false));
                        ptys.push(CgType::u8());
                    }
                    Ok(self.call_rt_vals(&format!("lityx_rt_gfx_{}", func_name), &ptys, CgType::Void, vals))
                }
                ("std.gfx", "blit") => {
                    let (dst, _) = self.emit_expr(&args[0])?;
                    let (src, _) = self.emit_expr(&args[1])?;
                    let did = lityx_llvm_extract_value(self.raw, dst, 0, c"did".as_ptr());
                    let sid = lityx_llvm_extract_value(self.raw, src, 0, c"sid".as_ptr());
                    let (dx, dxt) = self.emit_expr(&args[2])?;
                    let (dy, dyt) = self.emit_expr(&args[3])?;
                    let vals = vec![did, sid, self.coerce_val(dx, &dxt, &CgType::i32()), self.coerce_val(dy, &dyt, &CgType::i32())];
                    Ok(self.call_rt_vals("lityx_rt_gfx_blit", &[CgType::u64(), CgType::u64(), CgType::i32(), CgType::i32()], CgType::Void, vals))
                }
                ("std.gfx", "blit_region") => {
                    let (dst, _) = self.emit_expr(&args[0])?;
                    let (src, _) = self.emit_expr(&args[1])?;
                    let did = lityx_llvm_extract_value(self.raw, dst, 0, c"did".as_ptr());
                    let sid = lityx_llvm_extract_value(self.raw, src, 0, c"sid".as_ptr());
                    let mut vals = vec![did, sid];
                    let mut ptys = vec![CgType::u64(), CgType::u64()];
                    for a in &args[2..8] {
                        let (v, t) = self.emit_expr(a)?;
                        vals.push(self.coerce_val(v, &t, &CgType::i32()));
                        ptys.push(CgType::i32());
                    }
                    Ok(self.call_rt_vals("lityx_rt_gfx_blit_region", &ptys, CgType::Void, vals))
                }
                ("std.gfx", "draw_text") => {
                    let (c_val, _) = self.emit_expr(&args[0])?;
                    let cid = lityx_llvm_extract_value(self.raw, c_val, 0, c"cid".as_ptr());
                    let (x, xt) = self.emit_expr(&args[1])?;
                    let (y, yt) = self.emit_expr(&args[2])?;
                    let (txt, tt) = self.emit_expr(&args[3])?;
                    let mut vals = vec![
                        cid,
                        self.coerce_val(x, &xt, &CgType::i32()),
                        self.coerce_val(y, &yt, &CgType::i32()),
                        self.coerce_val(txt, &tt, &CgType::Str),
                    ];
                    for a in &args[4..7] {
                        let (v, t) = self.emit_expr(a)?;
                        vals.push(self.coerce_val(v, &t, &CgType::u8()));
                    }
                    if let Some(a_expr) = args.get(7) {
                        let (v, t) = self.emit_expr(a_expr)?;
                        vals.push(self.coerce_val(v, &t, &CgType::u8()));
                    } else {
                        vals.push(lityx_llvm_const_int(self.raw, self.llvm_type_of(&CgType::u8()), 255, false));
                    }
                    if let Some(sc_expr) = args.get(8) {
                        let (v, t) = self.emit_expr(sc_expr)?;
                        vals.push(self.coerce_val(v, &t, &CgType::i32()));
                    } else {
                        vals.push(lityx_llvm_const_i32(self.raw, 1));
                    }
                    Ok(self.call_rt_vals(
                        "lityx_rt_gfx_draw_text",
                        &[CgType::u64(), CgType::i32(), CgType::i32(), CgType::Str, CgType::u8(), CgType::u8(), CgType::u8(), CgType::u8(), CgType::i32()],
                        CgType::Void,
                        vals,
                    ))
                }
                ("std.gfx", "save_png") => {
                    let (c_val, _) = self.emit_expr(&args[0])?;
                    let cid = lityx_llvm_extract_value(self.raw, c_val, 0, c"cid".as_ptr());
                    let (pp, pl) = self.emit_str_parts(&args[1])?;
                    Ok(self.call_rt_vals(
                        "lityx_rt_gfx_save_png",
                        &[CgType::u64(), CgType::ptr_u8(), CgType::u64()],
                        CgType::Bool,
                        vec![cid, pp, pl],
                    ))
                }
                ("std.gfx", "destroy") => {
                    let (c_val, _) = self.emit_expr(&args[0])?;
                    let cid = lityx_llvm_extract_value(self.raw, c_val, 0, c"cid".as_ptr());
                    Ok(self.call_rt_vals("lityx_rt_gfx_destroy", &[CgType::u64()], CgType::Void, vec![cid]))
                }

                ("std.game", "aabb_overlap") => self.call_rt("lityx_rt_game_aabb_overlap", &[CgType::f64(); 8], CgType::Bool, args),
                ("std.game", "circle_overlap") => self.call_rt("lityx_rt_game_circle_overlap", &[CgType::f64(); 6], CgType::Bool, args),
                ("std.game", "point_in_rect") => self.call_rt("lityx_rt_game_point_in_rect", &[CgType::f64(); 6], CgType::Bool, args),
                ("std.game", "lerp") => self.call_rt("lityx_rt_game_lerp", &[CgType::f64(), CgType::f64(), CgType::f64()], CgType::f64(), args),
                ("std.game", "clamp_f") => self.call_rt("lityx_rt_game_clamp_f", &[CgType::f64(), CgType::f64(), CgType::f64()], CgType::f64(), args),
                ("std.game", "dist") => self.call_rt("lityx_rt_game_dist", &[CgType::f64(); 4], CgType::f64(), args),

                ("std.net", "tcp_listen") => self.call_rt("lityx_rt_net_tcp_listen", &[CgType::Str, CgType::u16()], CgType::u64(), args),
                ("std.net", "tcp_accept") => {
                    let (sid, st) = self.emit_expr(&args[0])?;
                    let tm = if let Some(te) = args.get(1) {
                        let (tv, tt) = self.emit_expr(te)?;
                        self.coerce_val(tv, &tt, &CgType::i32())
                    } else {
                        lityx_llvm_const_i32(self.raw, 5000)
                    };
                    Ok(self.call_rt_vals("lityx_rt_net_tcp_accept", &[CgType::u64(), CgType::i32()], CgType::u64(), vec![self.coerce_val(sid, &st, &CgType::u64()), tm]))
                }
                ("std.net", "tcp_connect") => {
                    let (hv, ht) = self.emit_expr(&args[0])?;
                    let (pv, pt) = self.emit_expr(&args[1])?;
                    let tm = if let Some(te) = args.get(2) {
                        let (tv, tt) = self.emit_expr(te)?;
                        self.coerce_val(tv, &tt, &CgType::i32())
                    } else {
                        lityx_llvm_const_i32(self.raw, 5000)
                    };
                    Ok(self.call_rt_vals("lityx_rt_net_tcp_connect", &[CgType::Str, CgType::u16(), CgType::i32()], CgType::u64(), vec![self.coerce_val(hv, &ht, &CgType::Str), self.coerce_val(pv, &pt, &CgType::u16()), tm]))
                }
                ("std.net", "tcp_send") => self.call_rt("lityx_rt_net_tcp_send", &[CgType::u64(), CgType::Str], CgType::i64(), args),
                ("std.net", "tcp_recv") => {
                    let (sid, st) = self.emit_expr(&args[0])?;
                    let mb = if let Some(me) = args.get(1) {
                        let (mv, mt) = self.emit_expr(me)?;
                        self.coerce_val(mv, &mt, &CgType::u64())
                    } else {
                        lityx_llvm_const_int(self.raw, self.llvm_type_of(&CgType::u64()), 65536, false)
                    };
                    let tm = if let Some(te) = args.get(2) {
                        let (tv, tt) = self.emit_expr(te)?;
                        self.coerce_val(tv, &tt, &CgType::i32())
                    } else {
                        lityx_llvm_const_i32(self.raw, 5000)
                    };
                    Ok(self.call_rt_vals("lityx_rt_net_tcp_recv", &[CgType::u64(), CgType::u64(), CgType::i32()], CgType::Str, vec![self.coerce_val(sid, &st, &CgType::u64()), mb, tm]))
                }
                ("std.net", "tcp_send_msg") => self.call_rt("lityx_rt_net_tcp_send_msg", &[CgType::u64(), CgType::Str], CgType::Bool, args),
                ("std.net", "tcp_recv_msg") => {
                    let (sid, st) = self.emit_expr(&args[0])?;
                    let tm = if let Some(te) = args.get(1) {
                        let (tv, tt) = self.emit_expr(te)?;
                        self.coerce_val(tv, &tt, &CgType::i32())
                    } else {
                        lityx_llvm_const_i32(self.raw, 5000)
                    };
                    Ok(self.call_rt_vals("lityx_rt_net_tcp_recv_msg", &[CgType::u64(), CgType::i32()], CgType::Str, vec![self.coerce_val(sid, &st, &CgType::u64()), tm]))
                }
                ("std.net", "tcp_close") => self.call_rt("lityx_rt_net_tcp_close", &[CgType::u64()], CgType::Void, args),
                ("std.net", "port") => self.call_rt("lityx_rt_net_port", &[CgType::u64()], CgType::u16(), args),
                ("std.net", "udp_bind") => self.call_rt("lityx_rt_net_udp_bind", &[CgType::Str, CgType::u16()], CgType::u64(), args),
                ("std.net", "udp_send") => self.call_rt("lityx_rt_net_udp_send", &[CgType::u64(), CgType::Str, CgType::u16(), CgType::Str], CgType::i64(), args),
                ("std.net", "udp_recv") => {
                    let (sid, st) = self.emit_expr(&args[0])?;
                    let tm = if let Some(te) = args.get(1) {
                        let (tv, tt) = self.emit_expr(te)?;
                        self.coerce_val(tv, &tt, &CgType::i32())
                    } else {
                        lityx_llvm_const_i32(self.raw, 5000)
                    };
                    Ok(self.call_rt_vals("lityx_rt_net_udp_recv", &[CgType::u64(), CgType::i32()], CgType::Str, vec![self.coerce_val(sid, &st, &CgType::u64()), tm]))
                }
                ("std.net", "udp_close") => self.call_rt("lityx_rt_net_udp_close", &[CgType::u64()], CgType::Void, args),
                ("std.net", "resolve") => self.call_rt("lityx_rt_net_resolve", &[CgType::Str], CgType::Str, args),
                ("std.net", "ping_tcp") => {
                    let (hv, ht) = self.emit_expr(&args[0])?;
                    let (pv, pt) = self.emit_expr(&args[1])?;
                    let tm = if let Some(te) = args.get(2) {
                        let (tv, tt) = self.emit_expr(te)?;
                        self.coerce_val(tv, &tt, &CgType::i32())
                    } else {
                        lityx_llvm_const_i32(self.raw, 3000)
                    };
                    Ok(self.call_rt_vals("lityx_rt_net_ping_tcp", &[CgType::Str, CgType::u16(), CgType::i32()], CgType::i64(), vec![self.coerce_val(hv, &ht, &CgType::Str), self.coerce_val(pv, &pt, &CgType::u16()), tm]))
                }

                ("std.sys", "rdtsc") => self.call_rt("lityx_rt_rdtsc", &[], CgType::u64(), args),
                ("std.sys", "cpu_pause") => self.call_rt("lityx_rt_cpu_pause", &[], CgType::Void, args),
                ("std.sys", "cpu_halt") => {
                    lityx_llvm_inline_asm(self.raw, c"hlt".as_ptr(), true);
                    Ok((lityx_llvm_const_i64(self.raw, 0), CgType::Void))
                }
                ("std.sys", "cli") => {
                    lityx_llvm_inline_asm(self.raw, c"cli".as_ptr(), true);
                    Ok((lityx_llvm_const_i64(self.raw, 0), CgType::Void))
                }
                ("std.sys", "sti") => {
                    lityx_llvm_inline_asm(self.raw, c"sti".as_ptr(), true);
                    Ok((lityx_llvm_const_i64(self.raw, 0), CgType::Void))
                }
                ("std.sys", "volatile_read_u8") => self.call_rt("lityx_rt_volatile_read_u8", &[CgType::u64()], CgType::u8(), args),
                ("std.sys", "volatile_write_u8") => self.call_rt("lityx_rt_volatile_write_u8", &[CgType::u64(), CgType::u8()], CgType::Void, args),
                ("std.sys", "volatile_read_u32") => self.call_rt("lityx_rt_volatile_read_u32", &[CgType::u64()], CgType::u32(), args),
                ("std.sys", "volatile_write_u32") => self.call_rt("lityx_rt_volatile_write_u32", &[CgType::u64(), CgType::u32()], CgType::Void, args),
                ("std.sys", "volatile_read_u64") => self.call_rt("lityx_rt_volatile_read_u64", &[CgType::u64()], CgType::u64(), args),
                ("std.sys", "volatile_write_u64") => self.call_rt("lityx_rt_volatile_write_u64", &[CgType::u64(), CgType::u64()], CgType::Void, args),

                ("std.str", "len") => {
                    let (sv, st) = self.emit_expr(&args[0])?;
                    let sv = self.coerce_val(sv, &st, &CgType::Str);
                    Ok((lityx_llvm_extract_value(self.raw, sv, 1, c"slen".as_ptr()), CgType::u64()))
                }
                ("std.str", "is_empty") => {
                    let (sv, st) = self.emit_expr(&args[0])?;
                    let sv = self.coerce_val(sv, &st, &CgType::Str);
                    let len = lityx_llvm_extract_value(self.raw, sv, 1, c"slen".as_ptr());
                    let zero = lityx_llvm_const_int(self.raw, self.llvm_type_of(&CgType::u64()), 0, false);
                    Ok((lityx_llvm_binop_ex(self.raw, 5, len, zero, false, true), CgType::Bool))
                }
                ("std.str", "eq" | "concat" | "contains" | "starts_with" | "ends_with") => {
                    let ret = if func_name == "concat" { CgType::Str } else { CgType::Bool };
                    self.call_rt(&format!("lityx_rt_str_{}", func_name), &[CgType::Str, CgType::Str], ret, args)
                }
                ("std.str", "index_of") => {
                    self.call_rt("lityx_rt_str_index_of", &[CgType::Str, CgType::Str], CgType::i64(), args)
                }
                ("std.str", "slice") => {
                    self.call_rt("lityx_rt_str_slice", &[CgType::Str, CgType::u64(), CgType::u64()], CgType::Str, args)
                }
                ("std.str", "to_upper" | "to_lower" | "trim") => {
                    self.call_rt(&format!("lityx_rt_str_{}", func_name), &[CgType::Str], CgType::Str, args)
                }
                ("std.str", "replace") => {
                    self.call_rt("lityx_rt_str_replace", &[CgType::Str, CgType::Str, CgType::Str], CgType::Str, args)
                }
                ("std.str", "repeat") => {
                    self.call_rt("lityx_rt_str_repeat", &[CgType::Str, CgType::i64()], CgType::Str, args)
                }
                ("std.str", "from_int") => self.call_rt("lityx_rt_str_from_i64", &[CgType::i64()], CgType::Str, args),
                ("std.str", "from_float") => self.call_rt("lityx_rt_str_from_f64", &[CgType::f64()], CgType::Str, args),
                ("std.str", "to_int") => self.call_rt("lityx_rt_str_to_i64", &[CgType::Str], CgType::i64(), args),
                ("std.str", "to_float") => self.call_rt("lityx_rt_str_to_f64", &[CgType::Str], CgType::f64(), args),

                ("std.rand", "seed") => self.call_rt("lityx_rt_rand_seed", &[CgType::u64()], CgType::Void, args),
                ("std.rand", "next_u64") => self.call_rt("lityx_rt_rand_next_u64", &[], CgType::u64(), args),
                ("std.rand", "range_i64") => self.call_rt("lityx_rt_rand_range_i64", &[CgType::i64(), CgType::i64()], CgType::i64(), args),
                ("std.rand", "next_f64") => self.call_rt("lityx_rt_rand_next_f64", &[], CgType::f64(), args),

                ("std.ai", "create") => {
                    let (np, nl) = self.emit_str_parts(&args[0])?;
                    let (id, _) = self.call_rt_vals(
                        "lityx_rt_ai_create",
                        &[CgType::ptr_u8(), CgType::u64()],
                        CgType::u64(),
                        vec![np, nl],
                    );
                    let layout = self.structs["AiModel"].clone();
                    let mut agg = lityx_llvm_const_null(layout.llvm_ty);
                    agg = lityx_llvm_insert_value(self.raw, agg, id, 0);
                    Ok((agg, CgType::Struct("AiModel".into())))
                }
                ("std.ai", "create_sized") => {
                    let (np, nl) = self.emit_str_parts(&args[0])?;
                    let (pp, pl) = self.emit_str_parts(&args[1])?;
                    let (id, _) = self.call_rt_vals(
                        "lityx_rt_ai_create_sized",
                        &[CgType::ptr_u8(), CgType::u64(), CgType::ptr_u8(), CgType::u64()],
                        CgType::u64(),
                        vec![np, nl, pp, pl],
                    );
                    let layout = self.structs["AiModel"].clone();
                    let mut agg = lityx_llvm_const_null(layout.llvm_ty);
                    agg = lityx_llvm_insert_value(self.raw, agg, id, 0);
                    Ok((agg, CgType::Struct("AiModel".into())))
                }
                ("std.ai", "set_epochs") => {
                    let (m_val, _) = self.emit_expr(&args[0])?;
                    let mid = lityx_llvm_extract_value(self.raw, m_val, 0, c"mid".as_ptr());
                    let (ep_raw, ept) = self.emit_expr(&args[1])?;
                    let ep = self.coerce_val(ep_raw, &ept, &CgType::i64());
                    Ok(self.call_rt_vals("lityx_rt_ai_set_epochs", &[CgType::u64(), CgType::i64()], CgType::Void, vec![mid, ep]))
                }
                ("std.ai", "set_precision") => {
                    let (m_val, _) = self.emit_expr(&args[0])?;
                    let mid = lityx_llvm_extract_value(self.raw, m_val, 0, c"mid".as_ptr());
                    let (pp, pl) = self.emit_str_parts(&args[1])?;
                    Ok(self.call_rt_vals("lityx_rt_ai_set_precision", &[CgType::u64(), CgType::ptr_u8(), CgType::u64()], CgType::Void, vec![mid, pp, pl]))
                }
                ("std.ai", "set_system") => {
                    let (m_val, _) = self.emit_expr(&args[0])?;
                    let mid = lityx_llvm_extract_value(self.raw, m_val, 0, c"mid".as_ptr());
                    let (sp, sl) = self.emit_str_parts(&args[1])?;
                    Ok(self.call_rt_vals("lityx_rt_ai_set_system", &[CgType::u64(), CgType::ptr_u8(), CgType::u64()], CgType::Void, vec![mid, sp, sl]))
                }
                ("std.ai", "train") => {
                    let (m_val, _) = self.emit_expr(&args[0])?;
                    let mid = lityx_llvm_extract_value(self.raw, m_val, 0, c"mid".as_ptr());
                    let (dp, dl) = self.emit_str_parts(&args[1])?;
                    let (op, ol) = self.emit_str_parts(&args[2])?;
                    Ok(self.call_rt_vals(
                        "lityx_rt_ai_train",
                        &[CgType::u64(), CgType::ptr_u8(), CgType::u64(), CgType::ptr_u8(), CgType::u64()],
                        CgType::Bool,
                        vec![mid, dp, dl, op, ol],
                    ))
                }
                ("std.ai", "train_file") => {
                    let (dp, dl) = self.emit_str_parts(&args[0])?;
                    let (op, ol) = self.emit_str_parts(&args[1])?;
                    Ok(self.call_rt_vals(
                        "lityx_rt_ai_train_file",
                        &[CgType::ptr_u8(), CgType::u64(), CgType::ptr_u8(), CgType::u64()],
                        CgType::Bool,
                        vec![dp, dl, op, ol],
                    ))
                }
                ("std.ai", "load") => {
                    let (lp, ll) = self.emit_str_parts(&args[0])?;
                    let (id, _) = self.call_rt_vals(
                        "lityx_rt_ai_load",
                        &[CgType::ptr_u8(), CgType::u64()],
                        CgType::u64(),
                        vec![lp, ll],
                    );
                    let layout = self.structs["AiModel"].clone();
                    let mut agg = lityx_llvm_const_null(layout.llvm_ty);
                    agg = lityx_llvm_insert_value(self.raw, agg, id, 0);
                    Ok((agg, CgType::Struct("AiModel".into())))
                }
                ("std.ai", "ask") => {
                    let (m_val, _) = self.emit_expr(&args[0])?;
                    let mid = lityx_llvm_extract_value(self.raw, m_val, 0, c"mid".as_ptr());
                    let (pp, pl) = self.emit_str_parts(&args[1])?;
                    Ok(self.call_rt_vals(
                        "lityx_rt_ai_ask",
                        &[CgType::u64(), CgType::ptr_u8(), CgType::u64()],
                        CgType::Str,
                        vec![mid, pp, pl],
                    ))
                }
                ("std.ai", "ask_opts") => {
                    let (m_val, _) = self.emit_expr(&args[0])?;
                    let mid = lityx_llvm_extract_value(self.raw, m_val, 0, c"mid".as_ptr());
                    let (pp, pl) = self.emit_str_parts(&args[1])?;
                    let (mt_raw, mtt) = self.emit_expr(&args[2])?;
                    let mt = self.coerce_val(mt_raw, &mtt, &CgType::i64());
                    let (tp_raw, tpt) = self.emit_expr(&args[3])?;
                    let tp = self.coerce_val(tp_raw, &tpt, &CgType::f64());
                    Ok(self.call_rt_vals(
                        "lityx_rt_ai_ask_opts",
                        &[CgType::u64(), CgType::ptr_u8(), CgType::u64(), CgType::i64(), CgType::f64()],
                        CgType::Str,
                        vec![mid, pp, pl, mt, tp],
                    ))
                }
                ("std.ai", "info") => {
                    let (m_val, _) = self.emit_expr(&args[0])?;
                    let mid = lityx_llvm_extract_value(self.raw, m_val, 0, c"mid".as_ptr());
                    Ok(self.call_rt_vals("lityx_rt_ai_info", &[CgType::u64()], CgType::Str, vec![mid]))
                }
                ("std.ai", "enable" | "deep") => {
                    let is_deep = func_name == "deep";
                    let (m_val, _) = self.emit_expr(&args[0])?;
                    let mid = lityx_llvm_extract_value(self.raw, m_val, 0, c"mid".as_ptr());
                    let deep_v = lityx_llvm_const_int(self.raw, self.llvm_type_of(&CgType::Bool), if is_deep { 1 } else { 0 }, false);
                    let mut last_res = (
                        lityx_llvm_const_int(self.raw, self.llvm_type_of(&CgType::Bool), 1, false),
                        CgType::Bool,
                    );
                    for a in args.iter().skip(1) {
                        let (pp, pl) = self.emit_str_parts(a)?;
                        last_res = self.call_rt_vals(
                            "lityx_rt_ai_enable_pack",
                            &[CgType::u64(), CgType::ptr_u8(), CgType::u64(), CgType::Bool],
                            CgType::Bool,
                            vec![mid, pp, pl, deep_v],
                        );
                    }
                    Ok(last_res)
                }
                ("std.ai", "free") => {
                    let (m_val, _) = self.emit_expr(&args[0])?;
                    let mid = lityx_llvm_extract_value(self.raw, m_val, 0, c"mid".as_ptr());
                    Ok(self.call_rt_vals("lityx_rt_ai_destroy", &[CgType::u64()], CgType::Void, vec![mid]))
                }

                ("std.trainer", "reset") => Ok(self.call_rt_vals("lityx_rt_ai_trainer_reset", &[], CgType::Void, vec![])),
                ("std.trainer", "enable" | "deep") => {
                    let is_deep = func_name == "deep";
                    let deep_v = lityx_llvm_const_int(self.raw, self.llvm_type_of(&CgType::Bool), if is_deep { 1 } else { 0 }, false);
                    let mut last_res = (
                        lityx_llvm_const_int(self.raw, self.llvm_type_of(&CgType::Bool), 1, false),
                        CgType::Bool,
                    );
                    for a in args {
                        let (pp, pl) = self.emit_str_parts(a)?;
                        last_res = self.call_rt_vals(
                            "lityx_rt_ai_trainer_enable",
                            &[CgType::ptr_u8(), CgType::u64(), CgType::Bool],
                            CgType::Bool,
                            vec![pp, pl, deep_v],
                        );
                    }
                    Ok(last_res)
                }
                ("std.trainer", "set_name") => {
                    let (np, nl) = self.emit_str_parts(&args[0])?;
                    Ok(self.call_rt_vals("lityx_rt_ai_trainer_set_name", &[CgType::ptr_u8(), CgType::u64()], CgType::Void, vec![np, nl]))
                }
                ("std.trainer", "set_preset") => {
                    let (pp, pl) = self.emit_str_parts(&args[0])?;
                    Ok(self.call_rt_vals("lityx_rt_ai_trainer_set_preset", &[CgType::ptr_u8(), CgType::u64()], CgType::Void, vec![pp, pl]))
                }
                ("std.trainer", "set_epochs") => {
                    let (ep_raw, ept) = self.emit_expr(&args[0])?;
                    let ep = self.coerce_val(ep_raw, &ept, &CgType::i64());
                    Ok(self.call_rt_vals("lityx_rt_ai_trainer_set_epochs", &[CgType::i64()], CgType::Void, vec![ep]))
                }
                ("std.trainer", "set_precision") => {
                    let (pp, pl) = self.emit_str_parts(&args[0])?;
                    Ok(self.call_rt_vals("lityx_rt_ai_trainer_set_precision", &[CgType::ptr_u8(), CgType::u64()], CgType::Void, vec![pp, pl]))
                }
                ("std.trainer", "set_system") => {
                    let (sp, sl) = self.emit_str_parts(&args[0])?;
                    Ok(self.call_rt_vals("lityx_rt_ai_trainer_set_system", &[CgType::ptr_u8(), CgType::u64()], CgType::Void, vec![sp, sl]))
                }
                ("std.trainer", "train") => {
                    let empty_expr = Expr {
                        kind: ExprKind::Str(String::new()),
                        span: lityx_span::Span::default(),
                    };
                    let (dp, dl, op, ol) = match args.len() {
                        0 => {
                            let (ep, el) = self.emit_str_parts(&empty_expr)?;
                            (ep, el, ep, el)
                        }
                        1 => {
                            let is_lai = matches!(&args[0].kind, ExprKind::Str(s) if s.to_ascii_lowercase().ends_with(".lai"));
                            if is_lai {
                                let (ep, el) = self.emit_str_parts(&empty_expr)?;
                                let (p, l) = self.emit_str_parts(&args[0])?;
                                (ep, el, p, l)
                            } else {
                                let (p, l) = self.emit_str_parts(&args[0])?;
                                let (ep, el) = self.emit_str_parts(&empty_expr)?;
                                (p, l, ep, el)
                            }
                        }
                        _ => {
                            let (p0, l0) = self.emit_str_parts(&args[0])?;
                            let (p1, l1) = self.emit_str_parts(&args[1])?;
                            (p0, l0, p1, l1)
                        }
                    };
                    Ok(self.call_rt_vals(
                        "lityx_rt_ai_trainer_train",
                        &[CgType::ptr_u8(), CgType::u64(), CgType::ptr_u8(), CgType::u64()],
                        CgType::Bool,
                        vec![dp, dl, op, ol],
                    ))
                }
                ("std.trainer", "ask") => {
                    let (pp, pl) = self.emit_str_parts(&args[0])?;
                    Ok(self.call_rt_vals("lityx_rt_ai_trainer_ask", &[CgType::ptr_u8(), CgType::u64()], CgType::Str, vec![pp, pl]))
                }
                ("std.trainer", "info") => Ok(self.call_rt_vals("lityx_rt_ai_trainer_info", &[], CgType::Str, vec![])),

                _ => Err(format!("Unsupported standard library call '{}.{}'", mod_path, func_name)),
            }
        }
    }

    pub fn emit_ir(&self, opt: OptLevel) -> Result<String, String> {
        unsafe {
            let mut err_ptr: *mut c_char = std::ptr::null_mut();
            if !lityx_llvm_optimize(self.raw, opt, &mut err_ptr) {
                let msg = CStr::from_ptr(err_ptr).to_string_lossy().into_owned();
                lityx_llvm_free_string(err_ptr);
                return Err(msg);
            }
            let ir_ptr = lityx_llvm_emit_ir_string(self.raw);
            let ir = CStr::from_ptr(ir_ptr).to_string_lossy().into_owned();
            lityx_llvm_free_string(ir_ptr);
            Ok(ir)
        }
    }

    pub fn emit_object(&self, path: &Path, opt: OptLevel) -> Result<(), String> {
        unsafe {
            let cpath = CString::new(path.to_string_lossy().as_ref()).unwrap();
            let mut err_ptr: *mut c_char = std::ptr::null_mut();
            if !lityx_llvm_emit_object(self.raw, cpath.as_ptr(), opt, &mut err_ptr) {
                let msg = CStr::from_ptr(err_ptr).to_string_lossy().into_owned();
                lityx_llvm_free_string(err_ptr);
                return Err(msg);
            }
            Ok(())
        }
    }

    pub fn emit_asm(&self, path: &Path, opt: OptLevel) -> Result<(), String> {
        unsafe {
            let cpath = CString::new(path.to_string_lossy().as_ref()).unwrap();
            let mut err_ptr: *mut c_char = std::ptr::null_mut();
            if !lityx_llvm_emit_asm(self.raw, cpath.as_ptr(), opt, &mut err_ptr) {
                let msg = CStr::from_ptr(err_ptr).to_string_lossy().into_owned();
                lityx_llvm_free_string(err_ptr);
                return Err(msg);
            }
            Ok(())
        }
    }

    pub fn jit_run(self, opt: OptLevel) -> Result<i32, String> {
        unsafe {
            let mut err_ptr: *mut c_char = std::ptr::null_mut();
            let exit_code = lityx_llvm_jit_run_main(self.raw, opt, &mut err_ptr);
            if !err_ptr.is_null() {
                let msg = CStr::from_ptr(err_ptr).to_string_lossy().into_owned();
                lityx_llvm_free_string(err_ptr);
                return Err(msg);
            }
            Ok(exit_code)
        }
    }
}

impl Drop for LlvmCodegen {
    fn drop(&mut self) {
        unsafe {
            if !self.raw.is_null() {
                lityx_llvm_module_destroy(self.raw);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::CgType;

    #[test]
    fn cg_type_signedness_checks() {
        assert!(CgType::i64().is_signed());
        assert!(!CgType::i64().is_unsigned());
        assert!(CgType::u32().is_unsigned());
        assert!(!CgType::u32().is_signed());
        assert!(CgType::f64().is_float());
        assert!(!CgType::Str.is_int());
    }
}
