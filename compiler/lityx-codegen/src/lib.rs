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
    fn lityx_llvm_declare_func(
        m: *mut LityxLlvmModule,
        name: *const c_char,
        ret: *mut LityxLlvmType,
        params: *mut *mut LityxLlvmType,
        count: usize,
        is_external: bool,
    ) -> *mut LityxLlvmFunction;
    fn lityx_llvm_append_block(
        m: *mut LityxLlvmModule,
        f: *mut LityxLlvmFunction,
        name: *const c_char,
    ) -> *mut LityxLlvmBlock;
    fn lityx_llvm_position_at_end(m: *mut LityxLlvmModule, bb: *mut LityxLlvmBlock);
    fn lityx_llvm_const_i32(m: *mut LityxLlvmModule, val: i32) -> *mut LityxLlvmValue;
    fn lityx_llvm_const_i64(m: *mut LityxLlvmModule, val: i64) -> *mut LityxLlvmValue;
    fn lityx_llvm_const_f64(m: *mut LityxLlvmModule, val: f64) -> *mut LityxLlvmValue;
    fn lityx_llvm_const_bool(m: *mut LityxLlvmModule, val: bool) -> *mut LityxLlvmValue;
    fn lityx_llvm_const_str_slice(
        m: *mut LityxLlvmModule,
        text: *const c_char,
        len: usize,
    ) -> *mut LityxLlvmValue;
    fn lityx_llvm_func_param(f: *mut LityxLlvmFunction, idx: usize) -> *mut LityxLlvmValue;
    fn lityx_llvm_alloca(
        m: *mut LityxLlvmModule,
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
    fn lityx_llvm_binop(
        m: *mut LityxLlvmModule,
        op: i32,
        lhs: *mut LityxLlvmValue,
        rhs: *mut LityxLlvmValue,
        is_float: bool,
    ) -> *mut LityxLlvmValue;
    fn lityx_llvm_call(
        m: *mut LityxLlvmModule,
        f: *mut LityxLlvmFunction,
        args: *mut *mut LityxLlvmValue,
        count: usize,
        name: *const c_char,
    ) -> *mut LityxLlvmValue;
    fn lityx_llvm_br(m: *mut LityxLlvmModule, dest: *mut LityxLlvmBlock);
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

#[derive(Clone, Copy)]
enum ValKind {
    Int,
    Float,
    Bool,
    Str,
}

#[derive(Clone)]
struct LocalSlot {
    ptr: *mut LityxLlvmValue,
    ty: *mut LityxLlvmType,
    kind: ValKind,
}

pub struct LlvmCodegen {
    raw: *mut LityxLlvmModule,
    functions: HashMap<String, *mut LityxLlvmFunction>,
    locals: HashMap<String, LocalSlot>,
}

impl LlvmCodegen {
    pub fn compile_module(module: &Module) -> Result<Self, String> {
        let name = module.package.path.join(".");
        let c_name = CString::new(name).unwrap();
        let raw = unsafe { lityx_llvm_module_create(c_name.as_ptr()) };

        let mut cg = Self {
            raw,
            functions: HashMap::new(),
            locals: HashMap::new(),
        };
        cg.declare_runtime_intrinsics();
        cg.lower_module(module)?;
        Ok(cg)
    }

    fn declare_runtime_intrinsics(&mut self) {
        unsafe {
            let void_ty = lityx_llvm_ty_void(self.raw);
            let i64_ty = lityx_llvm_ty_int(self.raw, 64);
            let f64_ty = lityx_llvm_ty_f64(self.raw);
            let str_ty = lityx_llvm_ty_str(self.raw);

            let mut p_str = [str_ty];
            let print_str = lityx_llvm_declare_func(
                self.raw,
                c"lityx_rt_print_slice".as_ptr(),
                void_ty,
                p_str.as_mut_ptr(),
                1,
                true,
            );
            let println_str = lityx_llvm_declare_func(
                self.raw,
                c"lityx_rt_println_slice".as_ptr(),
                void_ty,
                p_str.as_mut_ptr(),
                1,
                true,
            );
            let mut p_i64 = [i64_ty];
            let print_i64 = lityx_llvm_declare_func(
                self.raw,
                c"lityx_rt_print_i64".as_ptr(),
                void_ty,
                p_i64.as_mut_ptr(),
                1,
                true,
            );
            let mut p_f64 = [f64_ty];
            let print_f64 = lityx_llvm_declare_func(
                self.raw,
                c"lityx_rt_print_f64".as_ptr(),
                void_ty,
                p_f64.as_mut_ptr(),
                1,
                true,
            );

            self.functions.insert("__rt_print_str".into(), print_str);
            self.functions.insert("__rt_println_str".into(), println_str);
            self.functions.insert("__rt_print_i64".into(), print_i64);
            self.functions.insert("__rt_print_f64".into(), print_f64);
        }
    }

    fn llvm_type(&self, ty: &TypeExpr) -> (*mut LityxLlvmType, ValKind) {
        unsafe {
            match &ty.kind {
                TypeKind::Void => (lityx_llvm_ty_void(self.raw), ValKind::Int),
                TypeKind::Pointer { .. } => (lityx_llvm_ty_ptr(self.raw), ValKind::Int),
                TypeKind::Named(n) => match n.as_str() {
                    "i8" | "u8" | "byte" => (lityx_llvm_ty_int(self.raw, 8), ValKind::Int),
                    "i16" | "u16" => (lityx_llvm_ty_int(self.raw, 16), ValKind::Int),
                    "i32" | "u32" | "char" => (lityx_llvm_ty_int(self.raw, 32), ValKind::Int),
                    "i64" | "u64" | "isize" | "usize" => (lityx_llvm_ty_int(self.raw, 64), ValKind::Int),
                    "f32" => (lityx_llvm_ty_f32(self.raw), ValKind::Float),
                    "f64" => (lityx_llvm_ty_f64(self.raw), ValKind::Float),
                    "bool" => (lityx_llvm_ty_bool(self.raw), ValKind::Bool),
                    "str" => (lityx_llvm_ty_str(self.raw), ValKind::Str),
                    _ => (lityx_llvm_ty_i64_fallback(self.raw), ValKind::Int),
                },
                _ => (lityx_llvm_ty_int(self.raw, 64), ValKind::Int),
            }
        }
    }

    fn lower_module(&mut self, module: &Module) -> Result<(), String> {
        let mut top_level_stmts = Vec::new();
        let mut has_explicit_main = false;

        // Pass 1: declare all functions & extern functions
        for item in &module.items {
            match item {
                TopLevelItem::Function(f) => {
                    if f.name == "main" {
                        has_explicit_main = true;
                    }
                    self.declare_function(f);
                }
                TopLevelItem::ExternFunc(ef) => self.declare_extern(ef),
                _ => {}
            }
        }

        // Pass 2: emit function bodies & collect top-level statements
        for item in &module.items {
            match item {
                TopLevelItem::Function(f) => self.emit_function(f)?,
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
                for s in &top_level_stmts {
                    self.emit_stmt(main_fn, s)?;
                }
                lityx_llvm_ret(self.raw, lityx_llvm_const_i32(self.raw, 0));
            }
        }

        Ok(())
    }

    fn declare_function(&mut self, f: &FunctionDecl) {
        unsafe {
            let mut param_tys: Vec<*mut LityxLlvmType> =
                f.params.iter().map(|p| self.llvm_type(&p.ty).0).collect();
            let ret_ty = f
                .return_type
                .as_ref()
                .map(|t| self.llvm_type(t).0)
                .unwrap_or_else(|| lityx_llvm_ty_void(self.raw));
            let cname = CString::new(f.name.as_str()).unwrap();
            let fn_ptr = lityx_llvm_declare_func(
                self.raw,
                cname.as_ptr(),
                ret_ty,
                param_tys.as_mut_ptr(),
                param_tys.len(),
                false,
            );
            self.functions.insert(f.name.clone(), fn_ptr);
        }
    }

    fn declare_extern(&mut self, ef: &ExternFuncDecl) {
        unsafe {
            let mut param_tys: Vec<*mut LityxLlvmType> =
                ef.params.iter().map(|p| self.llvm_type(&p.ty).0).collect();
            let ret_ty = ef
                .return_type
                .as_ref()
                .map(|t| self.llvm_type(t).0)
                .unwrap_or_else(|| lityx_llvm_ty_void(self.raw));
            let cname = CString::new(ef.name.as_str()).unwrap();
            let fn_ptr = lityx_llvm_declare_func(
                self.raw,
                cname.as_ptr(),
                ret_ty,
                param_tys.as_mut_ptr(),
                param_tys.len(),
                true,
            );
            self.functions.insert(ef.name.clone(), fn_ptr);
        }
    }

    fn emit_function(&mut self, f: &FunctionDecl) -> Result<(), String> {
        let fn_ptr = self.functions[&f.name];
        unsafe {
            let entry = lityx_llvm_append_block(self.raw, fn_ptr, c"entry".as_ptr());
            lityx_llvm_position_at_end(self.raw, entry);
            self.locals.clear();

            for (i, p) in f.params.iter().enumerate() {
                let (ty, kind) = self.llvm_type(&p.ty);
                let cname = CString::new(p.name.as_str()).unwrap();
                let slot = lityx_llvm_alloca(self.raw, ty, cname.as_ptr());
                let arg = lityx_llvm_func_param(fn_ptr, i);
                lityx_llvm_store(self.raw, arg, slot);
                self.locals.insert(p.name.clone(), LocalSlot { ptr: slot, ty, kind });
            }

            let mut returned = false;
            for s in &f.body.stmts {
                if matches!(s.kind, StmtKind::Return(_)) {
                    returned = true;
                }
                self.emit_stmt(fn_ptr, s)?;
            }

            if !returned && f.return_type.is_none() {
                lityx_llvm_ret_void(self.raw);
            }
        }
        Ok(())
    }

    fn emit_stmt(&mut self, fn_ptr: *mut LityxLlvmFunction, stmt: &Stmt) -> Result<(), String> {
        unsafe {
            match &stmt.kind {
                StmtKind::Let { name, ty, init, .. } => {
                    let (val, val_kind) = self.emit_expr(init)?;
                    let (llvm_ty, kind) = if let Some(t) = ty {
                        self.llvm_type(t)
                    } else {
                        let t = match val_kind {
                            ValKind::Int => lityx_llvm_ty_int(self.raw, 64),
                            ValKind::Float => lityx_llvm_ty_f64(self.raw),
                            ValKind::Bool => lityx_llvm_ty_bool(self.raw),
                            ValKind::Str => lityx_llvm_ty_str(self.raw),
                        };
                        (t, val_kind)
                    };
                    let cname = CString::new(name.as_str()).unwrap();
                    let slot = lityx_llvm_alloca(self.raw, llvm_ty, cname.as_ptr());
                    lityx_llvm_store(self.raw, val, slot);
                    self.locals.insert(name.clone(), LocalSlot { ptr: slot, ty: llvm_ty, kind });
                }
                StmtKind::Assign { target, value, .. } => {
                    if let ExprKind::Ident(name) = &target.kind {
                        if let Some(slot) = self.locals.get(name).cloned() {
                            let (val, _) = self.emit_expr(value)?;
                            lityx_llvm_store(self.raw, val, slot.ptr);
                        }
                    }
                }
                StmtKind::Expr(e) => {
                    self.emit_expr(e)?;
                }
                StmtKind::Return(val) => {
                    if let Some(v) = val {
                        let (rv, _) = self.emit_expr(v)?;
                        lityx_llvm_ret(self.raw, rv);
                    } else {
                        lityx_llvm_ret_void(self.raw);
                    }
                }
                StmtKind::If {
                    cond,
                    then_block,
                    else_block,
                } => {
                    let (cond_val, _) = self.emit_expr(cond)?;
                    let then_bb = lityx_llvm_append_block(self.raw, fn_ptr, c"if.then".as_ptr());
                    let else_bb = lityx_llvm_append_block(self.raw, fn_ptr, c"if.else".as_ptr());
                    let merge_bb = lityx_llvm_append_block(self.raw, fn_ptr, c"if.merge".as_ptr());
                    lityx_llvm_cond_br(self.raw, cond_val, then_bb, else_bb);

                    lityx_llvm_position_at_end(self.raw, then_bb);
                    for s in &then_block.stmts {
                        self.emit_stmt(fn_ptr, s)?;
                    }
                    lityx_llvm_br(self.raw, merge_bb);

                    lityx_llvm_position_at_end(self.raw, else_bb);
                    if let Some(eb) = else_block {
                        for s in &eb.stmts {
                            self.emit_stmt(fn_ptr, s)?;
                        }
                    }
                    lityx_llvm_br(self.raw, merge_bb);
                    lityx_llvm_position_at_end(self.raw, merge_bb);
                }
                StmtKind::While { cond, body } => {
                    let cond_bb = lityx_llvm_append_block(self.raw, fn_ptr, c"while.cond".as_ptr());
                    let body_bb = lityx_llvm_append_block(self.raw, fn_ptr, c"while.body".as_ptr());
                    let exit_bb = lityx_llvm_append_block(self.raw, fn_ptr, c"while.exit".as_ptr());
                    lityx_llvm_br(self.raw, cond_bb);

                    lityx_llvm_position_at_end(self.raw, cond_bb);
                    let (c_val, _) = self.emit_expr(cond)?;
                    lityx_llvm_cond_br(self.raw, c_val, body_bb, exit_bb);

                    lityx_llvm_position_at_end(self.raw, body_bb);
                    for s in &body.stmts {
                        self.emit_stmt(fn_ptr, s)?;
                    }
                    lityx_llvm_br(self.raw, cond_bb);
                    lityx_llvm_position_at_end(self.raw, exit_bb);
                }
                StmtKind::Unsafe(block) => {
                    for s in &block.stmts {
                        self.emit_stmt(fn_ptr, s)?;
                    }
                }
                StmtKind::InlineAsm {
                    volatile,
                    instructions,
                } => {
                    let joined = instructions.join("\n");
                    let c_asm = CString::new(joined).unwrap();
                    lityx_llvm_inline_asm(self.raw, c_asm.as_ptr(), *volatile);
                }
                _ => {}
            }
        }
        Ok(())
    }

    fn emit_expr(&mut self, expr: &Expr) -> Result<(*mut LityxLlvmValue, ValKind), String> {
        unsafe {
            match &expr.kind {
                ExprKind::Int(v) => Ok((lityx_llvm_const_i64(self.raw, *v as i64), ValKind::Int)),
                ExprKind::Float(v) => Ok((lityx_llvm_const_f64(self.raw, *v), ValKind::Float)),
                ExprKind::Bool(b) => Ok((lityx_llvm_const_bool(self.raw, *b), ValKind::Bool)),
                ExprKind::Str(s) => {
                    let c_s = CString::new(s.as_str()).unwrap();
                    Ok((
                        lityx_llvm_const_str_slice(self.raw, c_s.as_ptr(), s.len()),
                        ValKind::Str,
                    ))
                }
                ExprKind::Ident(name) => {
                    let slot = self
                        .locals
                        .get(name)
                        .ok_or_else(|| format!("Unknown variable '{}' during codegen", name))?;
                    let cname = CString::new(name.as_str()).unwrap();
                    let val = lityx_llvm_load(self.raw, slot.ty, slot.ptr, cname.as_ptr());
                    Ok((val, slot.kind))
                }
                ExprKind::Binary { op, left, right } => {
                    let (lv, lk) = self.emit_expr(left)?;
                    let (rv, _) = self.emit_expr(right)?;
                    let is_float = matches!(lk, ValKind::Float);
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
                        ValKind::Bool
                    } else {
                        lk
                    };
                    Ok((lityx_llvm_binop(self.raw, code, lv, rv, is_float), res_kind))
                }
                ExprKind::Call { callee, args } => {
                    if let ExprKind::Ident(name) = &callee.kind {
                        if name == "print" || name == "println" {
                            for arg in args {
                                let (av, ak) = self.emit_expr(arg)?;
                                let rt_fn = match ak {
                                    ValKind::Str => {
                                        if name == "println" {
                                            self.functions["__rt_println_str"]
                                        } else {
                                            self.functions["__rt_print_str"]
                                        }
                                    }
                                    ValKind::Float => self.functions["__rt_print_f64"],
                                    _ => self.functions["__rt_print_i64"],
                                };
                                let mut call_args = [av];
                                lityx_llvm_call(
                                    self.raw,
                                    rt_fn,
                                    call_args.as_mut_ptr(),
                                    1,
                                    c"".as_ptr(),
                                );
                            }
                            return Ok((lityx_llvm_const_i64(self.raw, 0), ValKind::Int));
                        }

                        if let Some(&fn_ptr) = self.functions.get(name) {
                            let mut call_args = Vec::with_capacity(args.len());
                            for a in args {
                                call_args.push(self.emit_expr(a)?.0);
                            }
                            let res = lityx_llvm_call(
                                self.raw,
                                fn_ptr,
                                call_args.as_mut_ptr(),
                                call_args.len(),
                                c"call".as_ptr(),
                            );
                            return Ok((res, ValKind::Int));
                        }
                    }
                    Err("Unsupported call target in LLVM codegen".to_string())
                }
                _ => Ok((lityx_llvm_const_i64(self.raw, 0), ValKind::Int)),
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

unsafe fn lityx_llvm_ty_i64_fallback(m: *mut LityxLlvmModule) -> *mut LityxLlvmType {
    lityx_llvm_ty_int(m, 64)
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
