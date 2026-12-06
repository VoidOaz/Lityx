#ifndef LITYX_LLVM_BACKEND_HPP
#define LITYX_LLVM_BACKEND_HPP

#include <cstddef>
#include <cstdint>

extern "C" {

typedef struct LityxLlvmModule LityxLlvmModule;
typedef struct LityxLlvmFunction LityxLlvmFunction;
typedef struct LityxLlvmBlock LityxLlvmBlock;
typedef struct LityxLlvmValue LityxLlvmValue;
typedef struct LityxLlvmType LityxLlvmType;

enum LityxOptLevel : int {
    LITYX_OPT_O0 = 0,
    LITYX_OPT_O1 = 1,
    LITYX_OPT_O2 = 2,
    LITYX_OPT_O3 = 3,
};

LityxLlvmModule* lityx_llvm_module_create(const char* module_name);
void lityx_llvm_module_destroy(LityxLlvmModule* mod);

// Primitive & composite LLVM type constructors
LityxLlvmType* lityx_llvm_ty_void(LityxLlvmModule* mod);
LityxLlvmType* lityx_llvm_ty_bool(LityxLlvmModule* mod);
LityxLlvmType* lityx_llvm_ty_int(LityxLlvmModule* mod, unsigned bits);
LityxLlvmType* lityx_llvm_ty_f32(LityxLlvmModule* mod);
LityxLlvmType* lityx_llvm_ty_f64(LityxLlvmModule* mod);
LityxLlvmType* lityx_llvm_ty_ptr(LityxLlvmModule* mod);
LityxLlvmType* lityx_llvm_ty_str(LityxLlvmModule* mod);

// Function & basic block construction
LityxLlvmFunction* lityx_llvm_declare_func(
    LityxLlvmModule* mod,
    const char* name,
    LityxLlvmType* ret_ty,
    LityxLlvmType** param_tys,
    size_t param_count,
    bool is_external);

LityxLlvmBlock* lityx_llvm_append_block(LityxLlvmModule* mod, LityxLlvmFunction* fn, const char* name);
void lityx_llvm_position_at_end(LityxLlvmModule* mod, LityxLlvmBlock* bb);

// Constants & values
LityxLlvmValue* lityx_llvm_const_i32(LityxLlvmModule* mod, int32_t val);
LityxLlvmValue* lityx_llvm_const_i64(LityxLlvmModule* mod, int64_t val);
LityxLlvmValue* lityx_llvm_const_f64(LityxLlvmModule* mod, double val);
LityxLlvmValue* lityx_llvm_const_bool(LityxLlvmModule* mod, bool val);
LityxLlvmValue* lityx_llvm_const_str_slice(LityxLlvmModule* mod, const char* text, size_t len);
LityxLlvmValue* lityx_llvm_func_param(LityxLlvmFunction* fn, size_t idx);

// Memory & arithmetic instructions
LityxLlvmValue* lityx_llvm_alloca(LityxLlvmModule* mod, LityxLlvmType* ty, const char* name);
void lityx_llvm_store(LityxLlvmModule* mod, LityxLlvmValue* val, LityxLlvmValue* ptr);
LityxLlvmValue* lityx_llvm_load(LityxLlvmModule* mod, LityxLlvmType* ty, LityxLlvmValue* ptr, const char* name);

LityxLlvmValue* lityx_llvm_binop(
    LityxLlvmModule* mod,
    int op_code,
    LityxLlvmValue* lhs,
    LityxLlvmValue* rhs,
    bool is_float);

LityxLlvmValue* lityx_llvm_call(
    LityxLlvmModule* mod,
    LityxLlvmFunction* fn,
    LityxLlvmValue** args,
    size_t arg_count,
    const char* name);

void lityx_llvm_br(LityxLlvmModule* mod, LityxLlvmBlock* dest);
void lityx_llvm_cond_br(LityxLlvmModule* mod, LityxLlvmValue* cond, LityxLlvmBlock* then_bb, LityxLlvmBlock* else_bb);
void lityx_llvm_inline_asm(LityxLlvmModule* mod, const char* asm_str, bool has_side_effects);
void lityx_llvm_ret(LityxLlvmModule* mod, LityxLlvmValue* val);
void lityx_llvm_ret_void(LityxLlvmModule* mod);

// Optimization, IR/ASM emission, AOT linking, and ORC LLJIT execution
bool lityx_llvm_optimize(LityxLlvmModule* mod, LityxOptLevel opt_level, char** out_err);
char* lityx_llvm_emit_ir_string(LityxLlvmModule* mod);
void lityx_llvm_free_string(char* str);
bool lityx_llvm_emit_object(LityxLlvmModule* mod, const char* obj_path, LityxOptLevel opt_level, char** out_err);
bool lityx_llvm_emit_asm(LityxLlvmModule* mod, const char* asm_path, LityxOptLevel opt_level, char** out_err);
int32_t lityx_llvm_jit_run_main(LityxLlvmModule* mod, LityxOptLevel opt_level, char** out_err);

} // extern "C"

#endif // LITYX_LLVM_BACKEND_HPP
