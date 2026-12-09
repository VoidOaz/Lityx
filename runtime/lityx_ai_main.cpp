#include "lityx_ai.hpp"
#include "lityx_knowledge_packs.hpp"

#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <iostream>
#include <sstream>
#include <string>
#include <vector>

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
    std::cerr << "Lityx Native AI Engine v2.4\n"
              << "Usage:\n"
              << "  lityx-ai train [--dataset <file.json|jsonl>] [--enable <pack1,pack2>] [--deep <pack1,pack2>] [--out <model.lai>] [--name <name>] [--size <auto|nano|micro|small|medium|large|xl>] [--epochs <N>] [--precision <f32|f16>] [--system <text>]\n"
              << "  lityx-ai ask --model <model.lai> --prompt <text> [--max-tokens <N>] [--temp <f>]\n"
              << "  lityx-ai info --model <model.lai>\n"
              << "  lityx-ai packs\n"
              << "  lityx-ai runai <model.lai>\n"
              << "  lityx-ai worker --model <model.lai>\n";
}

void add_pack_list(lityx::ai::LityxNeuralEngine& engine, const std::string& csv, bool deep) {
    std::stringstream ss(csv);
    std::string item;
    while (std::getline(ss, item, ',')) {
        size_t b = 0;
        while (b < item.size() && std::isspace(static_cast<unsigned char>(item[b]))) ++b;
        size_t e = item.size();
        while (e > b && std::isspace(static_cast<unsigned char>(item[e - 1]))) --e;
        std::string tok = item.substr(b, e - b);
        if (tok.empty()) continue;
        if (!engine.enable_knowledge_pack(tok, deep)) {
            std::cerr << "[Lityx AI] Warning: Unknown knowledge pack '" << tok << "'.\n";
        }
    }
}

} // namespace

int main(int argc, char** argv) {
    configure_utf8_console();

    if (argc < 2) {
        print_usage();
        return 1;
    }

    std::string cmd = argv[1];
    if (cmd == "packs") {
        std::cout << "Lityx Built-in AI Knowledge Packs:\n";
        for (const auto& m : lityx::ai::list_knowledge_packs()) {
            std::cout << "  - std:" << m.name
                      << " (std=" << m.std_count << ", deep=" << (m.std_count + m.deep_count) << " pairs): "
                      << m.description << "\n";
        }
        std::cout << "  - std:aiall : Enables all built-in knowledge packs together\n";
        return 0;
    }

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
        std::string out;
        std::string name = "lityx-model";
        std::string preset = "auto";
        std::string precision = "f32";
        std::string system_prompt;
        int64_t epochs = 0;
        std::vector<std::string> std_packs;
        std::vector<std::string> deep_packs;

        for (int i = 2; i < argc; ++i) {
            std::string arg = argv[i];
            if (arg == "--dataset" && i + 1 < argc) dataset = argv[++i];
            else if (arg == "--out" && i + 1 < argc) out = argv[++i];
            else if (arg == "--name" && i + 1 < argc) name = argv[++i];
            else if (arg == "--size" && i + 1 < argc) preset = argv[++i];
            else if (arg == "--precision" && i + 1 < argc) precision = argv[++i];
            else if (arg == "--system" && i + 1 < argc) system_prompt = argv[++i];
            else if (arg == "--epochs" && i + 1 < argc) epochs = std::strtoll(argv[++i], nullptr, 10);
            else if (arg == "--enable" && i + 1 < argc) std_packs.push_back(argv[++i]);
            else if (arg == "--deep" && i + 1 < argc) deep_packs.push_back(argv[++i]);
        }

        if (dataset.empty() && std_packs.empty() && deep_packs.empty()) {
            std::cerr << "error: --dataset or --enable/--deep knowledge pack is required\n";
            return 1;
        }

        if (out.empty()) {
            if (!dataset.empty()) {
                std::filesystem::path dp(dataset);
                out = (dp.parent_path() / (dp.stem().string() + ".lai")).string();
                if (out.empty()) out = "model.lai";
            } else {
                out = "model.lai";
            }
        }

        lityx::ai::LityxNeuralEngine engine(name, preset);
        for (const auto& p : std_packs) add_pack_list(engine, p, false);
        for (const auto& p : deep_packs) add_pack_list(engine, p, true);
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
