use std::process::Command;

fn main() {
    println!("cargo:rerun-if-changed=../cpp/llvm_backend.hpp");
    println!("cargo:rerun-if-changed=../cpp/llvm_backend.cpp");
    println!("cargo:rerun-if-changed=../../runtime/lityx_rt.hpp");
    println!("cargo:rerun-if-changed=../../runtime/lityx_rt.cpp");
    println!("cargo:rerun-if-changed=../../runtime/lityx_ai.hpp");
    println!("cargo:rerun-if-changed=../../runtime/lityx_ai.cpp");

    let llvm_cxxflags = Command::new("llvm-config")
        .arg("--cxxflags")
        .output()
        .expect("llvm-config must be installed to compile Lityx LLVM backend");

    let llvm_ldflags = Command::new("llvm-config")
        .args(["--ldflags", "--libs", "core", "native", "orcjit", "passes", "--system-libs"])
        .output()
        .expect("llvm-config --libs failed");

    let mut build = cc::Build::new();
    build
        .cpp(true)
        .std("c++17")
        .file("../cpp/llvm_backend.cpp")
        .file("../../runtime/lityx_rt.cpp")
        .file("../../runtime/lityx_ai.cpp");

    for flag in String::from_utf8_lossy(&llvm_cxxflags.stdout).split_whitespace() {
        build.flag(flag);
    }
    build.compile("lityx_llvm_backend");

    #[cfg(target_os = "linux")]
    println!("cargo:rustc-link-lib=dl");

    for flag in String::from_utf8_lossy(&llvm_ldflags.stdout).split_whitespace() {
        if let Some(lib) = flag.strip_prefix("-l") {
            println!("cargo:rustc-link-lib={}", lib);
        } else if let Some(dir) = flag.strip_prefix("-L") {
            println!("cargo:rustc-link-search=native={}", dir);
        } else {
            println!("cargo:rustc-link-arg={}", flag);
        }
    }
}
