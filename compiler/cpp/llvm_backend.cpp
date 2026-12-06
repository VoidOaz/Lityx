#include "llvm_backend.hpp"

#include <llvm/ExecutionEngine/Orc/LLJIT.h>
#include <llvm/IR/BasicBlock.h>
#include <llvm/IR/Constants.h>
#include <llvm/IR/DerivedTypes.h>
#include <llvm/IR/Function.h>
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

LityxLlvmFunction* lityx_llvm_declare_func(
    LityxLlvmModule* mod,
    const char* name,
    LityxLlvmType* ret_ty,
    LityxLlvmType** param_tys,
    size_t param_count,
    bool is_external) {
    std::vector<llvm::Type*> params;
    params.reserve(param_count);
    for (size_t i = 0; i < param_count; ++i) {
        params.push_back(reinterpret_cast<llvm::Type*>(param_tys[i]));
    }
    auto* fn_ty = llvm::FunctionType::get(reinterpret_cast<llvm::Type*>(ret_ty), params, false);
    auto linkage = is_external ? llvm::Function::ExternalLinkage : llvm::Function::ExternalLinkage;
    auto* fn = llvm::Function::Create(fn_ty, linkage, name, mod->mod.get());
    return reinterpret_cast<LityxLlvmFunction*>(fn);
}

LityxLlvmBlock* lityx_llvm_append_block(LityxLlvmModule* mod, LityxLlvmFunction* fn, const char* name) {
    auto* bb = llvm::BasicBlock::Create(*mod->ctx, name ? name : "bb", reinterpret_cast<llvm::Function*>(fn));
    return reinterpret_cast<LityxLlvmBlock*>(bb);
}

void lityx_llvm_position_at_end(LityxLlvmModule* mod, LityxLlvmBlock* bb) {
    mod->builder->SetInsertPoint(reinterpret_cast<llvm::BasicBlock*>(bb));
}

LityxLlvmValue* lityx_llvm_const_i32(LityxLlvmModule* mod, int32_t val) {
    return reinterpret_cast<LityxLlvmValue*>(
        llvm::ConstantInt::get(llvm::Type::getInt32Ty(*mod->ctx), static_cast<uint64_t>(val), true));
}

LityxLlvmValue* lityx_llvm_const_i64(LityxLlvmModule* mod, int64_t val) {
    return reinterpret_cast<LityxLlvmValue*>(
        llvm::ConstantInt::get(llvm::Type::getInt64Ty(*mod->ctx), static_cast<uint64_t>(val), true));
}

LityxLlvmValue* lityx_llvm_const_f64(LityxLlvmModule* mod, double val) {
    return reinterpret_cast<LityxLlvmValue*>(
        llvm::ConstantFP::get(llvm::Type::getDoubleTy(*mod->ctx), val));
}

LityxLlvmValue* lityx_llvm_const_bool(LityxLlvmModule* mod, bool val) {
    return reinterpret_cast<LityxLlvmValue*>(
        llvm::ConstantInt::get(llvm::Type::getInt1Ty(*mod->ctx), val ? 1 : 0, false));
}

LityxLlvmValue* lityx_llvm_const_str_slice(LityxLlvmModule* mod, const char* text, size_t len) {
    auto* global_str = mod->builder->CreateGlobalStringPtr(llvm::StringRef(text, len), ".lx.str");
    auto* len_val = llvm::ConstantInt::get(llvm::Type::getInt64Ty(*mod->ctx), len, false);
    llvm::Value* slice = llvm::UndefValue::get(mod->str_slice_ty);
    slice = mod->builder->CreateInsertValue(slice, global_str, {0});
    slice = mod->builder->CreateInsertValue(slice, len_val, {1});
    return reinterpret_cast<LityxLlvmValue*>(slice);
}

LityxLlvmValue* lityx_llvm_func_param(LityxLlvmFunction* fn, size_t idx) {
    auto* llvm_fn = reinterpret_cast<llvm::Function*>(fn);
    return reinterpret_cast<LityxLlvmValue*>(llvm_fn->getArg(static_cast<unsigned>(idx)));
}

LityxLlvmValue* lityx_llvm_alloca(LityxLlvmModule* mod, LityxLlvmType* ty, const char* name) {
    auto* alloca = mod->builder->CreateAlloca(reinterpret_cast<llvm::Type*>(ty), nullptr, name ? name : "tmp");
    return reinterpret_cast<LityxLlvmValue*>(alloca);
}

void lityx_llvm_store(LityxLlvmModule* mod, LityxLlvmValue* val, LityxLlvmValue* ptr) {
    mod->builder->CreateStore(reinterpret_cast<llvm::Value*>(val), reinterpret_cast<llvm::Value*>(ptr));
}

LityxLlvmValue* lityx_llvm_load(LityxLlvmModule* mod, LityxLlvmType* ty, LityxLlvmValue* ptr, const char* name) {
    auto* loaded = mod->builder->CreateLoad(
        reinterpret_cast<llvm::Type*>(ty), reinterpret_cast<llvm::Value*>(ptr), name ? name : "load");
    return reinterpret_cast<LityxLlvmValue*>(loaded);
}

LityxLlvmValue* lityx_llvm_binop(
    LityxLlvmModule* mod,
    int op_code,
    LityxLlvmValue* lhs,
    LityxLlvmValue* rhs,
    bool is_float) {
    auto* l = reinterpret_cast<llvm::Value*>(lhs);
    auto* r = reinterpret_cast<llvm::Value*>(rhs);
    llvm::Value* res = nullptr;

    switch (op_code) {
        case 0: res = is_float ? mod->builder->CreateFAdd(l, r) : mod->builder->CreateAdd(l, r); break;
        case 1: res = is_float ? mod->builder->CreateFSub(l, r) : mod->builder->CreateSub(l, r); break;
        case 2: res = is_float ? mod->builder->CreateFMul(l, r) : mod->builder->CreateMul(l, r); break;
        case 3: res = is_float ? mod->builder->CreateFDiv(l, r) : mod->builder->CreateSDiv(l, r); break;
        case 4: res = is_float ? mod->builder->CreateFRem(l, r) : mod->builder->CreateSRem(l, r); break;
        case 5: res = is_float ? mod->builder->CreateFCmpOEQ(l, r) : mod->builder->CreateICmpEQ(l, r); break;
        case 6: res = is_float ? mod->builder->CreateFCmpONE(l, r) : mod->builder->CreateICmpNE(l, r); break;
        case 7: res = is_float ? mod->builder->CreateFCmpOLT(l, r) : mod->builder->CreateICmpSLT(l, r); break;
        case 8: res = is_float ? mod->builder->CreateFCmpOLE(l, r) : mod->builder->CreateICmpSLE(l, r); break;
        case 9: res = is_float ? mod->builder->CreateFCmpOGT(l, r) : mod->builder->CreateICmpSGT(l, r); break;
        case 10: res = is_float ? mod->builder->CreateFCmpOGE(l, r) : mod->builder->CreateICmpSGE(l, r); break;
        case 11: res = mod->builder->CreateAnd(l, r); break;
        case 12: res = mod->builder->CreateOr(l, r); break;
        case 13: res = mod->builder->CreateXor(l, r); break;
        case 14: res = mod->builder->CreateShl(l, r); break;
        case 15: res = mod->builder->CreateAShr(l, r); break;
        default: res = l; break;
    }
    return reinterpret_cast<LityxLlvmValue*>(res);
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

    // Expose host runtime symbols (lityx_rt_*) directly to JITted code for ~10-15ms execution
    auto& main_jd = jit->getMainJITDylib();
    auto gen = llvm::orc::DynamicLibrarySearchGenerator::GetForCurrentProcess(
        jit->getDataLayout().getGlobalPrefix());
    if (!gen) {
        if (out_err) *out_err = dup_cstr(llvm::toString(gen.takeError()));
        return -1;
    }
    main_jd.addGenerator(std::move(*gen));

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
