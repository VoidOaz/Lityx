#include "llvm_backend.hpp"

#include <llvm/ExecutionEngine/Orc/LLJIT.h>
#include <llvm/IR/BasicBlock.h>
#include <llvm/IR/Constants.h>
#include <llvm/IR/DataLayout.h>
#include <llvm/IR/DerivedTypes.h>
#include <llvm/IR/Function.h>
#include <llvm/IR/GlobalVariable.h>
#include <llvm/IR/IRBuilder.h>
#include <llvm/IR/InlineAsm.h>
#include <llvm/IR/LLVMContext.h>
#include <llvm/IR/LegacyPassManager.h>
#include <llvm/IR/Module.h>
#include <llvm/IR/Verifier.h>
#include <llvm/MC/TargetRegistry.h>
#include <llvm/Passes/PassBuilder.h>
#include <llvm/Support/FileSystem.h>
#include <llvm/Support/TargetSelect.h>
#include <llvm/Support/raw_ostream.h>
#include <llvm/Target/TargetMachine.h>
#include <llvm/Target/TargetOptions.h>
#include <llvm/TargetParser/Host.h>

#include <cstdlib>
#include <cstring>
#include <memory>
#include <mutex>
#include <string>
#include <vector>

struct LityxLlvmModule {
    std::unique_ptr<llvm::LLVMContext> ctx;
    std::unique_ptr<llvm::Module> mod;
    std::unique_ptr<llvm::IRBuilder<>> builder;
    llvm::StructType* str_slice_ty = nullptr;
    uint64_t next_str_id = 0;
};

namespace {

std::once_flag g_llvm_init_flag;

void ensure_llvm_initialized() {
    std::call_once(g_llvm_init_flag, []() {
        llvm::InitializeNativeTarget();
        llvm::InitializeNativeTargetAsmPrinter();
        llvm::InitializeNativeTargetAsmParser();
    });
}

char* dup_cstr(const std::string& s) {
    char* p = static_cast<char*>(std::malloc(s.size() + 1));
    if (p) {
        std::memcpy(p, s.c_str(), s.size() + 1);
    }
    return p;
}

llvm::OptimizationLevel map_opt_level(LityxOptLevel level) {
    switch (level) {
        case LITYX_OPT_O0: return llvm::OptimizationLevel::O0;
        case LITYX_OPT_O1: return llvm::OptimizationLevel::O1;
        case LITYX_OPT_O2: return llvm::OptimizationLevel::O2;
        case LITYX_OPT_O3: return llvm::OptimizationLevel::O3;
    }
    return llvm::OptimizationLevel::O2;
}

llvm::Expected<std::unique_ptr<llvm::TargetMachine>> create_host_target_machine(LityxOptLevel opt) {
    ensure_llvm_initialized();
    auto triple = llvm::sys::getDefaultTargetTriple();
    std::string err;
    const llvm::Target* target = llvm::TargetRegistry::lookupTarget(triple, err);
    if (!target) {
        return llvm::createStringError(llvm::inconvertibleErrorCode(), err.c_str());
    }
    llvm::TargetOptions options;
    auto code_opt = (opt == LITYX_OPT_O0) ? llvm::CodeGenOptLevel::None : llvm::CodeGenOptLevel::Aggressive;
    std::unique_ptr<llvm::TargetMachine> tm(
        target->createTargetMachine(triple, "generic", "", options, llvm::Reloc::PIC_, std::nullopt, code_opt));
    if (!tm) {
        return llvm::createStringError(llvm::inconvertibleErrorCode(), "Failed to allocate TargetMachine");
    }
    return tm;
}

} // namespace

extern "C" {

LityxLlvmModule* lityx_llvm_module_create(const char* module_name) {
    ensure_llvm_initialized();
    auto* wrapper = new LityxLlvmModule();
    wrapper->ctx = std::make_unique<llvm::LLVMContext>();
    wrapper->mod = std::make_unique<llvm::Module>(module_name ? module_name : "lityx_module", *wrapper->ctx);
    wrapper->mod->setTargetTriple(llvm::sys::getDefaultTargetTriple());
    if (auto tm_or_err = create_host_target_machine(LITYX_OPT_O0)) {
        wrapper->mod->setDataLayout((*tm_or_err)->createDataLayout());
    } else {
        llvm::consumeError(tm_or_err.takeError());
    }
    wrapper->builder = std::make_unique<llvm::IRBuilder<>>(*wrapper->ctx);

    // str fat pointer: { ptr, len }
    auto* ptr_ty = llvm::PointerType::getUnqual(*wrapper->ctx);
    auto* i64_ty = llvm::Type::getInt64Ty(*wrapper->ctx);
    wrapper->str_slice_ty = llvm::StructType::create(*wrapper->ctx, {ptr_ty, i64_ty}, "lityx.str");
    return wrapper;
}

void lityx_llvm_module_destroy(LityxLlvmModule* mod) {
    delete mod;
}

LityxLlvmType* lityx_llvm_ty_void(LityxLlvmModule* mod) {
    return reinterpret_cast<LityxLlvmType*>(llvm::Type::getVoidTy(*mod->ctx));
}

LityxLlvmType* lityx_llvm_ty_bool(LityxLlvmModule* mod) {
    return reinterpret_cast<LityxLlvmType*>(llvm::Type::getInt1Ty(*mod->ctx));
}

LityxLlvmType* lityx_llvm_ty_int(LityxLlvmModule* mod, unsigned bits) {
    return reinterpret_cast<LityxLlvmType*>(llvm::Type::getIntNTy(*mod->ctx, bits));
}

LityxLlvmType* lityx_llvm_ty_f32(LityxLlvmModule* mod) {
    return reinterpret_cast<LityxLlvmType*>(llvm::Type::getFloatTy(*mod->ctx));
}

LityxLlvmType* lityx_llvm_ty_f64(LityxLlvmModule* mod) {
    return reinterpret_cast<LityxLlvmType*>(llvm::Type::getDoubleTy(*mod->ctx));
}

LityxLlvmType* lityx_llvm_ty_ptr(LityxLlvmModule* mod) {
    return reinterpret_cast<LityxLlvmType*>(llvm::PointerType::getUnqual(*mod->ctx));
}

LityxLlvmType* lityx_llvm_ty_str(LityxLlvmModule* mod) {
    return reinterpret_cast<LityxLlvmType*>(mod->str_slice_ty);
}

LityxLlvmType* lityx_llvm_ty_struct(
    LityxLlvmModule* mod,
    const char* name,
    LityxLlvmType** field_tys,
    size_t field_count,
    bool is_packed) {
    std::vector<llvm::Type*> fields;
    fields.reserve(field_count);
    for (size_t i = 0; i < field_count; ++i) {
        fields.push_back(reinterpret_cast<llvm::Type*>(field_tys[i]));
    }
    if (name && name[0] != '\0') {
        auto* st = llvm::StructType::create(*mod->ctx, fields, name, is_packed);
        return reinterpret_cast<LityxLlvmType*>(st);
    }
    auto* st = llvm::StructType::get(*mod->ctx, fields, is_packed);
    return reinterpret_cast<LityxLlvmType*>(st);
}

LityxLlvmType* lityx_llvm_ty_array(LityxLlvmModule* mod, LityxLlvmType* elem_ty, uint64_t count) {
    (void)mod;
    return reinterpret_cast<LityxLlvmType*>(
        llvm::ArrayType::get(reinterpret_cast<llvm::Type*>(elem_ty), count));
}

LityxLlvmType* lityx_llvm_val_type(LityxLlvmValue* val) {
    return reinterpret_cast<LityxLlvmType*>(reinterpret_cast<llvm::Value*>(val)->getType());
}

bool lityx_llvm_ty_is_void(LityxLlvmType* ty) {
    return reinterpret_cast<llvm::Type*>(ty)->isVoidTy();
}

bool lityx_llvm_ty_is_ptr(LityxLlvmType* ty) {
    return reinterpret_cast<llvm::Type*>(ty)->isPointerTy();
}

bool lityx_llvm_ty_is_int(LityxLlvmType* ty) {
    return reinterpret_cast<llvm::Type*>(ty)->isIntegerTy();
}

bool lityx_llvm_ty_is_float(LityxLlvmType* ty) {
    return reinterpret_cast<llvm::Type*>(ty)->isFloatingPointTy();
}

unsigned lityx_llvm_ty_int_bits(LityxLlvmType* ty) {
    auto* t = reinterpret_cast<llvm::Type*>(ty);
    return t->isIntegerTy() ? t->getIntegerBitWidth() : 0;
}

uint64_t lityx_llvm_sizeof(LityxLlvmModule* mod, LityxLlvmType* ty) {
    auto* t = reinterpret_cast<llvm::Type*>(ty);
    if (t->isVoidTy() || !t->isSized()) return 0;
    return mod->mod->getDataLayout().getTypeAllocSize(t).getFixedValue();
}

uint64_t lityx_llvm_alignof(LityxLlvmModule* mod, LityxLlvmType* ty) {
    auto* t = reinterpret_cast<llvm::Type*>(ty);
    if (t->isVoidTy() || !t->isSized()) return 1;
    return mod->mod->getDataLayout().getABITypeAlign(t).value();
}

LityxLlvmFunction* lityx_llvm_declare_func(
    LityxLlvmModule* mod,
    const char* name,
    LityxLlvmType* ret_ty,
    LityxLlvmType** param_tys,
    size_t param_count,
    bool is_external) {
    if (auto* existing = mod->mod->getFunction(name)) {
        return reinterpret_cast<LityxLlvmFunction*>(existing);
    }
    std::vector<llvm::Type*> params;
    params.reserve(param_count);
    for (size_t i = 0; i < param_count; ++i) {
        params.push_back(reinterpret_cast<llvm::Type*>(param_tys[i]));
    }
    auto* fn_ty = llvm::FunctionType::get(reinterpret_cast<llvm::Type*>(ret_ty), params, false);
    auto linkage = llvm::Function::ExternalLinkage;
    (void)is_external;
    auto* fn = llvm::Function::Create(fn_ty, linkage, name, mod->mod.get());
    return reinterpret_cast<LityxLlvmFunction*>(fn);
}

LityxLlvmFunction* lityx_llvm_get_func(LityxLlvmModule* mod, const char* name) {
    return reinterpret_cast<LityxLlvmFunction*>(mod->mod->getFunction(name));
}

void lityx_llvm_set_section(LityxLlvmFunction* fn, const char* section) {
    if (fn && section && section[0] != '\0') {
        reinterpret_cast<llvm::Function*>(fn)->setSection(section);
    }
}

LityxLlvmBlock* lityx_llvm_append_block(LityxLlvmModule* mod, LityxLlvmFunction* fn, const char* name) {
    auto* bb = llvm::BasicBlock::Create(*mod->ctx, name ? name : "bb", reinterpret_cast<llvm::Function*>(fn));
    return reinterpret_cast<LityxLlvmBlock*>(bb);
}

void lityx_llvm_position_at_end(LityxLlvmModule* mod, LityxLlvmBlock* bb) {
    mod->builder->SetInsertPoint(reinterpret_cast<llvm::BasicBlock*>(bb));
}

bool lityx_llvm_block_has_terminator(LityxLlvmModule* mod) {
    auto* bb = mod->builder->GetInsertBlock();
    return bb != nullptr && bb->getTerminator() != nullptr;
}

LityxLlvmValue* lityx_llvm_const_i32(LityxLlvmModule* mod, int32_t val) {
    return reinterpret_cast<LityxLlvmValue*>(
        llvm::ConstantInt::get(llvm::Type::getInt32Ty(*mod->ctx), static_cast<uint64_t>(static_cast<int64_t>(val)), true));
}

LityxLlvmValue* lityx_llvm_const_i64(LityxLlvmModule* mod, int64_t val) {
    return reinterpret_cast<LityxLlvmValue*>(
        llvm::ConstantInt::get(llvm::Type::getInt64Ty(*mod->ctx), static_cast<uint64_t>(val), true));
}

LityxLlvmValue* lityx_llvm_const_int(LityxLlvmModule* mod, LityxLlvmType* ty, uint64_t val, bool is_signed) {
    (void)mod;
    return reinterpret_cast<LityxLlvmValue*>(
        llvm::ConstantInt::get(reinterpret_cast<llvm::Type*>(ty), val, is_signed));
}

LityxLlvmValue* lityx_llvm_const_f64(LityxLlvmModule* mod, double val) {
    return reinterpret_cast<LityxLlvmValue*>(
        llvm::ConstantFP::get(llvm::Type::getDoubleTy(*mod->ctx), val));
}

LityxLlvmValue* lityx_llvm_const_fp(LityxLlvmModule* mod, LityxLlvmType* ty, double val) {
    (void)mod;
    return reinterpret_cast<LityxLlvmValue*>(
        llvm::ConstantFP::get(reinterpret_cast<llvm::Type*>(ty), val));
}

LityxLlvmValue* lityx_llvm_const_bool(LityxLlvmModule* mod, bool val) {
    return reinterpret_cast<LityxLlvmValue*>(
        llvm::ConstantInt::get(llvm::Type::getInt1Ty(*mod->ctx), val ? 1 : 0, false));
}

LityxLlvmValue* lityx_llvm_const_null(LityxLlvmType* ty) {
    return reinterpret_cast<LityxLlvmValue*>(
        llvm::Constant::getNullValue(reinterpret_cast<llvm::Type*>(ty)));
}

LityxLlvmValue* lityx_llvm_undef(LityxLlvmType* ty) {
    return reinterpret_cast<LityxLlvmValue*>(
        llvm::UndefValue::get(reinterpret_cast<llvm::Type*>(ty)));
}

LityxLlvmValue* lityx_llvm_const_str_slice(LityxLlvmModule* mod, const char* text, size_t len) {
    auto* str_const = llvm::ConstantDataArray::getString(*mod->ctx, llvm::StringRef(text ? text : "", len), true);
    auto sym_name = ".lx.str." + std::to_string(mod->next_str_id++);
    auto* gv = new llvm::GlobalVariable(
        *mod->mod,
        str_const->getType(),
        true,
        llvm::GlobalValue::PrivateLinkage,
        str_const,
        sym_name);
    gv->setUnnamedAddr(llvm::GlobalValue::UnnamedAddr::Global);

    auto* i64_ty = llvm::Type::getInt64Ty(*mod->ctx);
    auto* zero = llvm::ConstantInt::get(i64_ty, 0);
    llvm::Constant* indices[] = {zero, zero};
    auto* str_ptr = llvm::ConstantExpr::getInBoundsGetElementPtr(str_const->getType(), gv, indices);
    auto* len_val = llvm::ConstantInt::get(i64_ty, len, false);
    auto* slice = llvm::ConstantStruct::get(mod->str_slice_ty, {str_ptr, len_val});
    return reinterpret_cast<LityxLlvmValue*>(slice);
}

LityxLlvmValue* lityx_llvm_func_param(LityxLlvmFunction* fn, size_t idx) {
    auto* llvm_fn = reinterpret_cast<llvm::Function*>(fn);
    return reinterpret_cast<LityxLlvmValue*>(llvm_fn->getArg(static_cast<unsigned>(idx)));
}

LityxLlvmValue* lityx_llvm_declare_global(
    LityxLlvmModule* mod,
    const char* name,
    LityxLlvmType* ty,
    LityxLlvmValue* init_val,
    bool is_const) {
    auto* llvm_ty = reinterpret_cast<llvm::Type*>(ty);
    auto* init_const = init_val
        ? llvm::dyn_cast<llvm::Constant>(reinterpret_cast<llvm::Value*>(init_val))
        : nullptr;
    if (!init_const) {
        init_const = llvm::Constant::getNullValue(llvm_ty);
    }
    auto* gv = new llvm::GlobalVariable(
        *mod->mod,
        llvm_ty,
        is_const,
        llvm::GlobalValue::InternalLinkage,
        init_const,
        name ? name : "global");
    return reinterpret_cast<LityxLlvmValue*>(gv);
}

LityxLlvmValue* lityx_llvm_alloca(LityxLlvmModule* mod, LityxLlvmType* ty, const char* name) {
    auto* alloca = mod->builder->CreateAlloca(reinterpret_cast<llvm::Type*>(ty), nullptr, name ? name : "tmp");
    return reinterpret_cast<LityxLlvmValue*>(alloca);
}

LityxLlvmValue* lityx_llvm_alloca_entry(LityxLlvmModule* mod, LityxLlvmFunction* fn, LityxLlvmType* ty, const char* name) {
    auto* llvm_fn = reinterpret_cast<llvm::Function*>(fn);
    if (llvm_fn && !llvm_fn->empty()) {
        llvm::BasicBlock& entry = llvm_fn->getEntryBlock();
        llvm::IRBuilder<> entry_builder(&entry, entry.begin());
        auto* alloca = entry_builder.CreateAlloca(reinterpret_cast<llvm::Type*>(ty), nullptr, name ? name : "tmp");
        return reinterpret_cast<LityxLlvmValue*>(alloca);
    }
    return lityx_llvm_alloca(mod, ty, name);
}

void lityx_llvm_store(LityxLlvmModule* mod, LityxLlvmValue* val, LityxLlvmValue* ptr) {
    mod->builder->CreateStore(reinterpret_cast<llvm::Value*>(val), reinterpret_cast<llvm::Value*>(ptr));
}

LityxLlvmValue* lityx_llvm_load(LityxLlvmModule* mod, LityxLlvmType* ty, LityxLlvmValue* ptr, const char* name) {
    auto* loaded = mod->builder->CreateLoad(
        reinterpret_cast<llvm::Type*>(ty), reinterpret_cast<llvm::Value*>(ptr), name ? name : "load");
    return reinterpret_cast<LityxLlvmValue*>(loaded);
}

LityxLlvmValue* lityx_llvm_struct_gep(
    LityxLlvmModule* mod,
    LityxLlvmType* struct_ty,
    LityxLlvmValue* ptr,
    unsigned field_idx,
    const char* name) {
    auto* gep = mod->builder->CreateStructGEP(
        reinterpret_cast<llvm::Type*>(struct_ty),
        reinterpret_cast<llvm::Value*>(ptr),
        field_idx,
        name ? name : "field_ptr");
    return reinterpret_cast<LityxLlvmValue*>(gep);
}

LityxLlvmValue* lityx_llvm_array_gep(
    LityxLlvmModule* mod,
    LityxLlvmType* array_ty,
    LityxLlvmValue* ptr,
    LityxLlvmValue* idx,
    const char* name) {
    auto* zero = llvm::ConstantInt::get(llvm::Type::getInt64Ty(*mod->ctx), 0);
    auto* gep = mod->builder->CreateInBoundsGEP(
        reinterpret_cast<llvm::Type*>(array_ty),
        reinterpret_cast<llvm::Value*>(ptr),
        {zero, reinterpret_cast<llvm::Value*>(idx)},
        name ? name : "elem_ptr");
    return reinterpret_cast<LityxLlvmValue*>(gep);
}

LityxLlvmValue* lityx_llvm_ptr_gep(
    LityxLlvmModule* mod,
    LityxLlvmType* elem_ty,
    LityxLlvmValue* ptr,
    LityxLlvmValue* idx,
    const char* name) {
    auto* gep = mod->builder->CreateInBoundsGEP(
        reinterpret_cast<llvm::Type*>(elem_ty),
        reinterpret_cast<llvm::Value*>(ptr),
        {reinterpret_cast<llvm::Value*>(idx)},
        name ? name : "ptr_idx");
    return reinterpret_cast<LityxLlvmValue*>(gep);
}

LityxLlvmValue* lityx_llvm_insert_value(
    LityxLlvmModule* mod,
    LityxLlvmValue* agg,
    LityxLlvmValue* val,
    unsigned idx) {
    return reinterpret_cast<LityxLlvmValue*>(
        mod->builder->CreateInsertValue(
            reinterpret_cast<llvm::Value*>(agg),
            reinterpret_cast<llvm::Value*>(val),
            {idx}));
}

LityxLlvmValue* lityx_llvm_extract_value(
    LityxLlvmModule* mod,
    LityxLlvmValue* agg,
    unsigned idx,
    const char* name) {
    return reinterpret_cast<LityxLlvmValue*>(
        mod->builder->CreateExtractValue(
            reinterpret_cast<llvm::Value*>(agg),
            {idx},
            name ? name : "field"));
}

LityxLlvmValue* lityx_llvm_binop_ex(
    LityxLlvmModule* mod,
    int op_code,
    LityxLlvmValue* lhs,
    LityxLlvmValue* rhs,
    bool is_float,
    bool is_unsigned) {
    auto* l = reinterpret_cast<llvm::Value*>(lhs);
    auto* r = reinterpret_cast<llvm::Value*>(rhs);
    llvm::Value* res = nullptr;

    switch (op_code) {
        case 0: res = is_float ? mod->builder->CreateFAdd(l, r) : mod->builder->CreateAdd(l, r); break;
        case 1: res = is_float ? mod->builder->CreateFSub(l, r) : mod->builder->CreateSub(l, r); break;
        case 2: res = is_float ? mod->builder->CreateFMul(l, r) : mod->builder->CreateMul(l, r); break;
        case 3:
            res = is_float ? mod->builder->CreateFDiv(l, r)
                           : (is_unsigned ? mod->builder->CreateUDiv(l, r) : mod->builder->CreateSDiv(l, r));
            break;
        case 4:
            res = is_float ? mod->builder->CreateFRem(l, r)
                           : (is_unsigned ? mod->builder->CreateURem(l, r) : mod->builder->CreateSRem(l, r));
            break;
        case 5: res = is_float ? mod->builder->CreateFCmpOEQ(l, r) : mod->builder->CreateICmpEQ(l, r); break;
        case 6: res = is_float ? mod->builder->CreateFCmpONE(l, r) : mod->builder->CreateICmpNE(l, r); break;
        case 7:
            res = is_float ? mod->builder->CreateFCmpOLT(l, r)
                           : (is_unsigned ? mod->builder->CreateICmpULT(l, r) : mod->builder->CreateICmpSLT(l, r));
            break;
        case 8:
            res = is_float ? mod->builder->CreateFCmpOLE(l, r)
                           : (is_unsigned ? mod->builder->CreateICmpULE(l, r) : mod->builder->CreateICmpSLE(l, r));
            break;
        case 9:
            res = is_float ? mod->builder->CreateFCmpOGT(l, r)
                           : (is_unsigned ? mod->builder->CreateICmpUGT(l, r) : mod->builder->CreateICmpSGT(l, r));
            break;
        case 10:
            res = is_float ? mod->builder->CreateFCmpOGE(l, r)
                           : (is_unsigned ? mod->builder->CreateICmpUGE(l, r) : mod->builder->CreateICmpSGE(l, r));
            break;
        case 11: res = mod->builder->CreateAnd(l, r); break;
        case 12: res = mod->builder->CreateOr(l, r); break;
        case 13: res = mod->builder->CreateXor(l, r); break;
        case 14: res = mod->builder->CreateShl(l, r); break;
        case 15:
            res = is_unsigned ? mod->builder->CreateLShr(l, r) : mod->builder->CreateAShr(l, r);
            break;
        default: res = l; break;
    }
    return reinterpret_cast<LityxLlvmValue*>(res);
}

LityxLlvmValue* lityx_llvm_binop(
    LityxLlvmModule* mod,
    int op_code,
    LityxLlvmValue* lhs,
    LityxLlvmValue* rhs,
    bool is_float) {
    return lityx_llvm_binop_ex(mod, op_code, lhs, rhs, is_float, false);
}

LityxLlvmValue* lityx_llvm_unop(
    LityxLlvmModule* mod,
    int op_code,
    LityxLlvmValue* val,
    bool is_float) {
    auto* v = reinterpret_cast<llvm::Value*>(val);
    llvm::Value* res = v;
    switch (op_code) {
        case 0: // Neg
            res = is_float ? mod->builder->CreateFNeg(v) : mod->builder->CreateNeg(v);
            break;
        case 1: // Logical Not (bool i1) or zero check
            if (v->getType()->isIntegerTy(1)) {
                res = mod->builder->CreateNot(v);
            } else if (v->getType()->isIntegerTy()) {
                res = mod->builder->CreateICmpEQ(v, llvm::ConstantInt::get(v->getType(), 0));
            }
            break;
        case 2: // Bitwise Not
            if (v->getType()->isIntegerTy()) {
                res = mod->builder->CreateNot(v);
            }
            break;
        default:
            break;
    }
    return reinterpret_cast<LityxLlvmValue*>(res);
}

LityxLlvmValue* lityx_llvm_cast(
    LityxLlvmModule* mod,
    LityxLlvmValue* val,
    LityxLlvmType* target_ty,
    bool src_is_signed,
    bool dst_is_signed) {
    auto* v = reinterpret_cast<llvm::Value*>(val);
    auto* dst = reinterpret_cast<llvm::Type*>(target_ty);
    auto* src = v->getType();

    if (src == dst) {
        return val;
    }
    if (dst->isVoidTy()) {
        return val;
    }

    llvm::Value* res = v;
    if (src->isIntegerTy() && dst->isIntegerTy()) {
        unsigned sw = src->getIntegerBitWidth();
        unsigned dw = dst->getIntegerBitWidth();
        if (dw == 1) {
            res = mod->builder->CreateICmpNE(v, llvm::ConstantInt::get(src, 0), "tobool");
        } else if (sw < dw) {
            res = (src_is_signed && sw > 1)
                ? mod->builder->CreateSExt(v, dst, "sext")
                : mod->builder->CreateZExt(v, dst, "zext");
        } else if (sw > dw) {
            res = mod->builder->CreateTrunc(v, dst, "trunc");
        }
    } else if (src->isFloatingPointTy() && dst->isFloatingPointTy()) {
        unsigned sb = src->getPrimitiveSizeInBits();
        unsigned db = dst->getPrimitiveSizeInBits();
        res = (sb < db) ? mod->builder->CreateFPExt(v, dst, "fpext")
                        : mod->builder->CreateFPTrunc(v, dst, "fptrunc");
    } else if (src->isIntegerTy() && dst->isFloatingPointTy()) {
        res = (src_is_signed && src->getIntegerBitWidth() > 1)
            ? mod->builder->CreateSIToFP(v, dst, "sitofp")
            : mod->builder->CreateUIToFP(v, dst, "uitofp");
    } else if (src->isFloatingPointTy() && dst->isIntegerTy()) {
        if (dst->getIntegerBitWidth() == 1) {
            res = mod->builder->CreateFCmpONE(v, llvm::ConstantFP::get(src, 0.0), "ftobool");
        } else {
            res = dst_is_signed
                ? mod->builder->CreateFPToSI(v, dst, "fptosi")
                : mod->builder->CreateFPToUI(v, dst, "fptoui");
        }
    } else if (src->isPointerTy() && dst->isIntegerTy()) {
        if (dst->getIntegerBitWidth() == 1) {
            res = mod->builder->CreateIsNotNull(v, "ptobool");
        } else {
            res = mod->builder->CreatePtrToInt(v, dst, "ptrtoint");
        }
    } else if (src->isIntegerTy() && dst->isPointerTy()) {
        res = mod->builder->CreateIntToPtr(v, dst, "inttoptr");
    } else if (src->isPointerTy() && dst->isPointerTy()) {
        res = mod->builder->CreateBitCast(v, dst);
    }

    return reinterpret_cast<LityxLlvmValue*>(res);
}

LityxLlvmValue* lityx_llvm_select(
    LityxLlvmModule* mod,
    LityxLlvmValue* cond,
    LityxLlvmValue* true_val,
    LityxLlvmValue* false_val,
    const char* name) {
    return reinterpret_cast<LityxLlvmValue*>(
        mod->builder->CreateSelect(
            reinterpret_cast<llvm::Value*>(cond),
            reinterpret_cast<llvm::Value*>(true_val),
            reinterpret_cast<llvm::Value*>(false_val),
            name ? name : "sel"));
}

LityxLlvmValue* lityx_llvm_call(
    LityxLlvmModule* mod,
    LityxLlvmFunction* fn,
    LityxLlvmValue** args,
    size_t arg_count,
    const char* name) {
    std::vector<llvm::Value*> arg_vals;
    arg_vals.reserve(arg_count);
    for (size_t i = 0; i < arg_count; ++i) {
        arg_vals.push_back(reinterpret_cast<llvm::Value*>(args[i]));
    }
    auto* llvm_fn = reinterpret_cast<llvm::Function*>(fn);
    auto* call = llvm_fn->getReturnType()->isVoidTy()
        ? mod->builder->CreateCall(llvm_fn, arg_vals)
        : mod->builder->CreateCall(llvm_fn, arg_vals, name ? name : "call");
    return reinterpret_cast<LityxLlvmValue*>(call);
}

void lityx_llvm_br(LityxLlvmModule* mod, LityxLlvmBlock* dest) {
    mod->builder->CreateBr(reinterpret_cast<llvm::BasicBlock*>(dest));
}

void lityx_llvm_br_if_unterminated(LityxLlvmModule* mod, LityxLlvmBlock* dest) {
    auto* bb = mod->builder->GetInsertBlock();
    if (bb && bb->getTerminator() == nullptr) {
        mod->builder->CreateBr(reinterpret_cast<llvm::BasicBlock*>(dest));
    }
}

void lityx_llvm_cond_br(LityxLlvmModule* mod, LityxLlvmValue* cond, LityxLlvmBlock* then_bb, LityxLlvmBlock* else_bb) {
    mod->builder->CreateCondBr(
        reinterpret_cast<llvm::Value*>(cond),
        reinterpret_cast<llvm::BasicBlock*>(then_bb),
        reinterpret_cast<llvm::BasicBlock*>(else_bb));
}

void lityx_llvm_inline_asm(LityxLlvmModule* mod, const char* asm_str, bool has_side_effects) {
    auto* void_ty = llvm::Type::getVoidTy(*mod->ctx);
    auto* fn_ty = llvm::FunctionType::get(void_ty, false);
    auto* ia = llvm::InlineAsm::get(fn_ty, asm_str ? asm_str : "", "", has_side_effects);
    mod->builder->CreateCall(ia);
}

void lityx_llvm_ret(LityxLlvmModule* mod, LityxLlvmValue* val) {
    mod->builder->CreateRet(reinterpret_cast<llvm::Value*>(val));
}

void lityx_llvm_ret_void(LityxLlvmModule* mod) {
    mod->builder->CreateRetVoid();
}

bool lityx_llvm_optimize(LityxLlvmModule* mod, LityxOptLevel opt_level, char** out_err) {
    std::string verify_err;
    llvm::raw_string_ostream verify_os(verify_err);
    if (llvm::verifyModule(*mod->mod, &verify_os)) {
        if (out_err) *out_err = dup_cstr(verify_os.str());
        return false;
    }

    if (opt_level == LITYX_OPT_O0) {
        return true;
    }

    llvm::LoopAnalysisManager LAM;
    llvm::FunctionAnalysisManager FAM;
    llvm::CGSCCAnalysisManager CGAM;
    llvm::ModuleAnalysisManager MAM;

    llvm::PassBuilder PB;
    PB.registerModuleAnalyses(MAM);
    PB.registerCGSCCAnalyses(CGAM);
    PB.registerFunctionAnalyses(FAM);
    PB.registerLoopAnalyses(LAM);
    PB.crossRegisterProxies(LAM, FAM, CGAM, MAM);

    auto MPM = PB.buildPerModuleDefaultPipeline(map_opt_level(opt_level));
    MPM.run(*mod->mod, MAM);
    return true;
}

char* lityx_llvm_emit_ir_string(LityxLlvmModule* mod) {
    std::string ir;
    llvm::raw_string_ostream os(ir);
    mod->mod->print(os, nullptr);
    return dup_cstr(os.str());
}

void lityx_llvm_free_string(char* str) {
    std::free(str);
}

static bool emit_file(LityxLlvmModule* mod, const char* path, LityxOptLevel opt, llvm::CodeGenFileType ft, char** out_err) {
    if (!lityx_llvm_optimize(mod, opt, out_err)) {
        return false;
    }
    auto tm_or_err = create_host_target_machine(opt);
    if (!tm_or_err) {
        if (out_err) *out_err = dup_cstr(llvm::toString(tm_or_err.takeError()));
        return false;
    }
    auto tm = std::move(*tm_or_err);
    mod->mod->setDataLayout(tm->createDataLayout());

    std::error_code ec;
    llvm::raw_fd_ostream dest(path, ec, llvm::sys::fs::OF_None);
    if (ec) {
        if (out_err) *out_err = dup_cstr(ec.message());
        return false;
    }

    llvm::legacy::PassManager pm;
    if (tm->addPassesToEmitFile(pm, dest, nullptr, ft)) {
        if (out_err) *out_err = dup_cstr("TargetMachine cannot emit requested file type");
        return false;
    }
    pm.run(*mod->mod);
    dest.flush();
    return true;
}

bool lityx_llvm_emit_object(LityxLlvmModule* mod, const char* obj_path, LityxOptLevel opt_level, char** out_err) {
    return emit_file(mod, obj_path, opt_level, llvm::CodeGenFileType::ObjectFile, out_err);
}

bool lityx_llvm_emit_asm(LityxLlvmModule* mod, const char* asm_path, LityxOptLevel opt_level, char** out_err) {
    return emit_file(mod, asm_path, opt_level, llvm::CodeGenFileType::AssemblyFile, out_err);
}

int32_t lityx_llvm_jit_run_main(LityxLlvmModule* mod, LityxOptLevel opt_level, char** out_err) {
    if (!lityx_llvm_optimize(mod, opt_level, out_err)) {
        return -1;
    }

    auto jit_or_err = llvm::orc::LLJITBuilder().create();
    if (!jit_or_err) {
        if (out_err) *out_err = dup_cstr(llvm::toString(jit_or_err.takeError()));
        return -1;
    }
    auto jit = std::move(*jit_or_err);

    // Expose host runtime symbols (lityx_rt_*) directly to JITted code
    auto& main_jd = jit->getMainJITDylib();
    auto gen = llvm::orc::DynamicLibrarySearchGenerator::GetForCurrentProcess(
        jit->getDataLayout().getGlobalPrefix());
    if (!gen) {
        if (out_err) *out_err = dup_cstr(llvm::toString(gen.takeError()));
        return -1;
    }
    main_jd.addGenerator(std::move(*gen));

    mod->builder.reset();
    mod->str_slice_ty = nullptr;
    auto tsm = llvm::orc::ThreadSafeModule(std::move(mod->mod), std::move(mod->ctx));
    if (auto err = jit->addIRModule(std::move(tsm))) {
        if (out_err) *out_err = dup_cstr(llvm::toString(std::move(err)));
        return -1;
    }

    auto sym_or_err = jit->lookup("main");
    if (!sym_or_err) {
        if (out_err) *out_err = dup_cstr(llvm::toString(sym_or_err.takeError()));
        return -1;
    }

    using MainFn = int32_t (*)();
    auto main_fn = sym_or_err->toPtr<MainFn>();
    return main_fn();
}

} // extern "C"
