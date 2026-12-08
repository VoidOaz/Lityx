#include "lityx_ai.hpp"

#include <cstdlib>
#include <cstring>
#include <iostream>
#include <string>

#if defined(_WIN32)
#include <windows.h>
#endif

namespace {

void configure_utf8_console() {
#if defined(_WIN32)
    SetConsoleOutputCP(CP_UTF8);
    SetConsoleCP(CP_UTF8);
#endif
}

void print_usage() {
    std::cerr << "Lityx Native AI Engine v2.1\n"
              << "Usage:\n"
              << "  lityx-ai train --dataset <file.json|jsonl> --out <model.lai> [--name <name>] [--size <auto|nano|micro|small|medium|large|xl>] [--epochs <N>] [--precision <f32|f16>] [--system <text>]\n"
              << "  lityx-ai ask --model <model.lai> --prompt <text> [--max-tokens <N>] [--temp <f>]\n"
              << "  lityx-ai info --model <model.lai>\n"
              << "  lityx-ai runai <model.lai>\n"
              << "  lityx-ai worker --model <model.lai>\n";
}

} // namespace

int main(int argc, char** argv) {
    configure_utf8_console();

    if (argc < 2) {
        print_usage();
        return 1;
    }

    std::string cmd = argv[1];
    if (cmd == "runai") {
        if (argc < 3) {
            std::cerr << "error: missing <model.lai>\nUsage: lityx-ai runai <model.lai>\n";
            return 1;
        }
        return lityx::ai::run_interactive_chat(argv[2]);
    }

    if (cmd == "worker") {
        std::string model_path;
        for (int i = 2; i < argc; ++i) {
            std::string arg = argv[i];
            if (arg == "--model" && i + 1 < argc) model_path = argv[++i];
            else if (model_path.empty()) model_path = arg;
        }
        if (model_path.empty()) {
            std::cerr << "error: --model is required\n";
            return 1;
        }
        return lityx::ai::run_worker_loop(model_path);
    }

    if (cmd == "train") {
        std::string dataset;
        std::string out = "model.lai";
        std::string name = "lityx-model";
        std::string preset = "auto";
        std::string precision = "f32";
        std::string system_prompt;
        int64_t epochs = 0;

        for (int i = 2; i < argc; ++i) {
            std::string arg = argv[i];
            if (arg == "--dataset" && i + 1 < argc) dataset = argv[++i];
            else if (arg == "--out" && i + 1 < argc) out = argv[++i];
            else if (arg == "--name" && i + 1 < argc) name = argv[++i];
            else if (arg == "--size" && i + 1 < argc) preset = argv[++i];
            else if (arg == "--precision" && i + 1 < argc) precision = argv[++i];
            else if (arg == "--system" && i + 1 < argc) system_prompt = argv[++i];
            else if (arg == "--epochs" && i + 1 < argc) epochs = std::strtoll(argv[++i], nullptr, 10);
        }

        if (dataset.empty()) {
            std::cerr << "error: --dataset is required\n";
            return 1;
        }

        lityx::ai::LityxNeuralEngine engine(name, preset);
        if (epochs > 0) engine.set_epochs(epochs);
        if (!system_prompt.empty()) engine.set_system_prompt(system_prompt);
        engine.set_precision(precision == "f16" ? lityx::ai::ModelPrecision::F16 : lityx::ai::ModelPrecision::F32);
        return engine.train_on_dataset(dataset, out) ? 0 : 1;
    }

    if (cmd == "ask") {
        std::string model_path;
        std::string prompt;
        uint32_t max_tokens = 128;
        float temp = 0.20f;
        for (int i = 2; i < argc; ++i) {
            std::string arg = argv[i];
            if (arg == "--model" && i + 1 < argc) model_path = argv[++i];
            else if (arg == "--prompt" && i + 1 < argc) prompt = argv[++i];
            else if (arg == "--max-tokens" && i + 1 < argc) max_tokens = static_cast<uint32_t>(std::strtoul(argv[++i], nullptr, 10));
            else if (arg == "--temp" && i + 1 < argc) temp = std::strtof(argv[++i], nullptr);
        }
        if (model_path.empty()) {
            std::cerr << "error: --model is required\n";
            return 1;
        }
        lityx::ai::LityxNeuralEngine engine("loaded", "auto");
        std::string load_err;
        if (!engine.load_lai(model_path, &load_err)) {
            std::cerr << "error: failed to load .lai model '" << model_path << "': " << load_err << "\n";
            return 1;
        }
        std::cout << engine.generate(prompt, max_tokens, temp, 16, 0.90f, 1.12f) << "\n";
        return 0;
    }

    if (cmd == "info") {
        std::string model_path;
        for (int i = 2; i < argc; ++i) {
            std::string arg = argv[i];
            if (arg == "--model" && i + 1 < argc) model_path = argv[++i];
            else if (model_path.empty()) model_path = arg;
        }
        if (model_path.empty()) {
            std::cerr << "error: --model is required\n";
            return 1;
        }
        lityx::ai::LityxNeuralEngine engine("loaded", "auto");
        std::string load_err;
        if (!engine.load_lai(model_path, &load_err)) {
            std::cerr << "error: failed to load .lai model '" << model_path << "': " << load_err << "\n";
            return 1;
        }
        std::cout << engine.describe() << "\n";
        return 0;
    }

    print_usage();
    return 1;
}
