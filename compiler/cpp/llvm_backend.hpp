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
LityxLlvmType* lityx_llvm_ty_struct(
    LityxLlvmModule* mod,
    const char* name,
    LityxLlvmType** field_tys,
    size_t field_count,
    bool is_packed);
LityxLlvmType* lityx_llvm_ty_array(LityxLlvmModule* mod, LityxLlvmType* elem_ty, uint64_t count);

// Type inspection & layout metrics
LityxLlvmType* lityx_llvm_val_type(LityxLlvmValue* val);
bool lityx_llvm_ty_is_void(LityxLlvmType* ty);
bool lityx_llvm_ty_is_ptr(LityxLlvmType* ty);
bool lityx_llvm_ty_is_int(LityxLlvmType* ty);
bool lityx_llvm_ty_is_float(LityxLlvmType* ty);
unsigned lityx_llvm_ty_int_bits(LityxLlvmType* ty);
uint64_t lityx_llvm_sizeof(LityxLlvmModule* mod, LityxLlvmType* ty);
uint64_t lityx_llvm_alignof(LityxLlvmModule* mod, LityxLlvmType* ty);

// Function & basic block construction
LityxLlvmFunction* lityx_llvm_declare_func(
    LityxLlvmModule* mod,
    const char* name,
    LityxLlvmType* ret_ty,
    LityxLlvmType** param_tys,
    size_t param_count,
    bool is_external);
LityxLlvmFunction* lityx_llvm_get_func(LityxLlvmModule* mod, const char* name);
void lityx_llvm_set_section(LityxLlvmFunction* fn, const char* section);

LityxLlvmBlock* lityx_llvm_append_block(LityxLlvmModule* mod, LityxLlvmFunction* fn, const char* name);
void lityx_llvm_position_at_end(LityxLlvmModule* mod, LityxLlvmBlock* bb);
bool lityx_llvm_block_has_terminator(LityxLlvmModule* mod);

// Constants, globals & values
LityxLlvmValue* lityx_llvm_const_i32(LityxLlvmModule* mod, int32_t val);
LityxLlvmValue* lityx_llvm_const_i64(LityxLlvmModule* mod, int64_t val);
LityxLlvmValue* lityx_llvm_const_int(LityxLlvmModule* mod, LityxLlvmType* ty, uint64_t val, bool is_signed);
LityxLlvmValue* lityx_llvm_const_f64(LityxLlvmModule* mod, double val);
LityxLlvmValue* lityx_llvm_const_fp(LityxLlvmModule* mod, LityxLlvmType* ty, double val);
LityxLlvmValue* lityx_llvm_const_bool(LityxLlvmModule* mod, bool val);
LityxLlvmValue* lityx_llvm_const_null(LityxLlvmType* ty);
LityxLlvmValue* lityx_llvm_undef(LityxLlvmType* ty);
LityxLlvmValue* lityx_llvm_const_str_slice(LityxLlvmModule* mod, const char* text, size_t len);
LityxLlvmValue* lityx_llvm_func_param(LityxLlvmFunction* fn, size_t idx);
LityxLlvmValue* lityx_llvm_declare_global(
    LityxLlvmModule* mod,
    const char* name,
    LityxLlvmType* ty,
    LityxLlvmValue* init_val,
    bool is_const);

// Memory, aggregate & arithmetic instructions
LityxLlvmValue* lityx_llvm_alloca(LityxLlvmModule* mod, LityxLlvmType* ty, const char* name);
LityxLlvmValue* lityx_llvm_alloca_entry(LityxLlvmModule* mod, LityxLlvmFunction* fn, LityxLlvmType* ty, const char* name);
void lityx_llvm_store(LityxLlvmModule* mod, LityxLlvmValue* val, LityxLlvmValue* ptr);
LityxLlvmValue* lityx_llvm_load(LityxLlvmModule* mod, LityxLlvmType* ty, LityxLlvmValue* ptr, const char* name);
LityxLlvmValue* lityx_llvm_struct_gep(
    LityxLlvmModule* mod,
    LityxLlvmType* struct_ty,
    LityxLlvmValue* ptr,
    unsigned field_idx,
    const char* name);
LityxLlvmValue* lityx_llvm_array_gep(
    LityxLlvmModule* mod,
    LityxLlvmType* array_ty,
    LityxLlvmValue* ptr,
    LityxLlvmValue* idx,
    const char* name);
LityxLlvmValue* lityx_llvm_ptr_gep(
    LityxLlvmModule* mod,
    LityxLlvmType* elem_ty,
    LityxLlvmValue* ptr,
    LityxLlvmValue* idx,
    const char* name);
LityxLlvmValue* lityx_llvm_insert_value(
    LityxLlvmModule* mod,
    LityxLlvmValue* agg,
    LityxLlvmValue* val,
    unsigned idx);
LityxLlvmValue* lityx_llvm_extract_value(
    LityxLlvmModule* mod,
    LityxLlvmValue* agg,
    unsigned idx,
    const char* name);

LityxLlvmValue* lityx_llvm_binop(
    LityxLlvmModule* mod,
    int op_code,
    LityxLlvmValue* lhs,
    LityxLlvmValue* rhs,
    bool is_float);
LityxLlvmValue* lityx_llvm_binop_ex(
    LityxLlvmModule* mod,
    int op_code,
    LityxLlvmValue* lhs,
    LityxLlvmValue* rhs,
    bool is_float,
    bool is_unsigned);
LityxLlvmValue* lityx_llvm_unop(
    LityxLlvmModule* mod,
    int op_code,
    LityxLlvmValue* val,
    bool is_float);
LityxLlvmValue* lityx_llvm_cast(
    LityxLlvmModule* mod,
    LityxLlvmValue* val,
    LityxLlvmType* target_ty,
    bool src_is_signed,
    bool dst_is_signed);
LityxLlvmValue* lityx_llvm_select(
    LityxLlvmModule* mod,
    LityxLlvmValue* cond,
    LityxLlvmValue* true_val,
    LityxLlvmValue* false_val,
    const char* name);

LityxLlvmValue* lityx_llvm_call(
    LityxLlvmModule* mod,
    LityxLlvmFunction* fn,
    LityxLlvmValue** args,
    size_t arg_count,
    const char* name);

void lityx_llvm_br(LityxLlvmModule* mod, LityxLlvmBlock* dest);
void lityx_llvm_br_if_unterminated(LityxLlvmModule* mod, LityxLlvmBlock* dest);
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
