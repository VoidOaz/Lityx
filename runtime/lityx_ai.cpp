#include "lityx_ai.hpp"
#include "lityx_knowledge_packs.hpp"

#include <algorithm>
#include <array>
#include <cctype>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <limits>
#include <numeric>
#include <random>
#include <sstream>
#include <unordered_map>

#include <set>

#if defined(__AVX2__)
#include <immintrin.h>
#endif

#if defined(__linux__)
#include <dlfcn.h>
#include <sys/sysinfo.h>
#include <unistd.h>
#elif defined(_WIN32)
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <io.h>
#include <windows.h>
#include <winioctl.h>
#if defined(_MSC_VER)
#include <intrin.h>
#elif defined(__GNUC__) || defined(__clang__)
#include <cpuid.h>
#endif
#elif defined(__APPLE__)
#include <sys/sysctl.h>
#include <sys/types.h>
#endif

namespace lityx::ai {

namespace {

// ============================================================================
// Float16 IEEE-754 Conversion & FNV-1a Checksum Helpers
// ============================================================================
uint16_t float_to_f16(float value) {
    uint32_t x = 0;
    std::memcpy(&x, &value, sizeof(x));
    uint32_t sign = (x >> 16) & 0x8000U;
    int32_t exp = static_cast<int32_t>((x >> 23) & 0xFFU) - 127 + 15;
    uint32_t mant = x & 0x7FFFFFU;
    if (exp <= 0) {
        if (exp < -10) return static_cast<uint16_t>(sign);
        mant = (mant | 0x800000U) >> (1 - exp);
        return static_cast<uint16_t>(sign | ((mant + 0x1000U) >> 13));
    }
    if (exp >= 31) {
        return static_cast<uint16_t>(sign | 0x7C00U);
    }
    uint32_t rounded = mant + 0x1000U;
    if (rounded & 0x800000U) {
        rounded = 0;
        exp += 1;
        if (exp >= 31) return static_cast<uint16_t>(sign | 0x7C00U);
    }
    return static_cast<uint16_t>(sign | (static_cast<uint32_t>(exp) << 10) | (rounded >> 13));
}

float f16_to_float(uint16_t h) {
    uint32_t sign = static_cast<uint32_t>(h & 0x8000U) << 16;
    uint32_t exp = (h >> 10) & 0x1FU;
    uint32_t mant = h & 0x3FFU;
    uint32_t out = 0;
    if (exp == 0) {
        if (mant == 0) {
            out = sign;
        } else {
            exp = 1;
            while ((mant & 0x400U) == 0) {
                mant <<= 1;
                --exp;
            }
            mant &= 0x3FFU;
            out = sign | ((exp + 127 - 15) << 23) | (mant << 13);
        }
    } else if (exp == 31) {
        out = sign | 0x7F800000U | (mant << 13);
    } else {
        out = sign | ((exp + 127 - 15) << 23) | (mant << 13);
    }
    float res = 0.0f;
    std::memcpy(&res, &out, sizeof(res));
    return res;
}

uint64_t fnv1a_update(uint64_t hash, const void* data, size_t len) {
    const auto* p = static_cast<const uint8_t*>(data);
    for (size_t i = 0; i < len; ++i) {
        hash ^= static_cast<uint64_t>(p[i]);
        hash *= 1099511628211ULL;
    }
    return hash;
}

std::string format_duration(double secs) {
    if (secs < 0.0) secs = 0.0;
    uint64_t total = static_cast<uint64_t>(std::llround(secs));
    uint64_t h = total / 3600;
    uint64_t m = (total % 3600) / 60;
    uint64_t s = total % 60;
    std::ostringstream oss;
    if (h > 0) oss << h << "h " << m << "m " << s << "s";
    else if (m > 0) oss << m << "m " << s << "s";
    else if (secs < 10.0) oss << std::fixed << std::setprecision(1) << secs << "s";
    else oss << s << "s";
    return oss.str();
}

std::string format_bytes(uint64_t bytes) {
    std::ostringstream oss;
    oss << std::fixed << std::setprecision(2);
    if (bytes >= (1ULL << 30)) oss << (static_cast<double>(bytes) / (1ULL << 30)) << " GB";
    else if (bytes >= (1ULL << 20)) oss << (static_cast<double>(bytes) / (1ULL << 20)) << " MB";
    else if (bytes >= (1ULL << 10)) oss << (static_cast<double>(bytes) / (1ULL << 10)) << " KB";
    else oss << bytes << " B";
    return oss.str();
}

std::string to_lower_ascii(std::string s) {
    for (char& ch : s) {
        ch = static_cast<char>(std::tolower(static_cast<unsigned char>(ch)));
    }
    return s;
}

std::string to_lower_utf8(const std::string& s) {
    std::string out;
    out.reserve(s.size());
    for (size_t i = 0; i < s.size();) {
        unsigned char c0 = static_cast<unsigned char>(s[i]);
        if (c0 < 0x80U) {
            if (c0 == 'I') out.push_back('i');
            else out.push_back(static_cast<char>(std::tolower(c0)));
            ++i;
            continue;
        }
        if (i + 1 < s.size()) {
            unsigned char c1 = static_cast<unsigned char>(s[i + 1]);
            // Turkish & common Latin UTF-8 uppercase -> lowercase
            if (c0 == 0xC4U && c1 == 0xB0U) { out.push_back('i'); i += 2; continue; } // İ -> i
            if (c0 == 0xC5U && c1 == 0x9EU) { out.push_back(static_cast<char>(0xC5U)); out.push_back(static_cast<char>(0x9FU)); i += 2; continue; } // Ş -> ş
            if (c0 == 0xC4U && c1 == 0x9EU) { out.push_back(static_cast<char>(0xC4U)); out.push_back(static_cast<char>(0x9FU)); i += 2; continue; } // Ğ -> ğ
            if (c0 == 0xC3U && c1 == 0x9CU) { out.push_back(static_cast<char>(0xC3U)); out.push_back(static_cast<char>(0xBCU)); i += 2; continue; } // Ü -> ü
            if (c0 == 0xC3U && c1 == 0x96U) { out.push_back(static_cast<char>(0xC3U)); out.push_back(static_cast<char>(0xB6U)); i += 2; continue; } // Ö -> ö
            if (c0 == 0xC3U && c1 == 0x87U) { out.push_back(static_cast<char>(0xC3U)); out.push_back(static_cast<char>(0xA7U)); i += 2; continue; } // Ç -> ç
            if (c0 == 0xC3U && c1 == 0x82U) { out.push_back(static_cast<char>(0xC3U)); out.push_back(static_cast<char>(0xA2U)); i += 2; continue; } // Â -> â
            if (c0 == 0xC3U && c1 == 0x8EU) { out.push_back(static_cast<char>(0xC3U)); out.push_back(static_cast<char>(0xAEU)); i += 2; continue; } // Î -> î
            if (c0 == 0xC3U && c1 == 0x9BU) { out.push_back(static_cast<char>(0xC3U)); out.push_back(static_cast<char>(0xBBU)); i += 2; continue; } // Û -> û
        }
        out.push_back(s[i++]);
    }
    return out;
}

std::string fold_turkish_ascii(const std::string& s) {
    std::string low = to_lower_utf8(s);
    std::string out;
    out.reserve(low.size());
    for (size_t i = 0; i < low.size();) {
        unsigned char c0 = static_cast<unsigned char>(low[i]);
        if (c0 < 0x80U) {
            out.push_back(static_cast<char>(c0));
            ++i;
            continue;
        }
        if (i + 1 < low.size()) {
            unsigned char c1 = static_cast<unsigned char>(low[i + 1]);
            if (c0 == 0xC4U && c1 == 0xB1U) { out.push_back('i'); i += 2; continue; } // ı -> i
            if (c0 == 0xC5U && c1 == 0x9FU) { out.push_back('s'); i += 2; continue; } // ş -> s
            if (c0 == 0xC4U && c1 == 0x9FU) { out.push_back('g'); i += 2; continue; } // ğ -> g
            if (c0 == 0xC3U && c1 == 0xBCU) { out.push_back('u'); i += 2; continue; } // ü -> u
            if (c0 == 0xC3U && c1 == 0xB6U) { out.push_back('o'); i += 2; continue; } // ö -> o
            if (c0 == 0xC3U && c1 == 0xA7U) { out.push_back('c'); i += 2; continue; } // ç -> c
            if (c0 == 0xC3U && c1 == 0xA2U) { out.push_back('a'); i += 2; continue; } // â -> a
            if (c0 == 0xC3U && c1 == 0xAEU) { out.push_back('i'); i += 2; continue; } // î -> i
            if (c0 == 0xC3U && c1 == 0xBBU) { out.push_back('u'); i += 2; continue; } // û -> u
        }
        out.push_back(low[i++]);
    }
    return out;
}

bool is_valid_utf8_bytes(const std::string& s) {
    size_t i = 0;
    const size_t n = s.size();
    while (i < n) {
        unsigned char b0 = static_cast<unsigned char>(s[i]);
        if (b0 < 0x80U) {
            ++i;
            continue;
        }
        size_t need = 0;
        if (b0 >= 0xC2U && b0 <= 0xDFU) need = 2;
        else if (b0 >= 0xE0U && b0 <= 0xEFU) need = 3;
        else if (b0 >= 0xF0U && b0 <= 0xF4U) need = 4;
        else return false;
        if (i + need > n) return false;
        for (size_t k = 1; k < need; ++k) {
            if ((static_cast<unsigned char>(s[i + k]) & 0xC0U) != 0x80U) return false;
        }
        i += need;
    }
    return true;
}

std::string sanitize_utf8(const std::string& s) {
    std::string out;
    out.reserve(s.size());
    size_t i = 0;
    const size_t n = s.size();
    while (i < n) {
        unsigned char b0 = static_cast<unsigned char>(s[i]);
        if (b0 < 0x80U) {
            out.push_back(static_cast<char>(b0));
            ++i;
            continue;
        }
        size_t need = 0;
        if (b0 >= 0xC2U && b0 <= 0xDFU) need = 2;
        else if (b0 >= 0xE0U && b0 <= 0xEFU) need = 3;
        else if (b0 >= 0xF0U && b0 <= 0xF4U) need = 4;
        if (need > 0 && i + need <= n) {
            bool ok = true;
            for (size_t k = 1; k < need; ++k) {
                if ((static_cast<unsigned char>(s[i + k]) & 0xC0U) != 0x80U) { ok = false; break; }
            }
            if (ok) {
                out.append(s, i, need);
                i += need;
                continue;
            }
        }
        ++i;
    }
    return out;
}

bool read_utf8_console_line(std::string& out) {
#if defined(_WIN32)
    if (_isatty(_fileno(stdin))) {
        HANDLE hIn = GetStdHandle(STD_INPUT_HANDLE);
        if (hIn != INVALID_HANDLE_VALUE && hIn != nullptr) {
            std::wstring wbuf(4096, L'\0');
            DWORD nread = 0;
            if (ReadConsoleW(hIn, wbuf.data(), static_cast<DWORD>(wbuf.size()), &nread, nullptr)) {
                if (nread == 0) return false;
                while (nread > 0 && (wbuf[nread - 1] == L'\n' || wbuf[nread - 1] == L'\r')) {
                    --nread;
                }
                if (nread == 0) {
                    out.clear();
                    return true;
                }
                int need = WideCharToMultiByte(CP_UTF8, 0, wbuf.data(), static_cast<int>(nread), nullptr, 0, nullptr, nullptr);
                if (need > 0) {
                    out.resize(static_cast<size_t>(need));
                    WideCharToMultiByte(CP_UTF8, 0, wbuf.data(), static_cast<int>(nread), out.data(), need, nullptr, nullptr);
                    return true;
                }
            }
        }
    }
#endif
    if (!std::getline(std::cin, out)) return false;
    if (!out.empty() && out.back() == '\r') out.pop_back();
    return true;
}

std::string trim_str(const std::string& s) {
    size_t b = 0;
    while (b < s.size() && std::isspace(static_cast<unsigned char>(s[b]))) ++b;
    size_t e = s.size();
    while (e > b && std::isspace(static_cast<unsigned char>(s[e - 1]))) --e;
    return s.substr(b, e - b);
}

std::string base64_encode(const std::string& input) {
    static constexpr char tbl[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    std::string out;
    out.reserve(((input.size() + 2) / 3) * 4);
    for (size_t j = 0; j < input.size(); j += 3) {
        uint32_t b0 = static_cast<unsigned char>(input[j]);
        uint32_t b1 = (j + 1 < input.size()) ? static_cast<unsigned char>(input[j + 1]) : 0U;
        uint32_t b2 = (j + 2 < input.size()) ? static_cast<unsigned char>(input[j + 2]) : 0U;
        uint32_t triple = (b0 << 16) | (b1 << 8) | b2;
        out.push_back(tbl[(triple >> 18) & 0x3FU]);
        out.push_back(tbl[(triple >> 12) & 0x3FU]);
        out.push_back((j + 1 < input.size()) ? tbl[(triple >> 6) & 0x3FU] : '=');
        out.push_back((j + 2 < input.size()) ? tbl[triple & 0x3FU] : '=');
    }
    return out;
}

std::string base64_decode(const std::string& in) {
    static int T[256];
    static bool init = false;
    if (!init) {
        std::fill(std::begin(T), std::end(T), -1);
        const char* tbl = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        for (int i = 0; i < 64; ++i) T[static_cast<unsigned char>(tbl[i])] = i;
        init = true;
    }
    std::string out;
    out.reserve((in.size() * 3) / 4);
    int val = 0, valb = -8;
    for (unsigned char c : in) {
        if (T[c] == -1) {
            if (c == '=') break;
            continue;
        }
        val = (val << 6) + T[c];
        valb += 6;
        if (valb >= 0) {
            out.push_back(static_cast<char>((val >> valb) & 0xFF));
            valb -= 8;
        }
    }
    return out;
}

// ============================================================================
// Minimal Spec-Compliant JSON Value Parser (for .json & .jsonl datasets)
// ============================================================================
struct JsonVal {
    enum class Kind { Null, Bool, Number, String, Array, Object } kind = Kind::Null;
    bool bool_val = false;
    double num_val = 0.0;
    std::string str_val;
    std::vector<JsonVal> arr_val;
    std::vector<std::pair<std::string, JsonVal>> obj_val;

    const JsonVal* get(const std::string& key) const {
        if (kind != Kind::Object) return nullptr;
        for (const auto& kv : obj_val) {
            if (kv.first == key) return &kv.second;
        }
        return nullptr;
    }

    std::string get_str(const std::string& key) const {
        const JsonVal* v = get(key);
        if (!v) return {};
        if (v->kind == Kind::String) return v->str_val;
        return {};
    }
};

class JsonParser {
public:
    explicit JsonParser(const std::string& src) : src_(src) {}

    bool parse(JsonVal& out, std::string& err) {
        skip_ws();
        if (!parse_val(out, err)) return false;
        skip_ws();
        if (pos_ != src_.size()) {
            err = "Unexpected trailing characters in JSON";
            return false;
        }
        return true;
    }

private:
    const std::string& src_;
    size_t pos_ = 0;

    void skip_ws() {
        while (pos_ < src_.size() &&
               (src_[pos_] == ' ' || src_[pos_] == '\t' || src_[pos_] == '\r' || src_[pos_] == '\n')) {
            ++pos_;
        }
    }

    static void append_utf8(std::string& out, uint32_t cp) {
        if (cp <= 0x7F) {
            out.push_back(static_cast<char>(cp));
        } else if (cp <= 0x7FF) {
            out.push_back(static_cast<char>(0xC0 | ((cp >> 6) & 0x1F)));
            out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
        } else if (cp <= 0xFFFF) {
            out.push_back(static_cast<char>(0xE0 | ((cp >> 12) & 0x0F)));
            out.push_back(static_cast<char>(0x80 | ((cp >> 6) & 0x3F)));
            out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
        } else {
            out.push_back(static_cast<char>(0xF0 | ((cp >> 18) & 0x07)));
            out.push_back(static_cast<char>(0x80 | ((cp >> 12) & 0x3F)));
            out.push_back(static_cast<char>(0x80 | ((cp >> 6) & 0x3F)));
            out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
        }
    }

    bool parse_hex4(uint32_t& val) {
        if (pos_ + 4 > src_.size()) return false;
        val = 0;
        for (int i = 0; i < 4; ++i) {
            char c = src_[pos_++];
            val <<= 4;
            if (c >= '0' && c <= '9') val |= static_cast<uint32_t>(c - '0');
            else if (c >= 'a' && c <= 'f') val |= static_cast<uint32_t>(c - 'a' + 10);
            else if (c >= 'A' && c <= 'F') val |= static_cast<uint32_t>(c - 'A' + 10);
            else return false;
        }
        return true;
    }

    bool parse_string(std::string& out, std::string& err) {
        if (pos_ >= src_.size() || src_[pos_] != '"') {
            err = "Expected '\"'";
            return false;
        }
        ++pos_;
        out.clear();
        while (pos_ < src_.size()) {
            char c = src_[pos_++];
            if (c == '"') return true;
            if (c == '\\') {
                if (pos_ >= src_.size()) {
                    err = "Unterminated escape in JSON string";
                    return false;
                }
                char esc = src_[pos_++];
                switch (esc) {
                    case '"': out.push_back('"'); break;
                    case '\\': out.push_back('\\'); break;
                    case '/': out.push_back('/'); break;
                    case 'b': out.push_back('\b'); break;
                    case 'f': out.push_back('\f'); break;
                    case 'n': out.push_back('\n'); break;
                    case 'r': out.push_back('\r'); break;
                    case 't': out.push_back('\t'); break;
                    case 'u': {
                        uint32_t cp = 0;
                        if (!parse_hex4(cp)) {
                            err = "Invalid \\uXXXX escape in JSON string";
                            return false;
                        }
                        if (cp >= 0xD800 && cp <= 0xDBFF && pos_ + 2 <= src_.size() &&
                            src_[pos_] == '\\' && src_[pos_ + 1] == 'u') {
                            size_t save = pos_;
                            pos_ += 2;
                            uint32_t lo = 0;
                            if (parse_hex4(lo) && lo >= 0xDC00 && lo <= 0xDFFF) {
                                cp = 0x10000 + (((cp - 0xD800) << 10) | (lo - 0xDC00));
                            } else {
                                pos_ = save;
                            }
                        }
                        append_utf8(out, cp);
                        break;
                    }
                    default: out.push_back(esc); break;
                }
            } else {
                out.push_back(c);
            }
        }
        err = "Unterminated JSON string";
        return false;
    }

    bool parse_val(JsonVal& out, std::string& err) {
        skip_ws();
        if (pos_ >= src_.size()) {
            err = "Unexpected end of JSON";
            return false;
        }
        char c = src_[pos_];
        if (c == '"') {
            out.kind = JsonVal::Kind::String;
            return parse_string(out.str_val, err);
        }
        if (c == '{') {
            out.kind = JsonVal::Kind::Object;
            ++pos_;
            skip_ws();
            if (pos_ < src_.size() && src_[pos_] == '}') {
                ++pos_;
                return true;
            }
            while (pos_ < src_.size()) {
                skip_ws();
                std::string k;
                if (!parse_string(k, err)) return false;
                skip_ws();
                if (pos_ >= src_.size() || src_[pos_] != ':') {
                    err = "Expected ':' in JSON object";
                    return false;
                }
                ++pos_;
                JsonVal v;
                if (!parse_val(v, err)) return false;
                out.obj_val.emplace_back(std::move(k), std::move(v));
                skip_ws();
                if (pos_ < src_.size() && src_[pos_] == ',') {
                    ++pos_;
                    continue;
                }
                if (pos_ < src_.size() && src_[pos_] == '}') {
                    ++pos_;
                    return true;
                }
                err = "Expected ',' or '}' in JSON object";
                return false;
            }
            err = "Unterminated JSON object";
            return false;
        }
        if (c == '[') {
            out.kind = JsonVal::Kind::Array;
            ++pos_;
            skip_ws();
            if (pos_ < src_.size() && src_[pos_] == ']') {
                ++pos_;
                return true;
            }
            while (pos_ < src_.size()) {
                JsonVal v;
                if (!parse_val(v, err)) return false;
                out.arr_val.push_back(std::move(v));
                skip_ws();
                if (pos_ < src_.size() && src_[pos_] == ',') {
                    ++pos_;
                    continue;
                }
                if (pos_ < src_.size() && src_[pos_] == ']') {
                    ++pos_;
                    return true;
                }
                err = "Expected ',' or ']' in JSON array";
                return false;
            }
            err = "Unterminated JSON array";
            return false;
        }
        if (src_.compare(pos_, 4, "true") == 0) {
            out.kind = JsonVal::Kind::Bool;
            out.bool_val = true;
            pos_ += 4;
            return true;
        }
        if (src_.compare(pos_, 5, "false") == 0) {
            out.kind = JsonVal::Kind::Bool;
            out.bool_val = false;
            pos_ += 5;
            return true;
        }
        if (src_.compare(pos_, 4, "null") == 0) {
            out.kind = JsonVal::Kind::Null;
            pos_ += 4;
            return true;
        }
        if (c == '-' || (c >= '0' && c <= '9')) {
            const char* start = src_.c_str() + pos_;
            char* end = nullptr;
            double num = std::strtod(start, &end);
            if (end == start) {
                err = "Invalid number in JSON";
                return false;
            }
            pos_ = static_cast<size_t>(end - src_.c_str());
            out.kind = JsonVal::Kind::Number;
            out.num_val = num;
            return true;
        }
        err = std::string("Unexpected character '") + c + "' in JSON";
        return false;
    }
};

void extract_examples_from_json(const JsonVal& v, std::vector<TrainingExample>& out) {
    if (v.kind == JsonVal::Kind::Array) {
        for (const auto& item : v.arr_val) {
            extract_examples_from_json(item, out);
        }
        return;
    }
    if (v.kind != JsonVal::Kind::Object) return;

    // Nested wrappers like {"data": [...]} or {"examples": [...]} or {"items": [...]}
    for (const char* wrap_key : {"data", "examples", "items", "dataset", "records"}) {
        if (const JsonVal* sub = v.get(wrap_key)) {
            if (sub->kind == JsonVal::Kind::Array) {
                extract_examples_from_json(*sub, out);
                return;
            }
        }
    }

    // Chat formats: {"messages": [{"role": "user", "content": ...}, {"role": "assistant", "content": ...}]}
    for (const char* chat_key : {"messages", "conversations"}) {
        if (const JsonVal* arr = v.get(chat_key)) {
            if (arr->kind == JsonVal::Kind::Array) {
                std::string pending_user;
                for (const auto& msg : arr->arr_val) {
                    if (msg.kind != JsonVal::Kind::Object) continue;
                    std::string role = to_lower_ascii(msg.get_str("role"));
                    if (role.empty()) role = to_lower_ascii(msg.get_str("from"));
                    std::string content = msg.get_str("content");
                    if (content.empty()) content = msg.get_str("value");
                    if (content.empty()) content = msg.get_str("text");
                    if (role == "user" || role == "human" || role == "kullanici") {
                        pending_user = trim_str(content);
                    } else if ((role == "assistant" || role == "gpt" || role == "bot" || role == "model" || role == "asistan") &&
                               !pending_user.empty()) {
                        std::string resp = trim_str(content);
                        if (!resp.empty()) {
                            out.push_back({pending_user, resp});
                        }
                        pending_user.clear();
                    }
                }
                return;
            }
        }
    }

    // Standard key-pair schemas
    std::string prompt;
    for (const char* pk : {"prompt", "question", "input", "instruction", "soru", "user", "q", "query"}) {
        std::string s = v.get_str(pk);
        if (!s.empty()) {
            prompt = trim_str(s);
            break;
        }
    }
    // Instruction + optional input concatenation
    std::string inst = trim_str(v.get_str("instruction"));
    std::string inp = trim_str(v.get_str("input"));
    if (!inst.empty() && !inp.empty() && prompt == inst) {
        prompt = inst + "\n" + inp;
    }

    std::string response;
    for (const char* rk : {"response", "completion", "answer", "output", "cevap", "assistant", "a", "reply", "target"}) {
        std::string s = v.get_str(rk);
        if (!s.empty()) {
            response = trim_str(s);
            break;
        }
    }

    if (!prompt.empty() && !response.empty()) {
        out.push_back({prompt, response});
        return;
    }

    // Single {"text": "..."} fallback
    std::string txt = trim_str(v.get_str("text"));
    if (!txt.empty()) {
        auto nl = txt.find('\n');
        if (nl != std::string::npos) {
            std::string p = trim_str(txt.substr(0, nl));
            std::string r = trim_str(txt.substr(nl + 1));
            if (!p.empty() && !r.empty()) {
                out.push_back({p, r});
                return;
            }
        }
        out.push_back({txt, txt});
    }
}

// ============================================================================
// Binary Stream Serialization Helpers
// ============================================================================
class BinWriter {
public:
    explicit BinWriter(const std::string& path) : ofs_(path, std::ios::binary) {}
    bool ok() const { return ofs_.is_open() && ofs_.good(); }

    void write_raw(const void* data, size_t len) {
        if (!len) return;
        ofs_.write(static_cast<const char*>(data), static_cast<std::streamsize>(len));
        hash_ = fnv1a_update(hash_, data, len);
    }

    template <typename T>
    void write_pod(const T& val) {
        write_raw(&val, sizeof(T));
    }

    void write_str(const std::string& s) {
        uint32_t len = static_cast<uint32_t>(s.size());
        write_pod(len);
        write_raw(s.data(), len);
    }

    void write_tensor(const std::vector<float>& t, ModelPrecision prec) {
        uint64_t count = static_cast<uint64_t>(t.size());
        uint8_t dtype = static_cast<uint8_t>(prec);
        write_pod(count);
        write_pod(dtype);
        if (prec == ModelPrecision::F32) {
            constexpr size_t CHUNK = 65536;
            for (size_t i = 0; i < t.size(); i += CHUNK) {
                size_t n = std::min(CHUNK, t.size() - i);
                write_raw(t.data() + i, n * sizeof(float));
            }
        } else {
            std::vector<uint16_t> buf(std::min<size_t>(65536, t.size()));
            for (size_t i = 0; i < t.size(); i += buf.size()) {
                size_t n = std::min(buf.size(), t.size() - i);
                for (size_t j = 0; j < n; ++j) {
                    buf[j] = float_to_f16(t[i + j]);
                }
                write_raw(buf.data(), n * sizeof(uint16_t));
            }
        }
    }

    void write_footer_checksum() {
        uint64_t final_hash = hash_;
        ofs_.write(reinterpret_cast<const char*>(&final_hash), sizeof(final_hash));
        ofs_.flush();
    }

private:
    std::ofstream ofs_;
    uint64_t hash_ = 14695981039346656037ULL;
};

class BinReader {
public:
    explicit BinReader(const std::string& path) : ifs_(path, std::ios::binary) {}
    bool ok() const { return ifs_.is_open() && ifs_.good(); }

    bool read_raw(void* dst, size_t len) {
        if (!len) return true;
        ifs_.read(static_cast<char*>(dst), static_cast<std::streamsize>(len));
        if (!ifs_.good()) return false;
        hash_ = fnv1a_update(hash_, dst, len);
        return true;
    }

    template <typename T>
    bool read_pod(T& val) {
        return read_raw(&val, sizeof(T));
    }

    bool read_str(std::string& out, uint32_t max_len = 1U << 24) {
        uint32_t len = 0;
        if (!read_pod(len) || len > max_len) return false;
        out.resize(len);
        return read_raw(out.data(), len);
    }

    bool read_tensor(std::vector<float>& t, size_t expected_count) {
        uint64_t count = 0;
        uint8_t dtype = 0;
        if (!read_pod(count) || !read_pod(dtype)) return false;
        if (count != expected_count) return false;
        t.resize(expected_count);
        if (dtype == 0) {
            constexpr size_t CHUNK = 65536;
            for (size_t i = 0; i < expected_count; i += CHUNK) {
                size_t n = std::min(CHUNK, expected_count - i);
                if (!read_raw(t.data() + i, n * sizeof(float))) return false;
            }
            return true;
        }
        if (dtype == 1) {
            std::vector<uint16_t> buf(std::min<size_t>(65536, expected_count));
            for (size_t i = 0; i < expected_count; i += buf.size()) {
                size_t n = std::min(buf.size(), expected_count - i);
                if (!read_raw(buf.data(), n * sizeof(uint16_t))) return false;
                for (size_t j = 0; j < n; ++j) {
                    t[i + j] = f16_to_float(buf[j]);
                }
            }
            return true;
        }
        return false;
    }

    bool verify_footer_checksum() {
        uint64_t expected = hash_;
        uint64_t stored = 0;
        ifs_.read(reinterpret_cast<char*>(&stored), sizeof(stored));
        return ifs_.good() && stored == expected;
    }

private:
    std::ifstream ifs_;
    uint64_t hash_ = 14695981039346656037ULL;
};

// ============================================================================
// Optional Dynamic Runtime CBLAS Loader (OpenBLAS / MKL / Accelerate)
// ============================================================================
using CblasSgemmFn = void (*)(
    int Order, int TransA, int TransB,
    int M, int N, int K,
    float alpha, const float* A, int lda,
    const float* B, int ldb,
    float beta, float* C, int ldc
);
static CblasSgemmFn g_cblas_sgemm = nullptr;
static std::string g_cblas_name = "None";
static std::once_flag g_cblas_init_once;

void init_dynamic_cblas() {
    std::call_once(g_cblas_init_once, []() {
#if defined(__linux__)
        const std::pair<const char*, const char*> libs[] = {
            {"libopenblas.so.0", "OpenBLAS"},
            {"libopenblas.so", "OpenBLAS"},
            {"libmkl_rt.so", "Intel MKL"},
        };
        for (const auto& entry : libs) {
            if (void* h = dlopen(entry.first, RTLD_LAZY | RTLD_LOCAL)) {
                auto fn = reinterpret_cast<CblasSgemmFn>(dlsym(h, "cblas_sgemm"));
                if (fn) {
                    g_cblas_sgemm = fn;
                    g_cblas_name = entry.second;
                    return;
                }
                dlclose(h);
            }
        }
#elif defined(_WIN32)
        const std::pair<const char*, const char*> libs[] = {
            {"libopenblas.dll", "OpenBLAS"},
            {"openblas.dll", "OpenBLAS"},
            {"mkl_rt.dll", "Intel MKL"},
        };
        for (const auto& entry : libs) {
            if (HMODULE h = LoadLibraryA(entry.first)) {
                auto fn = reinterpret_cast<CblasSgemmFn>(GetProcAddress(h, "cblas_sgemm"));
                if (fn) {
                    g_cblas_sgemm = fn;
                    g_cblas_name = entry.second;
                    return;
                }
                FreeLibrary(h);
            }
        }
#elif defined(__APPLE__)
        if (void* h = dlopen("/System/Library/Frameworks/Accelerate.framework/Accelerate", RTLD_LAZY | RTLD_LOCAL)) {
            auto fn = reinterpret_cast<CblasSgemmFn>(dlsym(h, "cblas_sgemm"));
            if (fn) {
                g_cblas_sgemm = fn;
                g_cblas_name = "Apple Accelerate";
                return;
            }
            dlclose(h);
        }
#endif
    });
}

// ============================================================================
// Runtime Handle Registry (for extern "C" Lityx ABI)
// ============================================================================
std::mutex g_ai_registry_mu;
uint64_t g_next_ai_id = 1;
std::unordered_map<uint64_t, std::unique_ptr<LityxNeuralEngine>> g_ai_models;

LityxStrSlice make_c_slice(const std::string& s) {
    if (s.empty()) return {nullptr, 0};
    auto* buf = static_cast<uint8_t*>(std::malloc(s.size() + 1));
    if (!buf) return {nullptr, 0};
    std::memcpy(buf, s.data(), s.size());
    buf[s.size()] = '\0';
    return {buf, s.size()};
}

std::string c_bytes_to_str(const uint8_t* ptr, size_t len) {
    if (!ptr || len == 0) return {};
    return std::string(reinterpret_cast<const char*>(ptr), len);
}

} // namespace

// ============================================================================
// ThreadPool
// ============================================================================
ThreadPool::ThreadPool(uint32_t num_threads) {
    uint32_t n = num_threads > 1 ? (num_threads - 1) : 0;
    workers_.reserve(n);
    for (uint32_t i = 0; i < n; ++i) {
        const size_t worker_id = static_cast<size_t>(i) + 1;
        workers_.emplace_back([this, worker_id]() {
            uint64_t local_gen = 0;
            while (true) {
                const std::function<void(size_t, size_t, size_t)>* fn = nullptr;
                size_t total = 0;
                {
                    std::unique_lock<std::mutex> lock(mu_);
                    cv_work_.wait(lock, [&]() { return stop_ || generation_ != local_gen; });
                    if (stop_) return;
                    local_gen = generation_;
                    fn = active_fn_;
                    total = total_items_;
                }

                const size_t nthreads = workers_.size() + 1;
                const size_t chunk = std::max<size_t>(1, (total + nthreads * 3 - 1) / (nthreads * 3));
                while (true) {
                    size_t begin = next_idx_.fetch_add(chunk, std::memory_order_relaxed);
                    if (begin >= total) break;
                    size_t end = std::min(total, begin + chunk);
                    (*fn)(worker_id, begin, end);
                }

                {
                    std::lock_guard<std::mutex> lock(mu_);
                    if (--active_workers_ == 0) {
                        cv_done_.notify_one();
                    }
                }
            }
        });
    }
}

ThreadPool::~ThreadPool() {
    {
        std::lock_guard<std::mutex> lock(mu_);
        stop_ = true;
    }
    cv_work_.notify_all();
    for (auto& w : workers_) {
        if (w.joinable()) w.join();
    }
}

void ThreadPool::parallel_for_indexed(size_t total, const std::function<void(size_t, size_t, size_t)>& fn) {
    if (total == 0) return;
    if (workers_.empty() || total <= 1) {
        fn(0, 0, total);
        return;
    }
    {
        std::lock_guard<std::mutex> lock(mu_);
        active_fn_ = &fn;
        total_items_ = total;
        next_idx_.store(0, std::memory_order_relaxed);
        active_workers_ = workers_.size();
        ++generation_;
    }
    cv_work_.notify_all();

    const size_t nthreads = workers_.size() + 1;
    const size_t chunk = std::max<size_t>(1, (total + nthreads * 3 - 1) / (nthreads * 3));
    while (true) {
        size_t begin = next_idx_.fetch_add(chunk, std::memory_order_relaxed);
        if (begin >= total) break;
        size_t end = std::min(total, begin + chunk);
        fn(0, begin, end);
    }

    std::unique_lock<std::mutex> lock(mu_);
    cv_done_.wait(lock, [&]() { return active_workers_ == 0; });
}

void ThreadPool::parallel_for(size_t total, const std::function<void(size_t, size_t)>& fn) {
    if (total == 0) return;
    if (workers_.empty() || total <= 1) {
        fn(0, total);
        return;
    }
    parallel_for_indexed(total, [&](size_t /*worker_id*/, size_t b, size_t e) {
        fn(b, e);
    });
}

// ============================================================================
// BpeTokenizer
// ============================================================================
BpeTokenizer::BpeTokenizer() {
    id_to_bytes_.resize(BASE_VOCAB);
    id_to_bytes_[TOK_PAD] = "";
    id_to_bytes_[TOK_BOS] = "";
    id_to_bytes_[TOK_EOS] = "";
    id_to_bytes_[TOK_USER] = "";
    id_to_bytes_[TOK_BOT] = "";
    id_to_bytes_[TOK_SEP] = "";
    for (uint32_t b = 0; b < 256; ++b) {
        id_to_bytes_[BYTE_OFFSET + b] = std::string(1, static_cast<char>(b));
    }
    rebuild_merge_lookup();
}

void BpeTokenizer::rebuild_merge_lookup() {
    merge_lookup_.clear();
    merge_lookup_.reserve(merges_.size());
    for (const auto& m : merges_) {
        uint64_t key = (static_cast<uint64_t>(m.left) << 32) | static_cast<uint64_t>(m.right);
        merge_lookup_.emplace_back(key, m.merged_id);
    }
    std::sort(merge_lookup_.begin(), merge_lookup_.end(),
              [](const auto& a, const auto& b) { return a.first < b.first; });

    const size_t vsz = id_to_bytes_.size();
    tok_boundary_ok_.assign(vsz, 0);
    tok_next_pending_.assign(vsz, -1);
    for (size_t id = 0; id < vsz; ++id) {
        if (id < NUM_SPECIAL) {
            tok_boundary_ok_[id] = (id == TOK_EOS) ? 1 : 0;
            tok_next_pending_[id] = (id == TOK_EOS) ? 0 : -1;
            continue;
        }
        const std::string& bytes = id_to_bytes_[id];
        if (bytes.empty()) continue;
        int st = 0;
        bool ok = true;
        for (unsigned char b : bytes) {
            if (st > 0) {
                if ((b & 0xC0U) != 0x80U) { ok = false; break; }
                --st;
            } else {
                if (b < 0x80U) st = 0;
                else if (b >= 0xC2U && b <= 0xDFU) st = 1;
                else if (b >= 0xE0U && b <= 0xEFU) st = 2;
                else if (b >= 0xF0U && b <= 0xF4U) st = 3;
                else { ok = false; break; }
            }
        }
        tok_boundary_ok_[id] = ok ? 1 : 0;
        tok_next_pending_[id] = ok ? static_cast<int8_t>(st) : -1;
    }
}

bool BpeTokenizer::token_allowed_at_boundary(uint32_t id) const {
    if (id >= tok_boundary_ok_.size()) return false;
    return tok_boundary_ok_[id] != 0;
}

bool BpeTokenizer::token_valid_with_pending(uint32_t id, int pending_cont, int& next_pending) const {
    if (id >= id_to_bytes_.size()) return false;
    if (pending_cont <= 0) {
        if (id < tok_boundary_ok_.size() && tok_boundary_ok_[id]) {
            next_pending = static_cast<int>(tok_next_pending_[id]);
            return true;
        }
        return false;
    }
    if (id < NUM_SPECIAL) return false;
    const std::string& bytes = id_to_bytes_[id];
    if (bytes.empty()) return false;
    int st = pending_cont;
    for (unsigned char b : bytes) {
        if (st > 0) {
            if ((b & 0xC0U) != 0x80U) return false;
            --st;
        } else {
            if (b < 0x80U) st = 0;
            else if (b >= 0xC2U && b <= 0xDFU) st = 1;
            else if (b >= 0xE0U && b <= 0xEFU) st = 2;
            else if (b >= 0xF0U && b <= 0xF4U) st = 3;
            else return false;
        }
    }
    next_pending = st;
    return true;
}

int64_t BpeTokenizer::find_merge(uint32_t a, uint32_t b) const {
    uint64_t key = (static_cast<uint64_t>(a) << 32) | static_cast<uint64_t>(b);
    auto it = std::lower_bound(
        merge_lookup_.begin(), merge_lookup_.end(), key,
        [](const auto& entry, uint64_t target) { return entry.first < target; });
    if (it != merge_lookup_.end() && it->first == key) {
        return static_cast<int64_t>(it->second);
    }
    return -1;
}

void BpeTokenizer::train(const std::vector<std::string>& corpus, uint32_t max_vocab_size) {
    id_to_bytes_.resize(BASE_VOCAB);
    merges_.clear();
    if (max_vocab_size <= BASE_VOCAB) {
        rebuild_merge_lookup();
        return;
    }

    // Step 1: Collect all valid multi-byte UTF-8 codepoints (Turkish letters, Unicode symbols, etc.)
    // Pre-merging them as atomic tokens ensures Turkish chars (ı, İ, ö, Ö, ü, Ü, ğ, Ğ, ş, Ş, ç, Ç)
    // are never broken across BPE subword boundaries or suppressed by byte-level penalties.
    std::unordered_map<std::string, uint32_t> mb_freq;
    mb_freq.reserve(512);
    for (const auto& text : corpus) {
        for (size_t i = 0; i < text.size();) {
            unsigned char b0 = static_cast<unsigned char>(text[i]);
            if (b0 < 0x80U) {
                ++i;
                continue;
            }
            size_t need = 0;
            if (b0 >= 0xC2U && b0 <= 0xDFU) need = 2;
            else if (b0 >= 0xE0U && b0 <= 0xEFU) need = 3;
            else if (b0 >= 0xF0U && b0 <= 0xF4U) need = 4;
            if (need > 0 && i + need <= text.size()) {
                bool ok = true;
                for (size_t k = 1; k < need; ++k) {
                    if ((static_cast<unsigned char>(text[i + k]) & 0xC0U) != 0x80U) { ok = false; break; }
                }
                if (ok) {
                    mb_freq[text.substr(i, need)] += 1;
                    i += need;
                    continue;
                }
            }
            ++i;
        }
    }

    static const char* kTurkishUtf8[] = {
        "\xC3\xA7", "\xC3\x87", // ç Ç
        "\xC4\x9F", "\xC4\x9E", // ğ Ğ
        "\xC4\xB1", "\xC4\xB0", // ı İ
        "\xC3\xB6", "\xC3\x96", // ö Ö
        "\xC5\x9F", "\xC5\x9E", // ş Ş
        "\xC3\xBC", "\xC3\x9C", // ü Ü
    };
    const uint32_t total_budget = max_vocab_size - BASE_VOCAB;
    if (total_budget >= 48) {
        for (const char* tr_ch : kTurkishUtf8) {
            auto it = mb_freq.find(tr_ch);
            if (it == mb_freq.end()) mb_freq.emplace(tr_ch, 1U);
            else it->second += 1000U;
        }
    }

    std::vector<std::pair<uint32_t, std::string>> mb_ranked;
    mb_ranked.reserve(mb_freq.size());
    for (const auto& kv : mb_freq) {
        mb_ranked.emplace_back(kv.second, kv.first);
    }
    std::sort(mb_ranked.begin(), mb_ranked.end(),
              [](const auto& a, const auto& b) {
                  if (a.first != b.first) return a.first > b.first;
                  return a.second < b.second;
              });

    const uint32_t utf8_merge_cap = std::max<uint32_t>(
        std::min<uint32_t>(total_budget, 24U),
        (total_budget * 45U) / 100U);
    std::unordered_map<uint64_t, uint32_t> pre_pair_to_id;
    std::unordered_map<std::string, uint32_t> utf8_cp_to_id;
    pre_pair_to_id.reserve(512);
    utf8_cp_to_id.reserve(512);

    for (const auto& item : mb_ranked) {
        if (merges_.size() >= utf8_merge_cap || id_to_bytes_.size() >= max_vocab_size) break;
        const std::string& cp_bytes = item.second;
        if (cp_bytes.size() < 2) continue;
        // Ensure intermediate merges + final merge fit in remaining cap
        if (merges_.size() + (cp_bytes.size() - 1) > utf8_merge_cap ||
            id_to_bytes_.size() + (cp_bytes.size() - 1) > max_vocab_size) {
            continue;
        }
        uint32_t cur = BYTE_OFFSET + static_cast<uint32_t>(static_cast<unsigned char>(cp_bytes[0]));
        for (size_t k = 1; k < cp_bytes.size(); ++k) {
            uint32_t rhs = BYTE_OFFSET + static_cast<uint32_t>(static_cast<unsigned char>(cp_bytes[k]));
            uint64_t key = (static_cast<uint64_t>(cur) << 32) | static_cast<uint64_t>(rhs);
            auto it = pre_pair_to_id.find(key);
            if (it != pre_pair_to_id.end()) {
                cur = it->second;
            } else {
                uint32_t nid = static_cast<uint32_t>(id_to_bytes_.size());
                id_to_bytes_.push_back(id_to_bytes_[cur] + id_to_bytes_[rhs]);
                merges_.push_back({cur, rhs, nid});
                pre_pair_to_id.emplace(key, nid);
                cur = nid;
            }
        }
        utf8_cp_to_id.emplace(cp_bytes, cur);
    }

    // Step 2: Split corpus into word-like chunks (keeping leading space with word, GPT-2/Llama BPE style)
    std::unordered_map<std::string, uint32_t> chunk_freq;
    chunk_freq.reserve(std::min<size_t>(131072, corpus.size() * 4 + 256));
    for (const auto& text : corpus) {
        size_t i = 0;
        while (i < text.size()) {
            size_t start = i;
            if (text[i] == ' ') {
                ++i;
                while (i < text.size() && text[i] != ' ' && text[i] != '\n') ++i;
            } else if (text[i] == '\n') {
                ++i;
            } else {
                while (i < text.size() && text[i] != ' ' && text[i] != '\n') ++i;
            }
            if (i - start >= 2 && i - start <= 64) {
                chunk_freq[text.substr(start, i - start)] += 1;
            }
        }
    }

    std::vector<std::pair<uint32_t, std::string>> ranked;
    ranked.reserve(chunk_freq.size());
    for (auto& kv : chunk_freq) {
        ranked.emplace_back(kv.second, kv.first);
    }
    constexpr size_t MAX_BPE_CHUNKS = 16384;
    if (ranked.size() > MAX_BPE_CHUNKS) {
        std::nth_element(
            ranked.begin(),
            ranked.begin() + static_cast<std::ptrdiff_t>(MAX_BPE_CHUNKS),
            ranked.end(),
            [](const auto& a, const auto& b) { return a.first > b.first; });
        ranked.resize(MAX_BPE_CHUNKS);
    }

    struct WordSeq {
        std::vector<uint32_t> ids;
        uint32_t freq = 1;
    };
    std::vector<WordSeq> seqs;
    seqs.reserve(ranked.size());
    for (const auto& item : ranked) {
        WordSeq ws;
        ws.freq = item.first;
        const std::string& s = item.second;
        ws.ids.reserve(s.size());
        for (size_t i = 0; i < s.size();) {
            unsigned char b0 = static_cast<unsigned char>(s[i]);
            if (b0 >= 0x80U) {
                size_t need = (b0 >= 0xC2U && b0 <= 0xDFU) ? 2 :
                              (b0 >= 0xE0U && b0 <= 0xEFU) ? 3 :
                              (b0 >= 0xF0U && b0 <= 0xF4U) ? 4 : 0;
                if (need > 0 && i + need <= s.size()) {
                    auto it = utf8_cp_to_id.find(s.substr(i, need));
                    if (it != utf8_cp_to_id.end()) {
                        ws.ids.push_back(it->second);
                        i += need;
                        continue;
                    }
                }
            }
            ws.ids.push_back(BYTE_OFFSET + static_cast<uint32_t>(b0));
            ++i;
        }
        if (ws.ids.size() >= 2) {
            seqs.push_back(std::move(ws));
        }
    }

    std::unordered_map<uint64_t, uint64_t> pair_counts;
    pair_counts.reserve(16384);
    while (id_to_bytes_.size() < max_vocab_size) {
        pair_counts.clear();
        for (const auto& ws : seqs) {
            if (ws.ids.size() < 2) continue;
            for (size_t i = 0; i + 1 < ws.ids.size(); ++i) {
                uint64_t key = (static_cast<uint64_t>(ws.ids[i]) << 32) | ws.ids[i + 1];
                pair_counts[key] += ws.freq;
            }
        }
        if (pair_counts.empty()) break;

        uint64_t best_key = 0;
        uint64_t best_cnt = 0;
        for (const auto& kv : pair_counts) {
            if (kv.second < 2 || kv.second <= best_cnt) continue;
            uint32_t l = static_cast<uint32_t>(kv.first >> 32);
            uint32_t r = static_cast<uint32_t>(kv.first & 0xFFFFFFFFU);
            if (l < id_to_bytes_.size() && r < id_to_bytes_.size() &&
                id_to_bytes_[l].size() + id_to_bytes_[r].size() <= 24) {
                // Only merge tokens that form valid UTF-8 sequences (never split multi-byte Turkish chars)
                if (!is_valid_utf8_bytes(id_to_bytes_[l] + id_to_bytes_[r])) continue;
                best_cnt = kv.second;
                best_key = kv.first;
            }
        }
        if (best_cnt < 2) break;

        uint32_t left = static_cast<uint32_t>(best_key >> 32);
        uint32_t right = static_cast<uint32_t>(best_key & 0xFFFFFFFFU);
        uint32_t new_id = static_cast<uint32_t>(id_to_bytes_.size());
        std::string merged_bytes = id_to_bytes_[left] + id_to_bytes_[right];

        id_to_bytes_.push_back(std::move(merged_bytes));
        merges_.push_back({left, right, new_id});

        for (auto& ws : seqs) {
            if (ws.ids.size() < 2) continue;
            bool has_pair = false;
            for (size_t i = 0; i + 1 < ws.ids.size(); ++i) {
                if (ws.ids[i] == left && ws.ids[i + 1] == right) {
                    has_pair = true;
                    break;
                }
            }
            if (!has_pair) continue;
            size_t w = 0;
            size_t i = 0;
            while (i < ws.ids.size()) {
                if (i + 1 < ws.ids.size() && ws.ids[i] == left && ws.ids[i + 1] == right) {
                    ws.ids[w++] = new_id;
                    i += 2;
                } else {
                    ws.ids[w++] = ws.ids[i++];
                }
            }
            ws.ids.resize(w);
        }
    }

    rebuild_merge_lookup();
}

std::vector<uint32_t> BpeTokenizer::encode(const std::string& text) const {
    return encode_cached(text, nullptr);
}

std::vector<uint32_t> BpeTokenizer::encode_cached(const std::string& text, void* chunk_cache_ptr) const {
    std::vector<uint32_t> out;
    if (text.empty()) return out;
    out.reserve(text.size() / 2 + 4);

    auto* cache = static_cast<std::unordered_map<std::string, std::vector<uint32_t>>*>(chunk_cache_ptr);
    std::vector<uint32_t> chunk;
    std::string key_buf;

    size_t pos = 0;
    while (pos < text.size()) {
        size_t start = pos;
        if (text[pos] == ' ') {
            ++pos;
            while (pos < text.size() && text[pos] != ' ' && text[pos] != '\n') ++pos;
        } else if (text[pos] == '\n') {
            ++pos;
        } else {
            while (pos < text.size() && text[pos] != ' ' && text[pos] != '\n') ++pos;
        }

        const size_t clen = pos - start;
        if (cache && clen <= 64) {
            key_buf.assign(text, start, clen);
            auto it = cache->find(key_buf);
            if (it != cache->end()) {
                out.insert(out.end(), it->second.begin(), it->second.end());
                continue;
            }
        }

        chunk.resize(clen);
        for (size_t k = 0; k < clen; ++k) {
            chunk[k] = BYTE_OFFSET + static_cast<uint32_t>(static_cast<unsigned char>(text[start + k]));
        }

        while (chunk.size() >= 2 && !merge_lookup_.empty()) {
            uint32_t best_merged = std::numeric_limits<uint32_t>::max();
            size_t best_idx = std::numeric_limits<size_t>::max();
            for (size_t i = 0; i + 1 < chunk.size(); ++i) {
                int64_t m = find_merge(chunk[i], chunk[i + 1]);
                if (m >= 0 && static_cast<uint32_t>(m) < best_merged) {
                    best_merged = static_cast<uint32_t>(m);
                    best_idx = i;
                }
            }
            if (best_idx == std::numeric_limits<size_t>::max()) break;
            chunk[best_idx] = best_merged;
            chunk.erase(chunk.begin() + static_cast<std::ptrdiff_t>(best_idx + 1));
        }

        if (cache && clen <= 64 && cache->size() < 65536) {
            cache->emplace(key_buf, chunk);
        }
        out.insert(out.end(), chunk.begin(), chunk.end());
    }
    return out;
}

std::vector<uint32_t> BpeTokenizer::encode_chat_sample(
    const std::string& prompt,
    const std::string& response,
    size_t& prompt_len_out,
    void* chunk_cache_ptr,
    const std::string& system_prompt
) const {
    auto p_toks = encode_cached(prompt, chunk_cache_ptr);
    auto r_toks = encode_cached(response, chunk_cache_ptr);
    std::vector<uint32_t> s_toks;
    if (!system_prompt.empty()) {
        s_toks = encode_cached(system_prompt, chunk_cache_ptr);
    }
    std::vector<uint32_t> seq;
    seq.reserve(p_toks.size() + r_toks.size() + s_toks.size() + 6);
    seq.push_back(TOK_BOS);
    if (!s_toks.empty()) {
        seq.push_back(TOK_SEP);
        seq.insert(seq.end(), s_toks.begin(), s_toks.end());
        seq.push_back(TOK_SEP);
    }
    seq.push_back(TOK_USER);
    seq.insert(seq.end(), p_toks.begin(), p_toks.end());
    seq.push_back(TOK_BOT);
    prompt_len_out = seq.size();
    seq.insert(seq.end(), r_toks.begin(), r_toks.end());
    seq.push_back(TOK_EOS);
    return seq;
}

std::vector<uint32_t> BpeTokenizer::encode_chat_prompt(
    const std::string& prompt,
    const std::string& system_prompt
) const {
    auto p_toks = encode(prompt);
    std::vector<uint32_t> s_toks;
    if (!system_prompt.empty()) {
        s_toks = encode(system_prompt);
    }
    std::vector<uint32_t> seq;
    seq.reserve(p_toks.size() + s_toks.size() + 5);
    seq.push_back(TOK_BOS);
    if (!s_toks.empty()) {
        seq.push_back(TOK_SEP);
        seq.insert(seq.end(), s_toks.begin(), s_toks.end());
        seq.push_back(TOK_SEP);
    }
    seq.push_back(TOK_USER);
    seq.insert(seq.end(), p_toks.begin(), p_toks.end());
    seq.push_back(TOK_BOT);
    return seq;
}

std::vector<uint32_t> BpeTokenizer::encode_conversation_prompt(
    const std::vector<ChatTurn>& history,
    uint32_t max_ctx_tokens,
    const std::string& system_prompt
) const {
    std::vector<ChatTurn> cleaned;
    cleaned.reserve(history.size() + 1);
    bool has_explicit_system = false;
    for (const auto& t : history) {
        std::string c = trim_str(t.content);
        if (!c.empty()) {
            std::string rl = to_lower_ascii(t.role);
            if (rl == "system") has_explicit_system = true;
            cleaned.push_back({std::move(rl), std::move(c)});
        }
    }
    if (cleaned.empty()) {
        return encode_chat_prompt("", system_prompt);
    }

    std::vector<uint32_t> sys_prefix;
    if (!has_explicit_system && !system_prompt.empty()) {
        auto s_toks = encode(system_prompt);
        if (!s_toks.empty()) {
            sys_prefix.reserve(s_toks.size() + 2);
            sys_prefix.push_back(TOK_SEP);
            sys_prefix.insert(sys_prefix.end(), s_toks.begin(), s_toks.end());
            sys_prefix.push_back(TOK_SEP);
        }
    }

    // Encode each turn into its token block and pack from newest backwards within budget
    std::vector<std::vector<uint32_t>> turn_blocks;
    turn_blocks.reserve(cleaned.size());
    for (size_t i = 0; i < cleaned.size(); ++i) {
        const auto& t = cleaned[i];
        auto toks = encode(t.content);
        std::vector<uint32_t> blk;
        blk.reserve(toks.size() + 3);
        if (t.role == "assistant" || t.role == "bot" || t.role == "model") {
            blk.push_back(TOK_BOT);
            blk.insert(blk.end(), toks.begin(), toks.end());
            if (i + 1 < cleaned.size()) blk.push_back(TOK_SEP);
        } else if (t.role == "system") {
            blk.push_back(TOK_SEP);
            blk.insert(blk.end(), toks.begin(), toks.end());
            blk.push_back(TOK_SEP);
        } else {
            blk.push_back(TOK_USER);
            blk.insert(blk.end(), toks.begin(), toks.end());
        }
        turn_blocks.push_back(std::move(blk));
    }

    const size_t budget = std::max<size_t>(16, max_ctx_tokens);
    std::vector<size_t> selected_rev;
    size_t used = 2 + sys_prefix.size(); // BOS + sys_prefix + trailing BOT
    for (size_t i = turn_blocks.size(); i-- > 0;) {
        size_t sz = turn_blocks[i].size();
        if (used + sz <= budget || selected_rev.empty()) {
            selected_rev.push_back(i);
            used += sz;
        } else {
            break;
        }
    }

    std::vector<uint32_t> seq;
    seq.reserve(std::min(budget + 4, used + 2));
    seq.push_back(TOK_BOS);
    if (!sys_prefix.empty() && sys_prefix.size() + 4 < budget) {
        seq.insert(seq.end(), sys_prefix.begin(), sys_prefix.end());
    }
    for (size_t ri = selected_rev.size(); ri-- > 0;) {
        const auto& blk = turn_blocks[selected_rev[ri]];
        seq.insert(seq.end(), blk.begin(), blk.end());
    }
    if (seq.back() != TOK_BOT) {
        seq.push_back(TOK_BOT);
    }
    if (seq.size() > budget) {
        // Always keep BOS + the tail of the latest user turn ending with TOK_BOT
        size_t keep = budget - 1;
        std::vector<uint32_t> trimmed;
        trimmed.reserve(budget);
        trimmed.push_back(TOK_BOS);
        trimmed.insert(trimmed.end(), seq.end() - static_cast<std::ptrdiff_t>(keep), seq.end());
        seq.swap(trimmed);
    }
    return seq;
}

std::string BpeTokenizer::decode_token(uint32_t id) const {
    if (id < NUM_SPECIAL || id >= id_to_bytes_.size()) return {};
    return id_to_bytes_[id];
}

std::string BpeTokenizer::decode(const std::vector<uint32_t>& ids) const {
    std::string out;
    for (uint32_t id : ids) {
        if (id >= NUM_SPECIAL && id < id_to_bytes_.size()) {
            out += id_to_bytes_[id];
        }
    }
    return sanitize_utf8(out);
}

void BpeTokenizer::load_raw(std::vector<std::string> id_to_bytes, std::vector<MergePair> merges) {
    id_to_bytes_ = std::move(id_to_bytes);
    merges_ = std::move(merges);
    rebuild_merge_lookup();
}

// ============================================================================
// Hardware Probing (Multi-core CPU + SIMD + Dynamic CUDA/OpenCL GPU Detection)
// ============================================================================
HardwareProfile LityxNeuralEngine::probe_hardware(const std::string& storage_probe_path) {
    HardwareProfile hp;
    unsigned tc = std::thread::hardware_concurrency();
    hp.cpu_threads = tc > 0 ? static_cast<uint32_t>(tc) : 1;
    hp.cpu_physical_cores = std::max<uint32_t>(1, hp.cpu_threads / 2);

#if defined(__x86_64__) || defined(_M_X64)
#if defined(__GNUC__) || defined(__clang__)
    hp.avx2_supported = __builtin_cpu_supports("avx2") != 0;
    hp.fma_supported = __builtin_cpu_supports("fma") != 0;
#endif
#elif defined(__aarch64__) || defined(_M_ARM64)
    hp.neon_supported = true;
#endif

    std::error_code sp_ec;
    std::filesystem::path probe_p(storage_probe_path.empty() ? "." : storage_probe_path);
    if (!std::filesystem::exists(probe_p, sp_ec) && probe_p.has_parent_path()) {
        probe_p = probe_p.parent_path();
    }
    auto sp = std::filesystem::space(probe_p, sp_ec);
    if (!sp_ec && sp.available > 0) {
        hp.storage_free_gb = static_cast<double>(sp.available) / static_cast<double>(1ULL << 30);
    }

#if defined(__linux__)
    {
        std::ifstream cpuinfo("/proc/cpuinfo");
        std::string line;
        std::set<std::pair<int, int>> phys_cores;
        int cur_phys = 0;
        int cur_core = -1;
        double sum_mhz = 0.0;
        int mhz_cnt = 0;
        while (std::getline(cpuinfo, line)) {
            auto colon = line.find(':');
            if (colon == std::string::npos) {
                if (cur_core >= 0) {
                    phys_cores.emplace(cur_phys, cur_core);
                    cur_core = -1;
                }
                continue;
            }
            std::string k = trim_str(line.substr(0, colon));
            std::string v = trim_str(line.substr(colon + 1));
            if (k == "model name" && hp.cpu_brand == "Generic CPU" && !v.empty() && v != "unknown" && v != "Unknown") {
                hp.cpu_brand = v;
            } else if (k == "vendor_id" && hp.cpu_brand == "Generic CPU" && !v.empty()) {
                hp.cpu_brand = v + " CPU";
            } else if (k == "physical id") {
                cur_phys = std::atoi(v.c_str());
            } else if (k == "core id") {
                cur_core = std::atoi(v.c_str());
            } else if (k == "cpu MHz") {
                double m = std::strtod(v.c_str(), nullptr);
                if (m > 0.0) { sum_mhz += m; ++mhz_cnt; }
            }
        }
        if (cur_core >= 0) phys_cores.emplace(cur_phys, cur_core);
        if (!phys_cores.empty()) {
            hp.cpu_physical_cores = static_cast<uint32_t>(phys_cores.size());
        }
        double max_ghz = 0.0;
        for (const char* fpath : {
                 "/sys/devices/system/cpu/cpu0/cpufreq/cpuinfo_max_freq",
                 "/sys/devices/system/cpu/cpu0/cpufreq/scaling_max_freq"}) {
            std::ifstream ff(fpath);
            uint64_t khz = 0;
            if (ff && (ff >> khz) && khz > 0) {
                max_ghz = static_cast<double>(khz) / 1e6;
                break;
            }
        }
        if (max_ghz > 0.0) {
            hp.cpu_ghz = max_ghz;
        } else if (mhz_cnt > 0) {
            hp.cpu_ghz = (sum_mhz / mhz_cnt) / 1000.0;
        }
    }

    {
        std::error_code bec;
        bool found_nvme = false, found_ssd = false;
        for (const auto& entry : std::filesystem::directory_iterator("/sys/block", bec)) {
            std::string dev = entry.path().filename().string();
            if (dev.rfind("loop", 0) == 0 || dev.rfind("ram", 0) == 0) continue;
            std::ifstream rf(entry.path().string() + "/queue/rotational");
            int rot = 1;
            if (rf && (rf >> rot) && rot == 0) {
                if (dev.rfind("nvme", 0) == 0) found_nvme = true;
                else found_ssd = true;
            }
        }
        if (found_nvme) hp.storage_type = "NVMe SSD";
        else if (found_ssd) hp.storage_type = "SSD";
    }

    struct sysinfo si {};
    if (sysinfo(&si) == 0) {
        hp.ram_total_mb = (static_cast<uint64_t>(si.totalram) * si.mem_unit) / (1024ULL * 1024ULL);
        hp.ram_free_mb = (static_cast<uint64_t>(si.freeram) * si.mem_unit) / (1024ULL * 1024ULL);
    }

    if (void* cuda = dlopen("libcuda.so.1", RTLD_LAZY)) {
        hp.cuda_lib_detected = true;
        hp.gpu_detected = true;
        dlclose(cuda);
    } else if (void* cudart = dlopen("libcudart.so", RTLD_LAZY)) {
        hp.cuda_lib_detected = true;
        hp.gpu_detected = true;
        dlclose(cudart);
    }

    if (void* ocl = dlopen("libOpenCL.so.1", RTLD_LAZY)) {
        hp.opencl_lib_detected = true;
        dlclose(ocl);
    }

    if (FILE* pipe = popen("nvidia-smi --query-gpu=name,memory.total --format=csv,noheader,nounits 2>/dev/null", "r")) {
        char buf[256] = {};
        if (std::fgets(buf, sizeof(buf), pipe)) {
            std::string line = trim_str(buf);
            if (!line.empty()) {
                auto comma = line.find(',');
                if (comma != std::string::npos) {
                    hp.gpu_name = trim_str(line.substr(0, comma));
                    hp.gpu_vram_mb = static_cast<uint64_t>(std::strtoull(line.substr(comma + 1).c_str(), nullptr, 10));
                } else {
                    hp.gpu_name = line;
                }
                hp.gpu_detected = true;
            }
        }
        pclose(pipe);
    }

    if (hp.gpu_name == "None") {
        std::error_code ec;
        for (const auto& entry : std::filesystem::directory_iterator("/sys/class/drm", ec)) {
            std::ifstream vf(entry.path().string() + "/device/vendor");
            std::ifstream df(entry.path().string() + "/device/device");
            std::string v, d;
            if (vf && df && std::getline(vf, v) && std::getline(df, d)) {
                hp.gpu_name = "PCI GPU (" + trim_str(v) + ":" + trim_str(d) + ")";
                hp.gpu_detected = true;
                break;
            }
        }
    }
#elif defined(_WIN32)
    HKEY hKey = nullptr;
    if (RegOpenKeyExA(HKEY_LOCAL_MACHINE,
                        "HARDWARE\\DESCRIPTION\\System\\CentralProcessor\\0",
                        0, KEY_READ, &hKey) == ERROR_SUCCESS) {
        char brand[256] = {};
        DWORD bsz = sizeof(brand);
        if (RegQueryValueExA(hKey, "ProcessorNameString", nullptr, nullptr,
                             reinterpret_cast<LPBYTE>(brand), &bsz) == ERROR_SUCCESS) {
            std::string b = trim_str(brand);
            if (!b.empty()) hp.cpu_brand = b;
        }
        DWORD mhz = 0;
        DWORD msz = sizeof(mhz);
        if (RegQueryValueExA(hKey, "~MHz", nullptr, nullptr,
                             reinterpret_cast<LPBYTE>(&mhz), &msz) == ERROR_SUCCESS && mhz > 0) {
            hp.cpu_ghz = static_cast<double>(mhz) / 1000.0;
        }
        RegCloseKey(hKey);
    }

    DWORD len = 0;
    GetLogicalProcessorInformationEx(RelationProcessorCore, nullptr, &len);
    if (len > 0) {
        std::vector<uint8_t> buf(len);
        if (GetLogicalProcessorInformationEx(
                RelationProcessorCore,
                reinterpret_cast<PSYSTEM_LOGICAL_PROCESSOR_INFORMATION_EX>(buf.data()),
                &len)) {
            uint32_t cores = 0;
            size_t off = 0;
            while (off < len) {
                auto* info = reinterpret_cast<PSYSTEM_LOGICAL_PROCESSOR_INFORMATION_EX>(buf.data() + off);
                if (info->Relationship == RelationProcessorCore) ++cores;
                if (info->Size == 0) break;
                off += info->Size;
            }
            if (cores > 0) hp.cpu_physical_cores = cores;
        }
    }

    // Check SSD via Storage Device Seek Penalty on current/output drive
    {
        std::error_code absec;
        auto abs_p = std::filesystem::absolute(probe_p, absec).string();
        char root_drive[8] = "\\\\.\\C:";
        if (abs_p.size() >= 2 && abs_p[1] == ':') root_drive[4] = abs_p[0];
        HANDLE hDev = CreateFileA(root_drive, 0, FILE_SHARE_READ | FILE_SHARE_WRITE,
                                  nullptr, OPEN_EXISTING, 0, nullptr);
        if (hDev != INVALID_HANDLE_VALUE) {
            STORAGE_PROPERTY_QUERY q{};
            q.PropertyId = StorageDeviceSeekPenaltyProperty;
            q.QueryType = PropertyStandardQuery;
            DEVICE_SEEK_PENALTY_DESCRIPTOR desc{};
            DWORD ret = 0;
            if (DeviceIoControl(hDev, IOCTL_STORAGE_QUERY_PROPERTY, &q, sizeof(q),
                                &desc, sizeof(desc), &ret, nullptr)) {
                hp.storage_type = desc.IncursSeekPenalty ? "HDD/Disk" : "SSD/NVMe";
            }
            CloseHandle(hDev);
        }
    }

    MEMORYSTATUSEX ms{};
    ms.dwLength = sizeof(ms);
    if (GlobalMemoryStatusEx(&ms)) {
        hp.ram_total_mb = ms.ullTotalPhys / (1024ULL * 1024ULL);
        hp.ram_free_mb = ms.ullAvailPhys / (1024ULL * 1024ULL);
    }
    if (HMODULE h = LoadLibraryA("nvcuda.dll")) {
        hp.cuda_lib_detected = true;
        hp.gpu_detected = true;
        FreeLibrary(h);
    }
    if (HMODULE h = LoadLibraryA("OpenCL.dll")) {
        hp.opencl_lib_detected = true;
        FreeLibrary(h);
    }
#elif defined(__APPLE__)
    {
        char brand[256] = {};
        size_t sz = sizeof(brand);
        if (sysctlbyname("machdep.cpu.brand_string", brand, &sz, nullptr, 0) == 0) {
            std::string b = trim_str(brand);
            if (!b.empty()) hp.cpu_brand = b;
        }
        int pcores = 0;
        size_t psz = sizeof(pcores);
        if (sysctlbyname("hw.physicalcpu", &pcores, &psz, nullptr, 0) == 0 && pcores > 0) {
            hp.cpu_physical_cores = static_cast<uint32_t>(pcores);
        }
        uint64_t freq = 0;
        size_t fsz = sizeof(freq);
        if (sysctlbyname("hw.cpufrequency_max", &freq, &fsz, nullptr, 0) == 0 && freq > 0) {
            hp.cpu_ghz = static_cast<double>(freq) / 1e9;
        }
        hp.storage_type = "SSD";
    }
#endif
    init_dynamic_cblas();
    if (g_cblas_sgemm) {
        hp.blas_backend = g_cblas_name + (hp.avx2_supported ? (hp.fma_supported ? " + AVX2+FMA" : " + AVX2") : "");
    } else if (hp.avx2_supported) {
        hp.blas_backend = hp.fma_supported ? "Lityx-GEMM 4x16 AVX2+FMA" : "Lityx-GEMM 4x16 AVX2";
    } else if (hp.neon_supported) {
        hp.blas_backend = "Lityx-GEMM NEON";
    } else {
        hp.blas_backend = "Lityx-GEMM Scalar";
    }
    return hp;
}

// ============================================================================
// High-Speed Buffered Dataset Loader (.json / .jsonl) for 100K+ Rows
// ============================================================================
std::vector<TrainingExample> LityxNeuralEngine::load_dataset(const std::string& path, std::string& err_out) {
    std::vector<TrainingExample> examples;
    std::error_code ec;
    if (!std::filesystem::exists(path, ec)) {
        err_out = "Dataset file not found: " + path;
        return examples;
    }

    std::string ext = to_lower_ascii(std::filesystem::path(path).extension().string());
    if (ext != ".json" && ext != ".jsonl") {
        err_out = "Unsupported dataset format '" + ext + "'. Only .json and .jsonl are supported.";
        return examples;
    }

    std::vector<char> io_buf(4ULL << 20);
    std::ifstream ifs(path, std::ios::binary);
    if (!ifs) {
        err_out = "Failed to open dataset file: " + path;
        return examples;
    }
    ifs.rdbuf()->pubsetbuf(io_buf.data(), static_cast<std::streamsize>(io_buf.size()));

    if (ext == ".jsonl") {
        uint64_t fsz = std::filesystem::file_size(path, ec);
        if (!ec && fsz > 0) {
            examples.reserve(std::min<size_t>(2000000, static_cast<size_t>(fsz / 96 + 16)));
        }
        std::string line;
        size_t line_no = 0;
        while (std::getline(ifs, line)) {
            ++line_no;
            size_t b = 0;
            while (b < line.size() && std::isspace(static_cast<unsigned char>(line[b]))) ++b;
            size_t e = line.size();
            while (e > b && std::isspace(static_cast<unsigned char>(line[e - 1]))) --e;
            if (b >= e) continue;
            if (b > 0 || e < line.size()) {
                line = line.substr(b, e - b);
            }
            JsonVal val;
            std::string jerr;
            JsonParser parser(line);
            if (!parser.parse(val, jerr)) {
                err_out = "JSONL parse error at line " + std::to_string(line_no) + ": " + jerr;
                examples.clear();
                return examples;
            }
            extract_examples_from_json(val, examples);
        }
    } else {
        uint64_t fsz = std::filesystem::file_size(path, ec);
        std::string content;
        if (!ec && fsz > 0) content.reserve(static_cast<size_t>(fsz));
        content.assign(std::istreambuf_iterator<char>(ifs), std::istreambuf_iterator<char>());
        JsonVal root;
        std::string jerr;
        JsonParser parser(content);
        if (!parser.parse(root, jerr)) {
            err_out = "JSON parse error in '" + path + "': " + jerr;
            return examples;
        }
        extract_examples_from_json(root, examples);
    }

    if (examples.empty()) {
        err_out = "Dataset '" + path + "' contained 0 valid conversational training samples.";
    }
    return examples;
}

// ============================================================================
// LityxNeuralEngine Construction & Architecture Management
// ============================================================================
LityxNeuralEngine::LityxNeuralEngine(std::string name, std::string preset)
    : LityxNeuralEngine(std::move(name), std::move(preset), true) {}

LityxNeuralEngine::LityxNeuralEngine(std::string name, std::string preset, bool init_pool)
    : name_(std::move(name)), preset_(to_lower_ascii(std::move(preset))) {
    if (name_.empty()) name_ = "lityx-ai";
    if (preset_.empty()) preset_ = "auto";
    if (init_pool) {
        hw_ = probe_hardware();
        pool_ = std::make_unique<ThreadPool>(hw_.cpu_threads);
    }
}

LityxNeuralEngine::~LityxNeuralEngine() = default;

uint64_t LityxNeuralEngine::compute_param_count_for(const TransformerConfig& c) {
    uint64_t emb = static_cast<uint64_t>(c.vocab_size) * c.d_model;
    uint64_t d = c.d_model;
    uint64_t f = c.d_ff;
    uint64_t per_layer = (2 * d) + (4 * d * d) + (3 * d * f);
    return emb + static_cast<uint64_t>(c.n_layers) * per_layer + d;
}

uint64_t LityxNeuralEngine::compute_param_count() const {
    return compute_param_count_for(cfg_);
}

void LityxNeuralEngine::allocate_weights() {
    tok_emb_.assign(static_cast<size_t>(cfg_.vocab_size) * cfg_.d_model, 0.0f);
    rms_final_.assign(cfg_.d_model, 1.0f);
    layers_.resize(cfg_.n_layers);
    for (auto& lw : layers_) {
        lw.rms_att.assign(cfg_.d_model, 1.0f);
        lw.wq.assign(static_cast<size_t>(cfg_.d_model) * cfg_.d_model, 0.0f);
        lw.wk.assign(static_cast<size_t>(cfg_.d_model) * cfg_.d_model, 0.0f);
        lw.wv.assign(static_cast<size_t>(cfg_.d_model) * cfg_.d_model, 0.0f);
        lw.wo.assign(static_cast<size_t>(cfg_.d_model) * cfg_.d_model, 0.0f);
        lw.rms_ffn.assign(cfg_.d_model, 1.0f);
        lw.w_gate.assign(static_cast<size_t>(cfg_.d_ff) * cfg_.d_model, 0.0f);
        lw.w_up.assign(static_cast<size_t>(cfg_.d_ff) * cfg_.d_model, 0.0f);
        lw.w_down.assign(static_cast<size_t>(cfg_.d_model) * cfg_.d_ff, 0.0f);
    }
    build_rope_tables();
}

void LityxNeuralEngine::init_weights_xavier(uint64_t seed) {
    allocate_weights();
    std::mt19937_64 rng(seed);

    auto fill_normal = [&](std::vector<float>& w, float std_dev) {
        std::normal_distribution<float> dist(0.0f, std_dev);
        for (float& x : w) x = dist(rng);
    };

    float emb_std = 0.04f;
    fill_normal(tok_emb_, emb_std);

    float attn_std = 1.0f / std::sqrt(static_cast<float>(cfg_.d_model));
    float res_std = attn_std / std::sqrt(2.0f * static_cast<float>(cfg_.n_layers));
    float ffn_in_std = 1.0f / std::sqrt(static_cast<float>(cfg_.d_model));
    float ffn_out_std = (1.0f / std::sqrt(static_cast<float>(cfg_.d_ff))) /
                        std::sqrt(2.0f * static_cast<float>(cfg_.n_layers));

    for (auto& lw : layers_) {
        std::fill(lw.rms_att.begin(), lw.rms_att.end(), 1.0f);
        std::fill(lw.rms_ffn.begin(), lw.rms_ffn.end(), 1.0f);
        fill_normal(lw.wq, attn_std);
        fill_normal(lw.wk, attn_std);
        fill_normal(lw.wv, attn_std);
        fill_normal(lw.wo, res_std);
        fill_normal(lw.w_gate, ffn_in_std);
        fill_normal(lw.w_up, ffn_in_std);
        fill_normal(lw.w_down, ffn_out_std);
    }
    std::fill(rms_final_.begin(), rms_final_.end(), 1.0f);
    weights_initialized_ = true;
}

void LityxNeuralEngine::build_rope_tables() {
    uint32_t hd = cfg_.d_model / cfg_.n_heads;
    uint32_t half = hd / 2;
    rope_cos_.resize(static_cast<size_t>(cfg_.max_seq_len) * half);
    rope_sin_.resize(static_cast<size_t>(cfg_.max_seq_len) * half);
    for (uint32_t p = 0; p < cfg_.max_seq_len; ++p) {
        for (uint32_t i = 0; i < half; ++i) {
            double freq = 1.0 / std::pow(static_cast<double>(cfg_.rope_theta),
                                         static_cast<double>(2 * i) / static_cast<double>(hd));
            double angle = static_cast<double>(p) * freq;
            rope_cos_[static_cast<size_t>(p) * half + i] = static_cast<float>(std::cos(angle));
            rope_sin_[static_cast<size_t>(p) * half + i] = static_cast<float>(std::sin(angle));
        }
    }
}

// ============================================================================
// Multi-Threaded 4x16 Register-Blocked AVX2+FMA GEMM + AVX2 exp256_ps
// ============================================================================
#if defined(__AVX2__)
static inline float hsum256_ps(__m256 v) {
    __m128 lo = _mm256_castps256_ps128(v);
    __m128 hi = _mm256_extractf128_ps(v, 1);
    lo = _mm_add_ps(lo, hi);
    __m128 shuf = _mm_movehdup_ps(lo);
    __m128 sums = _mm_add_ps(lo, shuf);
    shuf = _mm_movehl_ps(shuf, sums);
    sums = _mm_add_ss(sums, shuf);
    return _mm_cvtss_f32(sums);
}

static inline __m256 exp256_ps(__m256 x) {
    const __m256 max_x = _mm256_set1_ps(88.3762626647949f);
    const __m256 min_x = _mm256_set1_ps(-87.3365447504f);
    x = _mm256_min_ps(x, max_x);
    x = _mm256_max_ps(x, min_x);

    const __m256 log2e = _mm256_set1_ps(1.44269504088896341f);
    const __m256 ln2_hi = _mm256_set1_ps(0.693359375f);
    const __m256 ln2_lo = _mm256_set1_ps(-2.12194440e-4f);

    __m256 fx = _mm256_round_ps(_mm256_mul_ps(x, log2e), _MM_FROUND_TO_NEAREST_INT | _MM_FROUND_NO_EXC);
#if defined(__FMA__)
    x = _mm256_fnmadd_ps(fx, ln2_hi, x);
    x = _mm256_fnmadd_ps(fx, ln2_lo, x);
#else
    x = _mm256_sub_ps(x, _mm256_mul_ps(fx, ln2_hi));
    x = _mm256_sub_ps(x, _mm256_mul_ps(fx, ln2_lo));
#endif
    __m256 z = _mm256_mul_ps(x, x);
    __m256 y = _mm256_set1_ps(1.9875691500e-4f);
#if defined(__FMA__)
    y = _mm256_fmadd_ps(y, x, _mm256_set1_ps(1.3981999507e-3f));
    y = _mm256_fmadd_ps(y, x, _mm256_set1_ps(8.3334519073e-3f));
    y = _mm256_fmadd_ps(y, x, _mm256_set1_ps(4.1665795894e-2f));
    y = _mm256_fmadd_ps(y, x, _mm256_set1_ps(1.6666665459e-1f));
    y = _mm256_fmadd_ps(y, x, _mm256_set1_ps(5.0000001201e-1f));
    y = _mm256_fmadd_ps(y, z, x);
#else
    y = _mm256_add_ps(_mm256_mul_ps(y, x), _mm256_set1_ps(1.3981999507e-3f));
    y = _mm256_add_ps(_mm256_mul_ps(y, x), _mm256_set1_ps(8.3334519073e-3f));
    y = _mm256_add_ps(_mm256_mul_ps(y, x), _mm256_set1_ps(4.1665795894e-2f));
    y = _mm256_add_ps(_mm256_mul_ps(y, x), _mm256_set1_ps(1.6666665459e-1f));
    y = _mm256_add_ps(_mm256_mul_ps(y, x), _mm256_set1_ps(5.0000001201e-1f));
    y = _mm256_add_ps(_mm256_mul_ps(y, z), x);
#endif
    y = _mm256_add_ps(y, _mm256_set1_ps(1.0f));
    __m256i emm0 = _mm256_cvtps_epi32(fx);
    emm0 = _mm256_add_epi32(emm0, _mm256_set1_epi32(0x7f));
    emm0 = _mm256_slli_epi32(emm0, 23);
    return _mm256_mul_ps(y, _mm256_castsi256_ps(emm0));
}

static inline __m256 fmadd256_ps(__m256 a, __m256 b, __m256 c) {
#if defined(__FMA__)
    return _mm256_fmadd_ps(a, b, c);
#else
    return _mm256_add_ps(c, _mm256_mul_ps(a, b));
#endif
}
#endif

static inline uint64_t xorshift64(uint64_t& state) {
    state ^= state >> 12;
    state ^= state << 25;
    state ^= state >> 27;
    return state * 0x2545F4914F6CDD1DULL;
}

void SeqWorkspace::ensure(size_t T, size_t D, size_t H, size_t F, size_t V, size_t L) {
    x.resize(T * D);
    emb_drop_mask.resize(T * D);
    if (acts.size() != L) acts.resize(L);
    for (auto& ac : acts) {
        ac.x_in.resize(T * D);
        ac.x_norm1.resize(T * D);
        ac.inv_rms1.resize(T);
        ac.q.resize(T * D);
        ac.k.resize(T * D);
        ac.v.resize(T * D);
        ac.attn_probs.resize(H * T * T);
        ac.attn_ctx.resize(T * D);
        ac.x_mid.resize(T * D);
        ac.x_norm2.resize(T * D);
        ac.inv_rms2.resize(T);
        ac.gate.resize(T * F);
        ac.up.resize(T * F);
        ac.silu_gate.resize(T * F);
        ac.ffn_act.resize(T * F);
        ac.drop_att.resize(T * D);
        ac.drop_ffn.resize(T * D);
    }
    attn_proj.resize(T * D);
    ffn_out.resize(T * D);
    x_before_final.resize(T * D);
    x_final.resize(T * D);
    inv_rms_final.resize(T);
    const size_t Tm1 = T > 1 ? (T - 1) : 1;
    logits.resize(Tm1 * V);
    pos_weights.resize(Tm1);
    d_logits.resize(Tm1 * V);
    dx_final.resize(T * D);
    dx.resize(T * D);
    d_ffn_act.resize(T * F);
    d_gate.resize(T * F);
    d_up.resize(T * F);
    d_x_norm2.resize(T * D);
    d_x_mid.resize(T * D);
    d_ctx.resize(T * D);
    d_q.resize(T * D);
    d_k.resize(T * D);
    d_v.resize(T * D);
    d_x_norm1.resize(T * D);
    d_probs.resize(T);
}

void LityxNeuralEngine::matmul_nn(const float* A, const float* B, float* C,
                                  size_t M, size_t N, size_t K, bool accumulate, bool use_pool) {
    if (use_pool && g_cblas_sgemm && (M * N * K >= 262144ULL)) {
        g_cblas_sgemm(101, 111, 111,
                      static_cast<int>(M), static_cast<int>(N), static_cast<int>(K),
                      1.0f, A, static_cast<int>(K), B, static_cast<int>(N),
                      accumulate ? 1.0f : 0.0f, C, static_cast<int>(N));
        return;
    }
    if (!accumulate) {
        std::fill(C, C + M * N, 0.0f);
    }
    constexpr size_t KC = 128;
    auto worker = [&](size_t m_begin, size_t m_end) {
        for (size_t k0 = 0; k0 < K; k0 += KC) {
            const size_t kend = std::min(K, k0 + KC);
            size_t m = m_begin;
#if defined(__AVX2__)
            for (; m + 3 < m_end; m += 4) {
                const float* a0 = A + m * K;
                const float* a1 = A + (m + 1) * K;
                const float* a2 = A + (m + 2) * K;
                const float* a3 = A + (m + 3) * K;
                float* c0 = C + m * N;
                float* c1 = C + (m + 1) * N;
                float* c2 = C + (m + 2) * N;
                float* c3 = C + (m + 3) * N;

                size_t n = 0;
                for (; n + 15 < N; n += 16) {
                    __m256 r00 = _mm256_loadu_ps(c0 + n);
                    __m256 r01 = _mm256_loadu_ps(c0 + n + 8);
                    __m256 r10 = _mm256_loadu_ps(c1 + n);
                    __m256 r11 = _mm256_loadu_ps(c1 + n + 8);
                    __m256 r20 = _mm256_loadu_ps(c2 + n);
                    __m256 r21 = _mm256_loadu_ps(c2 + n + 8);
                    __m256 r30 = _mm256_loadu_ps(c3 + n);
                    __m256 r31 = _mm256_loadu_ps(c3 + n + 8);
                    for (size_t k = k0; k < kend; ++k) {
                        const float* br = B + k * N + n;
                        __m256 vb0 = _mm256_loadu_ps(br);
                        __m256 vb1 = _mm256_loadu_ps(br + 8);
                        __m256 va0 = _mm256_set1_ps(a0[k]);
                        __m256 va1 = _mm256_set1_ps(a1[k]);
                        __m256 va2 = _mm256_set1_ps(a2[k]);
                        __m256 va3 = _mm256_set1_ps(a3[k]);
                        r00 = fmadd256_ps(va0, vb0, r00); r01 = fmadd256_ps(va0, vb1, r01);
                        r10 = fmadd256_ps(va1, vb0, r10); r11 = fmadd256_ps(va1, vb1, r11);
                        r20 = fmadd256_ps(va2, vb0, r20); r21 = fmadd256_ps(va2, vb1, r21);
                        r30 = fmadd256_ps(va3, vb0, r30); r31 = fmadd256_ps(va3, vb1, r31);
                    }
                    _mm256_storeu_ps(c0 + n, r00); _mm256_storeu_ps(c0 + n + 8, r01);
                    _mm256_storeu_ps(c1 + n, r10); _mm256_storeu_ps(c1 + n + 8, r11);
                    _mm256_storeu_ps(c2 + n, r20); _mm256_storeu_ps(c2 + n + 8, r21);
                    _mm256_storeu_ps(c3 + n, r30); _mm256_storeu_ps(c3 + n + 8, r31);
                }
                for (; n + 7 < N; n += 8) {
                    __m256 r0 = _mm256_loadu_ps(c0 + n);
                    __m256 r1 = _mm256_loadu_ps(c1 + n);
                    __m256 r2 = _mm256_loadu_ps(c2 + n);
                    __m256 r3 = _mm256_loadu_ps(c3 + n);
                    for (size_t k = k0; k < kend; ++k) {
                        __m256 vb = _mm256_loadu_ps(B + k * N + n);
                        r0 = fmadd256_ps(_mm256_set1_ps(a0[k]), vb, r0);
                        r1 = fmadd256_ps(_mm256_set1_ps(a1[k]), vb, r1);
                        r2 = fmadd256_ps(_mm256_set1_ps(a2[k]), vb, r2);
                        r3 = fmadd256_ps(_mm256_set1_ps(a3[k]), vb, r3);
                    }
                    _mm256_storeu_ps(c0 + n, r0);
                    _mm256_storeu_ps(c1 + n, r1);
                    _mm256_storeu_ps(c2 + n, r2);
                    _mm256_storeu_ps(c3 + n, r3);
                }
                for (; n < N; ++n) {
                    float s0 = c0[n], s1 = c1[n], s2 = c2[n], s3 = c3[n];
                    for (size_t k = k0; k < kend; ++k) {
                        float bn = B[k * N + n];
                        s0 += a0[k] * bn; s1 += a1[k] * bn; s2 += a2[k] * bn; s3 += a3[k] * bn;
                    }
                    c0[n] = s0; c1[n] = s1; c2[n] = s2; c3[n] = s3;
                }
            }
#endif
            for (; m < m_end; ++m) {
                const float* a_row = A + m * K;
                float* c_row = C + m * N;
                size_t n = 0;
#if defined(__AVX2__)
                for (; n + 15 < N; n += 16) {
                    __m256 r0 = _mm256_loadu_ps(c_row + n);
                    __m256 r1 = _mm256_loadu_ps(c_row + n + 8);
                    for (size_t k = k0; k < kend; ++k) {
                        __m256 va = _mm256_set1_ps(a_row[k]);
                        const float* br = B + k * N + n;
                        r0 = fmadd256_ps(va, _mm256_loadu_ps(br), r0);
                        r1 = fmadd256_ps(va, _mm256_loadu_ps(br + 8), r1);
                    }
                    _mm256_storeu_ps(c_row + n, r0);
                    _mm256_storeu_ps(c_row + n + 8, r1);
                }
                for (; n + 7 < N; n += 8) {
                    __m256 r0 = _mm256_loadu_ps(c_row + n);
                    for (size_t k = k0; k < kend; ++k) {
                        r0 = fmadd256_ps(_mm256_set1_ps(a_row[k]), _mm256_loadu_ps(B + k * N + n), r0);
                    }
                    _mm256_storeu_ps(c_row + n, r0);
                }
#endif
                for (; n < N; ++n) {
                    float acc = c_row[n];
                    for (size_t k = k0; k < kend; ++k) {
                        acc += a_row[k] * B[k * N + n];
                    }
                    c_row[n] = acc;
                }
            }
        }
    };
    if (use_pool && pool_ && M * N * K >= 131072 && M >= 2) {
        pool_->parallel_for(M, worker);
    } else {
        worker(0, M);
    }
}

void LityxNeuralEngine::matmul_nt(const float* A, const float* B, float* C,
                                  size_t M, size_t N, size_t K, bool accumulate, bool use_pool) {
    if (use_pool && g_cblas_sgemm && (M * N * K >= 262144ULL)) {
        g_cblas_sgemm(101, 111, 112,
                      static_cast<int>(M), static_cast<int>(N), static_cast<int>(K),
                      1.0f, A, static_cast<int>(K), B, static_cast<int>(K),
                      accumulate ? 1.0f : 0.0f, C, static_cast<int>(N));
        return;
    }
    auto worker = [&](size_t m_begin, size_t m_end) {
        size_t m = m_begin;
#if defined(__AVX2__)
        // 2x4 register-blocked AVX2+FMA microkernel halves L2/L3 bandwidth on large B matrices
        for (; m + 1 < m_end; m += 2) {
            const float* a0 = A + m * K;
            const float* a1 = A + (m + 1) * K;
            float* c0 = C + m * N;
            float* c1 = C + (m + 1) * N;
            size_t n = 0;
            for (; n + 3 < N; n += 4) {
                const float* b0 = B + n * K;
                const float* b1 = B + (n + 1) * K;
                const float* b2 = B + (n + 2) * K;
                const float* b3 = B + (n + 3) * K;
                __m256 v00 = _mm256_setzero_ps(), v01 = _mm256_setzero_ps(),
                       v02 = _mm256_setzero_ps(), v03 = _mm256_setzero_ps();
                __m256 v10 = _mm256_setzero_ps(), v11 = _mm256_setzero_ps(),
                       v12 = _mm256_setzero_ps(), v13 = _mm256_setzero_ps();
                size_t k = 0;
                for (; k + 7 < K; k += 8) {
                    __m256 va0 = _mm256_loadu_ps(a0 + k);
                    __m256 va1 = _mm256_loadu_ps(a1 + k);
                    __m256 vb0 = _mm256_loadu_ps(b0 + k);
                    v00 = fmadd256_ps(va0, vb0, v00); v10 = fmadd256_ps(va1, vb0, v10);
                    __m256 vb1 = _mm256_loadu_ps(b1 + k);
                    v01 = fmadd256_ps(va0, vb1, v01); v11 = fmadd256_ps(va1, vb1, v11);
                    __m256 vb2 = _mm256_loadu_ps(b2 + k);
                    v02 = fmadd256_ps(va0, vb2, v02); v12 = fmadd256_ps(va1, vb2, v12);
                    __m256 vb3 = _mm256_loadu_ps(b3 + k);
                    v03 = fmadd256_ps(va0, vb3, v03); v13 = fmadd256_ps(va1, vb3, v13);
                }
                float s00 = (accumulate ? c0[n] : 0.0f) + hsum256_ps(v00);
                float s01 = (accumulate ? c0[n + 1] : 0.0f) + hsum256_ps(v01);
                float s02 = (accumulate ? c0[n + 2] : 0.0f) + hsum256_ps(v02);
                float s03 = (accumulate ? c0[n + 3] : 0.0f) + hsum256_ps(v03);
                float s10 = (accumulate ? c1[n] : 0.0f) + hsum256_ps(v10);
                float s11 = (accumulate ? c1[n + 1] : 0.0f) + hsum256_ps(v11);
                float s12 = (accumulate ? c1[n + 2] : 0.0f) + hsum256_ps(v12);
                float s13 = (accumulate ? c1[n + 3] : 0.0f) + hsum256_ps(v13);
                for (; k < K; ++k) {
                    const float ak0 = a0[k], ak1 = a1[k];
                    const float bk0 = b0[k], bk1 = b1[k], bk2 = b2[k], bk3 = b3[k];
                    s00 += ak0 * bk0; s01 += ak0 * bk1; s02 += ak0 * bk2; s03 += ak0 * bk3;
                    s10 += ak1 * bk0; s11 += ak1 * bk1; s12 += ak1 * bk2; s13 += ak1 * bk3;
                }
                c0[n] = s00; c0[n + 1] = s01; c0[n + 2] = s02; c0[n + 3] = s03;
                c1[n] = s10; c1[n + 1] = s11; c1[n + 2] = s12; c1[n + 3] = s13;
            }
            for (; n < N; ++n) {
                const float* b_row = B + n * K;
                __m256 v0 = _mm256_setzero_ps(), v1 = _mm256_setzero_ps();
                size_t k = 0;
                for (; k + 7 < K; k += 8) {
                    __m256 vb = _mm256_loadu_ps(b_row + k);
                    v0 = fmadd256_ps(_mm256_loadu_ps(a0 + k), vb, v0);
                    v1 = fmadd256_ps(_mm256_loadu_ps(a1 + k), vb, v1);
                }
                float s0 = (accumulate ? c0[n] : 0.0f) + hsum256_ps(v0);
                float s1 = (accumulate ? c1[n] : 0.0f) + hsum256_ps(v1);
                for (; k < K; ++k) { s0 += a0[k] * b_row[k]; s1 += a1[k] * b_row[k]; }
                c0[n] = s0; c1[n] = s1;
            }
        }
#endif
        for (; m < m_end; ++m) {
            const float* a_row = A + m * K;
            float* c_row = C + m * N;
            size_t n = 0;
            for (; n + 3 < N; n += 4) {
                const float* b0 = B + n * K;
                const float* b1 = B + (n + 1) * K;
                const float* b2 = B + (n + 2) * K;
                const float* b3 = B + (n + 3) * K;
                float s0 = accumulate ? c_row[n] : 0.0f;
                float s1 = accumulate ? c_row[n + 1] : 0.0f;
                float s2 = accumulate ? c_row[n + 2] : 0.0f;
                float s3 = accumulate ? c_row[n + 3] : 0.0f;
                size_t k = 0;
#if defined(__AVX2__)
                __m256 v0 = _mm256_setzero_ps();
                __m256 v1 = _mm256_setzero_ps();
                __m256 v2 = _mm256_setzero_ps();
                __m256 v3 = _mm256_setzero_ps();
                for (; k + 7 < K; k += 8) {
                    __m256 va = _mm256_loadu_ps(a_row + k);
                    v0 = fmadd256_ps(va, _mm256_loadu_ps(b0 + k), v0);
                    v1 = fmadd256_ps(va, _mm256_loadu_ps(b1 + k), v1);
                    v2 = fmadd256_ps(va, _mm256_loadu_ps(b2 + k), v2);
                    v3 = fmadd256_ps(va, _mm256_loadu_ps(b3 + k), v3);
                }
                s0 += hsum256_ps(v0); s1 += hsum256_ps(v1);
                s2 += hsum256_ps(v2); s3 += hsum256_ps(v3);
#endif
                for (; k < K; ++k) {
                    const float ak = a_row[k];
                    s0 += ak * b0[k]; s1 += ak * b1[k]; s2 += ak * b2[k]; s3 += ak * b3[k];
                }
                c_row[n] = s0; c_row[n + 1] = s1; c_row[n + 2] = s2; c_row[n + 3] = s3;
            }
            for (; n < N; ++n) {
                const float* b_row = B + n * K;
                float acc = accumulate ? c_row[n] : 0.0f;
                size_t k = 0;
#if defined(__AVX2__)
                __m256 vacc = _mm256_setzero_ps();
                for (; k + 7 < K; k += 8) {
                    vacc = fmadd256_ps(_mm256_loadu_ps(a_row + k), _mm256_loadu_ps(b_row + k), vacc);
                }
                acc += hsum256_ps(vacc);
#endif
                for (; k < K; ++k) acc += a_row[k] * b_row[k];
                c_row[n] = acc;
            }
        }
    };
    if (use_pool && pool_ && M * N * K >= 131072 && M >= 2) {
        pool_->parallel_for(M, worker);
    } else {
        worker(0, M);
    }
}

void LityxNeuralEngine::matmul_tn(const float* A, const float* B, float* C,
                                  size_t M, size_t N, size_t K, bool accumulate, bool use_pool) {
    if (use_pool && g_cblas_sgemm && (M * N * K >= 262144ULL)) {
        g_cblas_sgemm(101, 112, 111,
                      static_cast<int>(M), static_cast<int>(N), static_cast<int>(K),
                      1.0f, A, static_cast<int>(M), B, static_cast<int>(N),
                      accumulate ? 1.0f : 0.0f, C, static_cast<int>(N));
        return;
    }
    if (!accumulate) {
        std::fill(C, C + M * N, 0.0f);
    }
    constexpr size_t KC = 128;
    auto worker = [&](size_t m_begin, size_t m_end) {
        for (size_t k0 = 0; k0 < K; k0 += KC) {
            const size_t kend = std::min(K, k0 + KC);
            size_t m = m_begin;
#if defined(__AVX2__)
            for (; m + 3 < m_end; m += 4) {
                float* c0 = C + m * N;
                float* c1 = C + (m + 1) * N;
                float* c2 = C + (m + 2) * N;
                float* c3 = C + (m + 3) * N;
                size_t n = 0;
                for (; n + 15 < N; n += 16) {
                    __m256 r00 = _mm256_loadu_ps(c0 + n), r01 = _mm256_loadu_ps(c0 + n + 8);
                    __m256 r10 = _mm256_loadu_ps(c1 + n), r11 = _mm256_loadu_ps(c1 + n + 8);
                    __m256 r20 = _mm256_loadu_ps(c2 + n), r21 = _mm256_loadu_ps(c2 + n + 8);
                    __m256 r30 = _mm256_loadu_ps(c3 + n), r31 = _mm256_loadu_ps(c3 + n + 8);
                    for (size_t k = k0; k < kend; ++k) {
                        const float* ar = A + k * M + m;
                        const float* br = B + k * N + n;
                        __m256 vb0 = _mm256_loadu_ps(br);
                        __m256 vb1 = _mm256_loadu_ps(br + 8);
                        __m256 va0 = _mm256_set1_ps(ar[0]);
                        __m256 va1 = _mm256_set1_ps(ar[1]);
                        __m256 va2 = _mm256_set1_ps(ar[2]);
                        __m256 va3 = _mm256_set1_ps(ar[3]);
                        r00 = fmadd256_ps(va0, vb0, r00); r01 = fmadd256_ps(va0, vb1, r01);
                        r10 = fmadd256_ps(va1, vb0, r10); r11 = fmadd256_ps(va1, vb1, r11);
                        r20 = fmadd256_ps(va2, vb0, r20); r21 = fmadd256_ps(va2, vb1, r21);
                        r30 = fmadd256_ps(va3, vb0, r30); r31 = fmadd256_ps(va3, vb1, r31);
                    }
                    _mm256_storeu_ps(c0 + n, r00); _mm256_storeu_ps(c0 + n + 8, r01);
                    _mm256_storeu_ps(c1 + n, r10); _mm256_storeu_ps(c1 + n + 8, r11);
                    _mm256_storeu_ps(c2 + n, r20); _mm256_storeu_ps(c2 + n + 8, r21);
                    _mm256_storeu_ps(c3 + n, r30); _mm256_storeu_ps(c3 + n + 8, r31);
                }
                for (; n + 7 < N; n += 8) {
                    __m256 r0 = _mm256_loadu_ps(c0 + n);
                    __m256 r1 = _mm256_loadu_ps(c1 + n);
                    __m256 r2 = _mm256_loadu_ps(c2 + n);
                    __m256 r3 = _mm256_loadu_ps(c3 + n);
                    for (size_t k = k0; k < kend; ++k) {
                        const float* ar = A + k * M + m;
                        __m256 vb = _mm256_loadu_ps(B + k * N + n);
                        r0 = fmadd256_ps(_mm256_set1_ps(ar[0]), vb, r0);
                        r1 = fmadd256_ps(_mm256_set1_ps(ar[1]), vb, r1);
                        r2 = fmadd256_ps(_mm256_set1_ps(ar[2]), vb, r2);
                        r3 = fmadd256_ps(_mm256_set1_ps(ar[3]), vb, r3);
                    }
                    _mm256_storeu_ps(c0 + n, r0);
                    _mm256_storeu_ps(c1 + n, r1);
                    _mm256_storeu_ps(c2 + n, r2);
                    _mm256_storeu_ps(c3 + n, r3);
                }
                for (; n < N; ++n) {
                    float s0 = c0[n], s1 = c1[n], s2 = c2[n], s3 = c3[n];
                    for (size_t k = k0; k < kend; ++k) {
                        const float* ar = A + k * M + m;
                        float bn = B[k * N + n];
                        s0 += ar[0] * bn; s1 += ar[1] * bn; s2 += ar[2] * bn; s3 += ar[3] * bn;
                    }
                    c0[n] = s0; c1[n] = s1; c2[n] = s2; c3[n] = s3;
                }
            }
#endif
            for (; m < m_end; ++m) {
                float* c_row = C + m * N;
                size_t n = 0;
#if defined(__AVX2__)
                for (; n + 15 < N; n += 16) {
                    __m256 r0 = _mm256_loadu_ps(c_row + n);
                    __m256 r1 = _mm256_loadu_ps(c_row + n + 8);
                    for (size_t k = k0; k < kend; ++k) {
                        __m256 va = _mm256_set1_ps(A[k * M + m]);
                        const float* br = B + k * N + n;
                        r0 = fmadd256_ps(va, _mm256_loadu_ps(br), r0);
                        r1 = fmadd256_ps(va, _mm256_loadu_ps(br + 8), r1);
                    }
                    _mm256_storeu_ps(c_row + n, r0);
                    _mm256_storeu_ps(c_row + n + 8, r1);
                }
                for (; n + 7 < N; n += 8) {
                    __m256 r0 = _mm256_loadu_ps(c_row + n);
                    for (size_t k = k0; k < kend; ++k) {
                        r0 = fmadd256_ps(_mm256_set1_ps(A[k * M + m]), _mm256_loadu_ps(B + k * N + n), r0);
                    }
                    _mm256_storeu_ps(c_row + n, r0);
                }
#endif
                for (; n < N; ++n) {
                    float acc = c_row[n];
                    for (size_t k = k0; k < kend; ++k) {
                        acc += A[k * M + m] * B[k * N + n];
                    }
                    c_row[n] = acc;
                }
            }
        }
    };
    if (use_pool && pool_ && M * N * K >= 131072 && M >= 2) {
        pool_->parallel_for(M, worker);
    } else {
        worker(0, M);
    }
}

// ============================================================================
// Exact Analytical Forward + Backward Pass (AVX2+FMA Vectorized & Zero-Alloc)
// ============================================================================
static inline void rmsnorm_fwd_row(const float* xr, const float* w, float* nr, size_t D, float eps, float& inv_out) {
    float sq = 0.0f;
    size_t d = 0;
#if defined(__AVX2__)
    __m256 vsq = _mm256_setzero_ps();
    for (; d + 7 < D; d += 8) {
        __m256 vx = _mm256_loadu_ps(xr + d);
        vsq = fmadd256_ps(vx, vx, vsq);
    }
    sq = hsum256_ps(vsq);
#endif
    for (; d < D; ++d) sq += xr[d] * xr[d];
    float inv = 1.0f / std::sqrt(sq / static_cast<float>(D) + eps);
    inv_out = inv;
    d = 0;
#if defined(__AVX2__)
    __m256 vinv = _mm256_set1_ps(inv);
    for (; d + 7 < D; d += 8) {
        _mm256_storeu_ps(nr + d, _mm256_mul_ps(_mm256_mul_ps(_mm256_loadu_ps(xr + d), vinv), _mm256_loadu_ps(w + d)));
    }
#endif
    for (; d < D; ++d) nr[d] = xr[d] * inv * w[d];
}

static inline void rmsnorm_bwd_row(const float* xr, const float* dy, const float* w,
                                   float* dw, float* dxr, size_t D, float inv, bool accum_dx) {
    float dot = 0.0f;
    size_t d = 0;
#if defined(__AVX2__)
    __m256 vinv = _mm256_set1_ps(inv);
    __m256 vdot = _mm256_setzero_ps();
    for (; d + 7 < D; d += 8) {
        __m256 vx = _mm256_loadu_ps(xr + d);
        __m256 vdy = _mm256_loadu_ps(dy + d);
        __m256 vw = _mm256_loadu_ps(w + d);
        __m256 vdw = _mm256_loadu_ps(dw + d);
        vdw = fmadd256_ps(_mm256_mul_ps(vdy, vx), vinv, vdw);
        _mm256_storeu_ps(dw + d, vdw);
        vdot = fmadd256_ps(_mm256_mul_ps(vdy, vw), vx, vdot);
    }
    dot = hsum256_ps(vdot);
#endif
    for (; d < D; ++d) {
        dw[d] += dy[d] * xr[d] * inv;
        dot += (dy[d] * w[d]) * xr[d];
    }
    float coeff = dot * inv * inv / static_cast<float>(D);
    d = 0;
#if defined(__AVX2__)
    __m256 vcoeff = _mm256_set1_ps(coeff);
    if (accum_dx) {
        for (; d + 7 < D; d += 8) {
            __m256 vdx = _mm256_loadu_ps(dxr + d);
            __m256 term = _mm256_sub_ps(_mm256_mul_ps(_mm256_loadu_ps(dy + d), _mm256_loadu_ps(w + d)),
                                       _mm256_mul_ps(_mm256_loadu_ps(xr + d), vcoeff));
            _mm256_storeu_ps(dxr + d, fmadd256_ps(vinv, term, vdx));
        }
    } else {
        for (; d + 7 < D; d += 8) {
            __m256 term = _mm256_sub_ps(_mm256_mul_ps(_mm256_loadu_ps(dy + d), _mm256_loadu_ps(w + d)),
                                       _mm256_mul_ps(_mm256_loadu_ps(xr + d), vcoeff));
            _mm256_storeu_ps(dxr + d, _mm256_mul_ps(vinv, term));
        }
    }
#endif
    if (accum_dx) {
        for (; d < D; ++d) dxr[d] += inv * (dy[d] * w[d] - xr[d] * coeff);
    } else {
        for (; d < D; ++d) dxr[d] = inv * (dy[d] * w[d] - xr[d] * coeff);
    }
}

static inline float vec_dot_ps(const float* a, const float* b, size_t len) {
    float dot = 0.0f;
    size_t d = 0;
#if defined(__AVX2__)
    __m256 v = _mm256_setzero_ps();
    for (; d + 7 < len; d += 8) {
        v = fmadd256_ps(_mm256_loadu_ps(a + d), _mm256_loadu_ps(b + d), v);
    }
    dot = hsum256_ps(v);
#endif
    for (; d < len; ++d) dot += a[d] * b[d];
    return dot;
}

static inline void vec_fmadd_scalar_ps(float* dst, const float* src, float alpha, size_t len) {
    size_t d = 0;
#if defined(__AVX2__)
    __m256 va = _mm256_set1_ps(alpha);
    for (; d + 7 < len; d += 8) {
        _mm256_storeu_ps(dst + d, fmadd256_ps(va, _mm256_loadu_ps(src + d), _mm256_loadu_ps(dst + d)));
    }
#endif
    for (; d < len; ++d) dst[d] += alpha * src[d];
}

double LityxNeuralEngine::forward_backward_seq(
    const std::vector<uint32_t>& tokens,
    size_t prompt_len,
    SeqWorkspace& ws,
    std::vector<float>& d_tok_emb,
    std::vector<LayerGrads>& d_layers,
    std::vector<float>& d_rms_final,
    float label_smoothing,
    float dropout_rate,
    uint64_t drop_seed,
    bool use_pool
) {
    const size_t T = std::min<size_t>(tokens.size(), cfg_.max_seq_len);
    if (T < 2) return 0.0;
    const size_t D = cfg_.d_model;
    const size_t H = cfg_.n_heads;
    const size_t HD = D / H;
    const size_t HALF = HD / 2;
    const size_t F = cfg_.d_ff;
    const size_t V = cfg_.vocab_size;
    const size_t L = cfg_.n_layers;
    const float attn_scale = 1.0f / std::sqrt(static_cast<float>(HD));

    ws.ensure(T, D, H, F, V, L);
    const bool use_drop = (dropout_rate > 0.001f);
    const float keep_p = 1.0f - std::min(0.45f, dropout_rate);
    const float inv_keep = 1.0f / keep_p;
    const uint64_t drop_thresh = static_cast<uint64_t>(keep_p * static_cast<double>(0xFFFFFFFFU));
    uint64_t rng_st = drop_seed ^ 0x9E3779B97F4A7C15ULL;

    // 1. Embedding lookup + optional inverted dropout
    for (size_t t = 0; t < T; ++t) {
        uint32_t tid = tokens[t] < V ? tokens[t] : 0;
        const float* src = tok_emb_.data() + static_cast<size_t>(tid) * D;
        float* dst = ws.x.data() + t * D;
        if (use_drop) {
            float* dm = ws.emb_drop_mask.data() + t * D;
            for (size_t d = 0; d < D; ++d) {
                float m = ((xorshift64(rng_st) & 0xFFFFFFFFU) < drop_thresh) ? inv_keep : 0.0f;
                dm[d] = m;
                dst[d] = src[d] * m;
            }
        } else {
            std::memcpy(dst, src, D * sizeof(float));
        }
    }

    // 2. Transformer layers forward
    for (size_t l = 0; l < L; ++l) {
        const auto& lw = layers_[l];
        auto& ac = ws.acts[l];
        std::memcpy(ac.x_in.data(), ws.x.data(), T * D * sizeof(float));

        for (size_t t = 0; t < T; ++t) {
            rmsnorm_fwd_row(ac.x_in.data() + t * D, lw.rms_att.data(),
                            ac.x_norm1.data() + t * D, D, cfg_.norm_eps, ac.inv_rms1[t]);
        }

        matmul_nt(ac.x_norm1.data(), lw.wq.data(), ac.q.data(), T, D, D, false, use_pool);
        matmul_nt(ac.x_norm1.data(), lw.wk.data(), ac.k.data(), T, D, D, false, use_pool);
        matmul_nt(ac.x_norm1.data(), lw.wv.data(), ac.v.data(), T, D, D, false, use_pool);

        // RoPE on Q & K
        for (size_t t = 0; t < T; ++t) {
            const float* cs = rope_cos_.data() + t * HALF;
            const float* sn = rope_sin_.data() + t * HALF;
            for (size_t h = 0; h < H; ++h) {
                float* qh = ac.q.data() + t * D + h * HD;
                float* kh = ac.k.data() + t * D + h * HD;
                for (size_t i = 0; i < HALF; ++i) {
                    float c = cs[i], s = sn[i];
                    float q0 = qh[2 * i], q1 = qh[2 * i + 1];
                    qh[2 * i] = q0 * c - q1 * s;
                    qh[2 * i + 1] = q0 * s + q1 * c;
                    float k0 = kh[2 * i], k1 = kh[2 * i + 1];
                    kh[2 * i] = k0 * c - k1 * s;
                    kh[2 * i + 1] = k0 * s + k1 * c;
                }
            }
        }

        // Vectorized Causal Multi-Head Self-Attention
        std::memset(ac.attn_ctx.data(), 0, T * D * sizeof(float));
        for (size_t h = 0; h < H; ++h) {
            float* probs_h = ac.attn_probs.data() + h * T * T;
            for (size_t t = 0; t < T; ++t) {
                const float* qh = ac.q.data() + t * D + h * HD;
                float* pr = probs_h + t * T;
                float max_s = -1e30f;
                for (size_t s = 0; s <= t; ++s) {
                    float sc = vec_dot_ps(qh, ac.k.data() + s * D + h * HD, HD) * attn_scale;
                    pr[s] = sc;
                    if (sc > max_s) max_s = sc;
                }
                float sum_e = 0.0f;
                size_t s = 0;
#if defined(__AVX2__)
                __m256 vmax = _mm256_set1_ps(max_s);
                __m256 vsum = _mm256_setzero_ps();
                for (; s + 7 <= t; s += 8) {
                    __m256 ve = exp256_ps(_mm256_sub_ps(_mm256_loadu_ps(pr + s), vmax));
                    _mm256_storeu_ps(pr + s, ve);
                    vsum = _mm256_add_ps(vsum, ve);
                }
                sum_e = hsum256_ps(vsum);
#endif
                for (; s <= t; ++s) {
                    float e = std::exp(pr[s] - max_s);
                    pr[s] = e;
                    sum_e += e;
                }
                float inv_sum = 1.0f / (sum_e + 1e-12f);
                float* out_h = ac.attn_ctx.data() + t * D + h * HD;
                for (size_t sp = 0; sp <= t; ++sp) {
                    float p = pr[sp] * inv_sum;
                    pr[sp] = p;
                    vec_fmadd_scalar_ps(out_h, ac.v.data() + sp * D + h * HD, p, HD);
                }
            }
        }

        // Output projection + Residual Dropout
        matmul_nt(ac.attn_ctx.data(), lw.wo.data(), ws.attn_proj.data(), T, D, D, false, use_pool);
        if (use_drop) {
            for (size_t i = 0; i < T * D; ++i) {
                float m = ((xorshift64(rng_st) & 0xFFFFFFFFU) < drop_thresh) ? inv_keep : 0.0f;
                ac.drop_att[i] = m;
                ac.x_mid[i] = ac.x_in[i] + ws.attn_proj[i] * m;
            }
        } else {
            size_t i = 0;
#if defined(__AVX2__)
            for (; i + 7 < T * D; i += 8) {
                _mm256_storeu_ps(ac.x_mid.data() + i,
                                 _mm256_add_ps(_mm256_loadu_ps(ac.x_in.data() + i), _mm256_loadu_ps(ws.attn_proj.data() + i)));
            }
#endif
            for (; i < T * D; ++i) ac.x_mid[i] = ac.x_in[i] + ws.attn_proj[i];
        }

        // Pre-FFN RMSNorm
        for (size_t t = 0; t < T; ++t) {
            rmsnorm_fwd_row(ac.x_mid.data() + t * D, lw.rms_ffn.data(),
                            ac.x_norm2.data() + t * D, D, cfg_.norm_eps, ac.inv_rms2[t]);
        }

        // Vectorized SwiGLU FFN
        matmul_nt(ac.x_norm2.data(), lw.w_gate.data(), ac.gate.data(), T, F, D, false, use_pool);
        matmul_nt(ac.x_norm2.data(), lw.w_up.data(), ac.up.data(), T, F, D, false, use_pool);
        {
            const size_t n_ff = T * F;
            size_t i = 0;
#if defined(__AVX2__)
            const __m256 vone = _mm256_set1_ps(1.0f);
            const __m256 vneg = _mm256_set1_ps(-30.0f);
            const __m256 vpos = _mm256_set1_ps(30.0f);
            const __m256 vzero = _mm256_setzero_ps();
            for (; i + 7 < n_ff; i += 8) {
                __m256 vg = _mm256_loadu_ps(ac.gate.data() + i);
                __m256 vc = _mm256_max_ps(vneg, _mm256_min_ps(vpos, vg));
                __m256 vneg_c = _mm256_sub_ps(vzero, vc);
                __m256 vsig = _mm256_div_ps(vone, _mm256_add_ps(vone, exp256_ps(vneg_c)));
                __m256 vsg = _mm256_mul_ps(vg, vsig);
                _mm256_storeu_ps(ac.silu_gate.data() + i, vsg);
                _mm256_storeu_ps(ac.ffn_act.data() + i, _mm256_mul_ps(vsg, _mm256_loadu_ps(ac.up.data() + i)));
            }
#endif
            for (; i < n_ff; ++i) {
                float g = ac.gate[i];
                float sig = 1.0f / (1.0f + std::exp(-std::max(-30.0f, std::min(30.0f, g))));
                float sg = g * sig;
                ac.silu_gate[i] = sg;
                ac.ffn_act[i] = sg * ac.up[i];
            }
        }
        matmul_nt(ac.ffn_act.data(), lw.w_down.data(), ws.ffn_out.data(), T, D, F, false, use_pool);

        if (use_drop) {
            for (size_t i = 0; i < T * D; ++i) {
                float m = ((xorshift64(rng_st) & 0xFFFFFFFFU) < drop_thresh) ? inv_keep : 0.0f;
                ac.drop_ffn[i] = m;
                ws.x[i] = ac.x_mid[i] + ws.ffn_out[i] * m;
            }
        } else {
            size_t i = 0;
#if defined(__AVX2__)
            for (; i + 7 < T * D; i += 8) {
                _mm256_storeu_ps(ws.x.data() + i,
                                 _mm256_add_ps(_mm256_loadu_ps(ac.x_mid.data() + i), _mm256_loadu_ps(ws.ffn_out.data() + i)));
            }
#endif
            for (; i < T * D; ++i) ws.x[i] = ac.x_mid[i] + ws.ffn_out[i];
        }
    }

    // 3. Final RMSNorm
    std::memcpy(ws.x_before_final.data(), ws.x.data(), T * D * sizeof(float));
    for (size_t t = 0; t < T; ++t) {
        rmsnorm_fwd_row(ws.x_before_final.data() + t * D, rms_final_.data(),
                        ws.x_final.data() + t * D, D, cfg_.norm_eps, ws.inv_rms_final[t]);
    }

    // 4. Tied LM Head Logits & Exact Vectorized 1-log Weighted Cross-Entropy Loss
    const size_t Tm1 = T - 1;
    matmul_nt(ws.x_final.data(), tok_emb_.data(), ws.logits.data(), Tm1, V, D, false, use_pool);

    float total_w = 0.0f;
    for (size_t t = 0; t < Tm1; ++t) {
        uint32_t target = tokens[t + 1];
        if (target == BpeTokenizer::TOK_PAD) ws.pos_weights[t] = 0.0f;
        else if (t + 1 < prompt_len) ws.pos_weights[t] = 0.12f;
        else ws.pos_weights[t] = 1.0f;
        total_w += ws.pos_weights[t];
    }
    if (total_w <= 0.0f) return 0.0;

    double seq_loss = 0.0;
    const float ls_other = label_smoothing / static_cast<float>(V);
    const float ls_target = 1.0f - label_smoothing + ls_other;

    for (size_t t = 0; t < Tm1; ++t) {
        float w = ws.pos_weights[t] / total_w;
        float* dlr = ws.d_logits.data() + t * V;
        if (w <= 0.0f) {
            std::memset(dlr, 0, V * sizeof(float));
            continue;
        }
        const float* lr = ws.logits.data() + t * V;
        float max_l = lr[0];
        size_t v = 1;
#if defined(__AVX2__)
        if (V >= 8) {
            __m256 vmax = _mm256_loadu_ps(lr);
            for (v = 8; v + 7 < V; v += 8) {
                vmax = _mm256_max_ps(vmax, _mm256_loadu_ps(lr + v));
            }
            alignas(32) float tmp[8];
            _mm256_store_ps(tmp, vmax);
            max_l = tmp[0];
            for (int j = 1; j < 8; ++j) if (tmp[j] > max_l) max_l = tmp[j];
        }
#endif
        for (; v < V; ++v) if (lr[v] > max_l) max_l = lr[v];

        float sum_e = 0.0f;
        float sum_shifted = 0.0f;
        v = 0;
#if defined(__AVX2__)
        __m256 vmaxl = _mm256_set1_ps(max_l);
        __m256 vsum_e = _mm256_setzero_ps();
        __m256 vsum_sh = _mm256_setzero_ps();
        for (; v + 7 < V; v += 8) {
            __m256 vsh = _mm256_sub_ps(_mm256_loadu_ps(lr + v), vmaxl);
            __m256 ve = exp256_ps(vsh);
            _mm256_storeu_ps(dlr + v, ve);
            vsum_sh = _mm256_add_ps(vsum_sh, vsh);
            vsum_e = _mm256_add_ps(vsum_e, ve);
        }
        sum_e = hsum256_ps(vsum_e);
        sum_shifted = hsum256_ps(vsum_sh);
#endif
        for (; v < V; ++v) {
            float sh = lr[v] - max_l;
            sum_shifted += sh;
            float e = std::exp(sh);
            dlr[v] = e;
            sum_e += e;
        }
        float inv_s = 1.0f / (sum_e + 1e-12f);
        uint32_t target = tokens[t + 1] < V ? tokens[t + 1] : 0;

        float log_z = std::log(sum_e + 1e-12f);
        float log_z_full = max_l + log_z;
        float tgt_sh = lr[target] - max_l;
        float mean_sh = sum_shifted / static_cast<float>(V);
        double nll = static_cast<double>(log_z) -
                     (1.0 - static_cast<double>(label_smoothing)) * static_cast<double>(tgt_sh) -
                     static_cast<double>(label_smoothing) * static_cast<double>(mean_sh);
        if (nll < 0.0) nll = 0.0;

        // Logit Z-loss regularization (1e-4 * (log Z)^2) prevents logit drift & improves f16 stability
        constexpr float Z_LOSS_COEFF = 1.0e-4f;
        const float z_grad_factor = 1.0f + 2.0f * Z_LOSS_COEFF * std::max(-15.0f, std::min(15.0f, log_z_full));
        const float base_neg = w * ls_other;
        const float w_inv_s = w * inv_s * z_grad_factor;
        v = 0;
#if defined(__AVX2__)
        __m256 vwinvs = _mm256_set1_ps(w_inv_s);
        __m256 vbneg = _mm256_set1_ps(base_neg);
        for (; v + 7 < V; v += 8) {
            __m256 vd = _mm256_sub_ps(_mm256_mul_ps(_mm256_loadu_ps(dlr + v), vwinvs), vbneg);
            _mm256_storeu_ps(dlr + v, vd);
        }
#endif
        for (; v < V; ++v) {
            dlr[v] = dlr[v] * w_inv_s - base_neg;
        }
        dlr[target] -= w * (ls_target - ls_other);
        seq_loss += static_cast<double>(w) * nll;
    }

    // 5. LM Head Backward
    std::memset(ws.dx_final.data(), 0, T * D * sizeof(float));
    matmul_nn(ws.d_logits.data(), tok_emb_.data(), ws.dx_final.data(), Tm1, D, V, false, use_pool);
    matmul_tn(ws.d_logits.data(), ws.x_final.data(), d_tok_emb.data(), V, D, Tm1, true, use_pool);

    // 6. Final RMSNorm Backward
    for (size_t t = 0; t < T; ++t) {
        rmsnorm_bwd_row(ws.x_before_final.data() + t * D, ws.dx_final.data() + t * D,
                        rms_final_.data(), d_rms_final.data(), ws.dx.data() + t * D,
                        D, ws.inv_rms_final[t], false);
    }

    // 7. Reverse Transformer Layers Backward
    for (size_t li = L; li-- > 0;) {
        const auto& lw = layers_[li];
        auto& gl = d_layers[li];
        const auto& ac = ws.acts[li];

        std::memcpy(ws.d_x_mid.data(), ws.dx.data(), T * D * sizeof(float));
        if (use_drop) {
            for (size_t i = 0; i < T * D; ++i) ws.dx[i] *= ac.drop_ffn[i];
        }

        // FFN down backward
        matmul_nn(ws.dx.data(), lw.w_down.data(), ws.d_ffn_act.data(), T, F, D, false, use_pool);
        matmul_tn(ws.dx.data(), ac.ffn_act.data(), gl.w_down.data(), D, F, T, true, use_pool);

        // Vectorized SwiGLU backward
        {
            const size_t n_ff = T * F;
            size_t i = 0;
#if defined(__AVX2__)
            const __m256 vone = _mm256_set1_ps(1.0f);
            const __m256 vneg = _mm256_set1_ps(-30.0f);
            const __m256 vpos = _mm256_set1_ps(30.0f);
            const __m256 vzero = _mm256_setzero_ps();
            for (; i + 7 < n_ff; i += 8) {
                __m256 vg = _mm256_loadu_ps(ac.gate.data() + i);
                __m256 vc = _mm256_max_ps(vneg, _mm256_min_ps(vpos, vg));
                __m256 vsig = _mm256_div_ps(vone, _mm256_add_ps(vone, exp256_ps(_mm256_sub_ps(vzero, vc))));
                __m256 vdsilu = _mm256_mul_ps(vsig, fmadd256_ps(vg, _mm256_sub_ps(vone, vsig), vone));
                __m256 vdf = _mm256_loadu_ps(ws.d_ffn_act.data() + i);
                _mm256_storeu_ps(ws.d_up.data() + i, _mm256_mul_ps(vdf, _mm256_loadu_ps(ac.silu_gate.data() + i)));
                _mm256_storeu_ps(ws.d_gate.data() + i, _mm256_mul_ps(_mm256_mul_ps(vdf, _mm256_loadu_ps(ac.up.data() + i)), vdsilu));
            }
#endif
            for (; i < n_ff; ++i) {
                float g = ac.gate[i];
                float sig = 1.0f / (1.0f + std::exp(-std::max(-30.0f, std::min(30.0f, g))));
                float dsilu_dg = sig * (1.0f + g * (1.0f - sig));
                float df = ws.d_ffn_act[i];
                ws.d_up[i] = df * ac.silu_gate[i];
                ws.d_gate[i] = (df * ac.up[i]) * dsilu_dg;
            }
        }

        matmul_tn(ws.d_gate.data(), ac.x_norm2.data(), gl.w_gate.data(), F, D, T, true, use_pool);
        matmul_tn(ws.d_up.data(), ac.x_norm2.data(), gl.w_up.data(), F, D, T, true, use_pool);
        matmul_nn(ws.d_gate.data(), lw.w_gate.data(), ws.d_x_norm2.data(), T, D, F, false, use_pool);
        matmul_nn(ws.d_up.data(), lw.w_up.data(), ws.d_x_norm2.data(), T, D, F, true, use_pool);

        for (size_t t = 0; t < T; ++t) {
            rmsnorm_bwd_row(ac.x_mid.data() + t * D, ws.d_x_norm2.data() + t * D,
                            lw.rms_ffn.data(), gl.rms_ffn.data(), ws.d_x_mid.data() + t * D,
                            D, ac.inv_rms2[t], true);
        }

        // Residual around Attn
        std::memcpy(ws.dx.data(), ws.d_x_mid.data(), T * D * sizeof(float));
        if (use_drop) {
            for (size_t i = 0; i < T * D; ++i) ws.d_x_mid[i] *= ac.drop_att[i];
        }

        matmul_nn(ws.d_x_mid.data(), lw.wo.data(), ws.d_ctx.data(), T, D, D, false, use_pool);
        matmul_tn(ws.d_x_mid.data(), ac.attn_ctx.data(), gl.wo.data(), D, D, T, true, use_pool);

        std::memset(ws.d_q.data(), 0, T * D * sizeof(float));
        std::memset(ws.d_k.data(), 0, T * D * sizeof(float));
        std::memset(ws.d_v.data(), 0, T * D * sizeof(float));

        for (size_t h = 0; h < H; ++h) {
            const float* probs_h = ac.attn_probs.data() + h * T * T;
            for (size_t t = 0; t < T; ++t) {
                const float* pr = probs_h + t * T;
                const float* d_outh = ws.d_ctx.data() + t * D + h * HD;
                const float* qh = ac.q.data() + t * D + h * HD;
                float* dqh = ws.d_q.data() + t * D + h * HD;

                float row_dot = 0.0f;
                for (size_t s = 0; s <= t; ++s) {
                    const float* vh = ac.v.data() + s * D + h * HD;
                    float* dvh = ws.d_v.data() + s * D + h * HD;
                    float p = pr[s];
                    float dp = vec_dot_ps(d_outh, vh, HD);
                    vec_fmadd_scalar_ps(dvh, d_outh, p, HD);
                    ws.d_probs[s] = dp;
                    row_dot += p * dp;
                }

                for (size_t s = 0; s <= t; ++s) {
                    float dscore = pr[s] * (ws.d_probs[s] - row_dot) * attn_scale;
                    vec_fmadd_scalar_ps(dqh, ac.k.data() + s * D + h * HD, dscore, HD);
                    vec_fmadd_scalar_ps(ws.d_k.data() + s * D + h * HD, qh, dscore, HD);
                }
            }
        }

        // RoPE inverse rotation backward
        for (size_t t = 0; t < T; ++t) {
            const float* cs = rope_cos_.data() + t * HALF;
            const float* sn = rope_sin_.data() + t * HALF;
            for (size_t h = 0; h < H; ++h) {
                float* dqh = ws.d_q.data() + t * D + h * HD;
                float* dkh = ws.d_k.data() + t * D + h * HD;
                for (size_t i = 0; i < HALF; ++i) {
                    float c = cs[i], s = sn[i];
                    float dq0p = dqh[2 * i], dq1p = dqh[2 * i + 1];
                    dqh[2 * i] = dq0p * c + dq1p * s;
                    dqh[2 * i + 1] = -dq0p * s + dq1p * c;
                    float dk0p = dkh[2 * i], dk1p = dkh[2 * i + 1];
                    dkh[2 * i] = dk0p * c + dk1p * s;
                    dkh[2 * i + 1] = -dk0p * s + dk1p * c;
                }
            }
        }

        matmul_tn(ws.d_q.data(), ac.x_norm1.data(), gl.wq.data(), D, D, T, true, use_pool);
        matmul_tn(ws.d_k.data(), ac.x_norm1.data(), gl.wk.data(), D, D, T, true, use_pool);
        matmul_tn(ws.d_v.data(), ac.x_norm1.data(), gl.wv.data(), D, D, T, true, use_pool);

        matmul_nn(ws.d_q.data(), lw.wq.data(), ws.d_x_norm1.data(), T, D, D, false, use_pool);
        matmul_nn(ws.d_k.data(), lw.wk.data(), ws.d_x_norm1.data(), T, D, D, true, use_pool);
        matmul_nn(ws.d_v.data(), lw.wv.data(), ws.d_x_norm1.data(), T, D, D, true, use_pool);

        for (size_t t = 0; t < T; ++t) {
            rmsnorm_bwd_row(ac.x_in.data() + t * D, ws.d_x_norm1.data() + t * D,
                            lw.rms_att.data(), gl.rms_att.data(), ws.dx.data() + t * D,
                            D, ac.inv_rms1[t], true);
        }
    }

    // 8. Embedding gradient accumulation
    for (size_t t = 0; t < T; ++t) {
        uint32_t tid = tokens[t] < V ? tokens[t] : 0;
        float* dst = d_tok_emb.data() + static_cast<size_t>(tid) * D;
        const float* src = ws.dx.data() + t * D;
        if (use_drop) {
            const float* dm = ws.emb_drop_mask.data() + t * D;
            size_t d = 0;
#if defined(__AVX2__)
            for (; d + 7 < D; d += 8) {
                _mm256_storeu_ps(dst + d, fmadd256_ps(_mm256_loadu_ps(src + d), _mm256_loadu_ps(dm + d), _mm256_loadu_ps(dst + d)));
            }
#endif
            for (; d < D; ++d) dst[d] += src[d] * dm[d];
        } else {
            size_t d = 0;
#if defined(__AVX2__)
            for (; d + 7 < D; d += 8) {
                _mm256_storeu_ps(dst + d, _mm256_add_ps(_mm256_loadu_ps(dst + d), _mm256_loadu_ps(src + d)));
            }
#endif
            for (; d < D; ++d) dst[d] += src[d];
        }
    }

    return seq_loss;
}

double LityxNeuralEngine::eval_loss_seq(
    const std::vector<uint32_t>& tokens,
    size_t prompt_len,
    SeqWorkspace& ws,
    float label_smoothing,
    bool use_pool
) {
    const size_t T = std::min<size_t>(tokens.size(), cfg_.max_seq_len);
    if (T < 2) return 0.0;
    const size_t D = cfg_.d_model;
    const size_t H = cfg_.n_heads;
    const size_t HD = D / H;
    const size_t HALF = HD / 2;
    const size_t F = cfg_.d_ff;
    const size_t V = cfg_.vocab_size;
    const size_t L = cfg_.n_layers;
    const float attn_scale = 1.0f / std::sqrt(static_cast<float>(HD));

    ws.ensure(T, D, H, F, V, L);
    for (size_t t = 0; t < T; ++t) {
        uint32_t tid = tokens[t] < V ? tokens[t] : 0;
        std::memcpy(ws.x.data() + t * D, tok_emb_.data() + static_cast<size_t>(tid) * D, D * sizeof(float));
    }

    for (size_t l = 0; l < L; ++l) {
        const auto& lw = layers_[l];
        auto& ac = ws.acts[l];
        for (size_t t = 0; t < T; ++t) {
            float dummy_inv = 0.0f;
            rmsnorm_fwd_row(ws.x.data() + t * D, lw.rms_att.data(), ac.x_norm1.data() + t * D, D, cfg_.norm_eps, dummy_inv);
        }
        matmul_nt(ac.x_norm1.data(), lw.wq.data(), ac.q.data(), T, D, D, false, use_pool);
        matmul_nt(ac.x_norm1.data(), lw.wk.data(), ac.k.data(), T, D, D, false, use_pool);
        matmul_nt(ac.x_norm1.data(), lw.wv.data(), ac.v.data(), T, D, D, false, use_pool);

        for (size_t t = 0; t < T; ++t) {
            const float* cs = rope_cos_.data() + t * HALF;
            const float* sn = rope_sin_.data() + t * HALF;
            for (size_t h = 0; h < H; ++h) {
                float* qh = ac.q.data() + t * D + h * HD;
                float* kh = ac.k.data() + t * D + h * HD;
                for (size_t i = 0; i < HALF; ++i) {
                    float c = cs[i], s = sn[i];
                    float q0 = qh[2 * i], q1 = qh[2 * i + 1];
                    qh[2 * i] = q0 * c - q1 * s; qh[2 * i + 1] = q0 * s + q1 * c;
                    float k0 = kh[2 * i], k1 = kh[2 * i + 1];
                    kh[2 * i] = k0 * c - k1 * s; kh[2 * i + 1] = k0 * s + k1 * c;
                }
            }
        }
        std::memset(ac.attn_ctx.data(), 0, T * D * sizeof(float));
        for (size_t h = 0; h < H; ++h) {
            for (size_t t = 0; t < T; ++t) {
                const float* qh = ac.q.data() + t * D + h * HD;
                float max_s = -1e30f;
                for (size_t s = 0; s <= t; ++s) {
                    float sc = vec_dot_ps(qh, ac.k.data() + s * D + h * HD, HD) * attn_scale;
                    ws.d_probs[s] = sc;
                    if (sc > max_s) max_s = sc;
                }
                float sum_e = 0.0f;
                size_t s = 0;
#if defined(__AVX2__)
                __m256 vmax = _mm256_set1_ps(max_s);
                __m256 vsum = _mm256_setzero_ps();
                for (; s + 7 <= t; s += 8) {
                    __m256 ve = exp256_ps(_mm256_sub_ps(_mm256_loadu_ps(ws.d_probs.data() + s), vmax));
                    _mm256_storeu_ps(ws.d_probs.data() + s, ve);
                    vsum = _mm256_add_ps(vsum, ve);
                }
                sum_e = hsum256_ps(vsum);
#endif
                for (; s <= t; ++s) {
                    float e = std::exp(ws.d_probs[s] - max_s);
                    ws.d_probs[s] = e;
                    sum_e += e;
                }
                float inv_sum = 1.0f / (sum_e + 1e-12f);
                float* out_h = ac.attn_ctx.data() + t * D + h * HD;
                for (size_t sp = 0; sp <= t; ++sp) {
                    vec_fmadd_scalar_ps(out_h, ac.v.data() + sp * D + h * HD, ws.d_probs[sp] * inv_sum, HD);
                }
            }
        }
        matmul_nt(ac.attn_ctx.data(), lw.wo.data(), ws.attn_proj.data(), T, D, D, false, use_pool);
        for (size_t i = 0; i < T * D; ++i) ac.x_mid[i] = ws.x[i] + ws.attn_proj[i];

        for (size_t t = 0; t < T; ++t) {
            float dummy_inv = 0.0f;
            rmsnorm_fwd_row(ac.x_mid.data() + t * D, lw.rms_ffn.data(), ac.x_norm2.data() + t * D, D, cfg_.norm_eps, dummy_inv);
        }
        matmul_nt(ac.x_norm2.data(), lw.w_gate.data(), ac.gate.data(), T, F, D, false, use_pool);
        matmul_nt(ac.x_norm2.data(), lw.w_up.data(), ac.up.data(), T, F, D, false, use_pool);
        {
            const size_t n_ff = T * F;
            size_t i = 0;
#if defined(__AVX2__)
            const __m256 vone = _mm256_set1_ps(1.0f);
            const __m256 vneg = _mm256_set1_ps(-30.0f);
            const __m256 vpos = _mm256_set1_ps(30.0f);
            const __m256 vzero = _mm256_setzero_ps();
            for (; i + 7 < n_ff; i += 8) {
                __m256 vg = _mm256_loadu_ps(ac.gate.data() + i);
                __m256 vc = _mm256_max_ps(vneg, _mm256_min_ps(vpos, vg));
                __m256 vsig = _mm256_div_ps(vone, _mm256_add_ps(vone, exp256_ps(_mm256_sub_ps(vzero, vc))));
                _mm256_storeu_ps(ac.ffn_act.data() + i, _mm256_mul_ps(_mm256_mul_ps(vg, vsig), _mm256_loadu_ps(ac.up.data() + i)));
            }
#endif
            for (; i < n_ff; ++i) {
                float g = ac.gate[i];
                float sig = 1.0f / (1.0f + std::exp(-std::max(-30.0f, std::min(30.0f, g))));
                ac.ffn_act[i] = (g * sig) * ac.up[i];
            }
        }
        matmul_nt(ac.ffn_act.data(), lw.w_down.data(), ws.ffn_out.data(), T, D, F, false, use_pool);
        for (size_t i = 0; i < T * D; ++i) ws.x[i] = ac.x_mid[i] + ws.ffn_out[i];
    }

    for (size_t t = 0; t < T; ++t) {
        float dummy_inv = 0.0f;
        rmsnorm_fwd_row(ws.x.data() + t * D, rms_final_.data(), ws.x_final.data() + t * D, D, cfg_.norm_eps, dummy_inv);
    }
    const size_t Tm1 = T - 1;
    matmul_nt(ws.x_final.data(), tok_emb_.data(), ws.logits.data(), Tm1, V, D, false, use_pool);

    float total_w = 0.0f;
    for (size_t t = 0; t < Tm1; ++t) {
        uint32_t target = tokens[t + 1];
        if (target == BpeTokenizer::TOK_PAD || (t + 1 < prompt_len)) ws.pos_weights[t] = 0.0f;
        else ws.pos_weights[t] = 1.0f;
        total_w += ws.pos_weights[t];
    }
    if (total_w <= 0.0f) return 0.0;

    double seq_loss = 0.0;
    for (size_t t = 0; t < Tm1; ++t) {
        float w = ws.pos_weights[t] / total_w;
        if (w <= 0.0f) continue;
        const float* lr = ws.logits.data() + t * V;
        float max_l = lr[0];
        for (size_t v = 1; v < V; ++v) if (lr[v] > max_l) max_l = lr[v];
        float sum_e = 0.0f, sum_sh = 0.0f;
        size_t v = 0;
#if defined(__AVX2__)
        __m256 vmaxl = _mm256_set1_ps(max_l);
        __m256 vsum_e = _mm256_setzero_ps();
        __m256 vsum_sh = _mm256_setzero_ps();
        for (; v + 7 < V; v += 8) {
            __m256 vsh = _mm256_sub_ps(_mm256_loadu_ps(lr + v), vmaxl);
            vsum_sh = _mm256_add_ps(vsum_sh, vsh);
            vsum_e = _mm256_add_ps(vsum_e, exp256_ps(vsh));
        }
        sum_e = hsum256_ps(vsum_e);
        sum_sh = hsum256_ps(vsum_sh);
#endif
        for (; v < V; ++v) {
            float sh = lr[v] - max_l;
            sum_sh += sh;
            sum_e += std::exp(sh);
        }
        uint32_t target = tokens[t + 1] < V ? tokens[t + 1] : 0;
        double nll = static_cast<double>(std::log(sum_e + 1e-12f)) -
                     (1.0 - static_cast<double>(label_smoothing)) * static_cast<double>(lr[target] - max_l) -
                     static_cast<double>(label_smoothing) * static_cast<double>(sum_sh / static_cast<float>(V));
        if (nll < 0.0) nll = 0.0;
        seq_loss += static_cast<double>(w) * nll;
    }
    return seq_loss;
}

// ============================================================================
// Multi-Candidate Auto-Search & Zero-Memorization Training Pipeline
// ============================================================================
std::vector<AutoHyperParams> LityxNeuralEngine::build_search_candidates(
    const std::vector<TrainingExample>& dataset,
    size_t total_chars,
    double lexical_diversity,
    double char_entropy
) const {
    const size_t rows = std::max<size_t>(1, dataset.size());
    const size_t est_tokens = std::max<size_t>(rows * 32, total_chars / 3);
    const bool is_auto = (preset_ != "nano" && preset_ != "micro" && preset_ != "small" &&
                          preset_ != "medium" && preset_ != "large" && preset_ != "xl");

    struct ArchSpec { uint32_t L, D, H, FF, seq, v_base; const char* name; };
    std::vector<ArchSpec> archs;
    if (!is_auto) {
        ArchSpec a{3, 128, 4, 320, 192, 640, "custom"};
        if (preset_ == "nano")   a = {2, 96,  4, 256,  160, 512,  "nano"};
        else if (preset_ == "micro")  a = {3, 144, 4, 384,  224, 768,  "micro"};
        else if (preset_ == "small")  a = {4, 256, 8, 640,  320, 1024, "small"};
        else if (preset_ == "medium") a = {8, 512, 8, 1280, 512, 2048, "medium"};
        else if (preset_ == "large")  a = {12, 768, 12, 2048, 768, 3072, "large"};
        else if (preset_ == "xl")     a = {16, 1024, 16, 2816, 1024, 4096, "xl"};
        archs.push_back(a);
    } else if (rows <= 2000) {
        archs = {
            {2, 96,  4, 256, 160, 512,  "tiny-2L"},
            {2, 128, 4, 320, 192, 640,  "fast-2L"},
            {3, 128, 4, 320, 192, 768,  "bal-3L"},
            {3, 160, 4, 384, 224, 768,  "mid-3L"},
            {4, 160, 4, 416, 224, 896,  "rich-4L"},
            {4, 192, 6, 512, 256, 896,  "pro-4L"},
            {4, 256, 8, 640, 320, 1280, "deep-4L"},
            {6, 320, 8, 896, 384, 2048, "large-6L"},
        };
    } else {
        archs = {
            {3, 192, 6, 512,  256, 1536, "eco-3L"},
            {4, 256, 8, 640,  320, 2048, "fast-4L"},
            {6, 320, 8, 896,  384, 2560, "pro-6L"},
            {6, 384, 8, 1024, 384, 3072, "rich-6L"},
            {8, 512, 8, 1280, 512, 4096, "scale-8L"},
        };
    }

    struct RegSpec {
        float drop, pdrop, wd, ls, lr_mul, ep_mul;
        const char* rname;
    };
    const std::vector<RegSpec> regs = {
        {0.06f, 0.05f, 0.015f, 0.03f, 1.15f, 0.85f, "fast"},
        {0.10f, 0.08f, 0.030f, 0.05f, 1.00f, 1.00f, "balanced"},
        {0.14f, 0.11f, 0.045f, 0.06f, 0.90f, 1.05f, "anti-mem"},
        {0.18f, 0.14f, 0.060f, 0.08f, 0.85f, 1.10f, "strict-gen"},
    };

    uint32_t base_epochs = 60;
    if (rows <= 20) base_epochs = 90;
    else if (rows <= 60) base_epochs = 72;
    else if (rows <= 150) base_epochs = 54;
    else if (rows <= 500) base_epochs = 36;
    else if (rows <= 2000) base_epochs = 20;
    else if (rows <= 10000) base_epochs = 10;
    else if (rows <= 50000) base_epochs = 5;
    else base_epochs = 3;

    // Slightly richer training for high lexical diversity / entropy datasets
    double complexity_boost = std::min(1.25, std::max(0.85, 0.8 + 0.4 * lexical_diversity + 0.04 * char_entropy));
    const double speed_factor = std::max(1.0, static_cast<double>(hw_.cpu_threads) *
                                                (hw_.cpu_ghz > 0.5 ? hw_.cpu_ghz : 2.5) *
                                                (hw_.avx2_supported ? 2.0 : 1.0));

    uint32_t default_bs = 4;
    if (rows <= 1000) {
        default_bs = static_cast<uint32_t>(std::min<size_t>(std::max<size_t>(2, rows), std::max<uint32_t>(4, hw_.cpu_threads)));
    } else if (rows <= 10000) {
        default_bs = static_cast<uint32_t>(std::min<size_t>(rows, std::max<uint32_t>(16, hw_.cpu_threads * 2)));
    } else {
        default_bs = static_cast<uint32_t>(std::min<size_t>(rows, std::min<uint32_t>(64, std::max<uint32_t>(32, hw_.cpu_threads * 4))));
    }

    std::vector<AutoHyperParams> cands;
    cands.reserve(archs.size() * regs.size() * 2);

    for (const auto& a : archs) {
        for (const auto& r : regs) {
            AutoHyperParams hp;
            hp.cfg.n_layers = a.L;
            hp.cfg.d_model = a.D;
            hp.cfg.n_heads = a.H;
            hp.cfg.d_ff = a.FF;
            hp.cfg.max_seq_len = a.seq;
            hp.cfg.rope_theta = 10000.0f;
            hp.cfg.norm_eps = 1e-5f;
            if (rows <= 2000) {
                hp.target_vocab = std::min<uint32_t>(a.v_base, static_cast<uint32_t>(std::max<size_t>(384, rows * 12 + 280)));
            } else {
                hp.target_vocab = std::min<uint32_t>(a.v_base, static_cast<uint32_t>(std::max<size_t>(1024, std::min<size_t>(8192, rows / 4 + 1024))));
            }
            hp.cfg.vocab_size = hp.target_vocab;

            uint32_t ep = static_cast<uint32_t>(std::llround(static_cast<double>(base_epochs) * r.ep_mul * complexity_boost));
            if (requested_epochs_ > 0) {
                ep = static_cast<uint32_t>(requested_epochs_);
                hp.epochs = std::max<uint32_t>(1, ep);
            } else if (rows > 2000) {
                hp.epochs = std::max<uint32_t>(2, ep);
            } else {
                hp.epochs = std::max<uint32_t>(12, ep);
            }

            hp.batch_size = default_bs;
            float base_lr = (a.D <= 144) ? 5.2e-3f : (a.D <= 256 ? 3.2e-3f : 1.4e-3f);
            hp.peak_lr = base_lr * r.lr_mul;
            hp.dropout = r.drop;
            hp.prompt_drop = r.pdrop;
            hp.weight_decay = r.wd;
            hp.label_smoothing = r.ls;
            hp.tag = std::string(a.name) + "/" + r.rname;

            // Goldilocks score: balance parameter capacity vs dataset tokens + compute time
            uint64_t params = compute_param_count_for(hp.cfg);
            double param_per_tok = static_cast<double>(params) / static_cast<double>(std::max<size_t>(100, est_tokens));
            // Sweet spot around 95..140 params/token for small/medium datasets, lower for massive corpora
            double target_ppt = (rows <= 40) ? 75.0 : ((rows <= 150) ? 115.0 : ((rows <= 2000) ? 65.0 : 12.0));
            double cap_err = std::abs(std::log2(std::max(0.25, param_per_tok) / target_ppt));
            if (is_auto && rows >= 60 && hp.cfg.d_model <= 96) cap_err += 0.35;
            double mem_risk = (param_per_tok > 200.0) ? (param_per_tok - 200.0) * 0.015 : 0.0;
            double flops_est = static_cast<double>(params) * static_cast<double>(est_tokens) * static_cast<double>(hp.epochs) / 1e9;
            double time_pen = (flops_est / speed_factor) * (rows > 2000 ? 0.008 : 0.022);
            double reg_bonus = (rows <= 200 && r.drop >= 0.09f) ? -0.15 : 0.0;

            hp.analytic_score = cap_err + mem_risk + time_pen + reg_bonus;
            cands.push_back(std::move(hp));
        }
    }

    // If named preset produced only 4 candidates, expand LR/batch grid to 16+ options
    if (cands.size() < 16) {
        auto base = cands;
        for (float lr_s : {0.7f, 1.3f, 1.6f}) {
            for (const auto& b : base) {
                auto copy = b;
                copy.peak_lr *= lr_s;
                uint32_t scaled_bs = b.batch_size * (lr_s > 1.2f ? 2U : 1U);
                copy.batch_size = std::max<uint32_t>(2, std::min<uint32_t>(static_cast<uint32_t>(rows), std::min<uint32_t>(64, scaled_bs)));
                copy.analytic_score += std::abs(1.0 - static_cast<double>(lr_s)) * 0.12;
                copy.tag += (lr_s < 1.0f ? "-lowlr" : "-hilr");
                cands.push_back(std::move(copy));
            }
        }
    }

    std::sort(cands.begin(), cands.end(), [](const AutoHyperParams& a, const AutoHyperParams& b) {
        return a.analytic_score < b.analytic_score;
    });
    return cands;
}

AutoHyperParams LityxNeuralEngine::select_optimal_hyperparams(
    const std::vector<TrainingExample>& dataset,
    const std::string& /*dataset_path*/,
    const std::string& /*ssd_cache_dir*/,
    size_t& out_candidates_evaluated,
    size_t& out_finalists_probed
) {
    size_t sampled_chars = 0;
    size_t sampled_rows = 0;
    std::unordered_map<std::string, uint32_t> words;
    std::array<uint64_t, 256> byte_freq{};
    uint64_t total_words = 0;
    const size_t stat_step = std::max<size_t>(1, dataset.size() / 2000);
    for (size_t di = 0; di < dataset.size(); di += stat_step) {
        const auto& ex = dataset[di];
        ++sampled_rows;
        sampled_chars += ex.prompt.size() + ex.response.size();
        for (const std::string* sp : {&ex.prompt, &ex.response}) {
            std::string cur;
            for (unsigned char c : *sp) {
                ++byte_freq[c];
                if (std::isalnum(c) || c >= 0x80U) cur.push_back(static_cast<char>(c));
                else if (!cur.empty()) { words[cur]++; ++total_words; cur.clear(); }
            }
            if (!cur.empty()) { words[cur]++; ++total_words; }
        }
    }
    const size_t est_total_chars = sampled_rows > 0
        ? static_cast<size_t>(static_cast<double>(sampled_chars) * (static_cast<double>(dataset.size()) / static_cast<double>(sampled_rows)))
        : 0;
    double lexical_div = total_words > 0 ? (static_cast<double>(words.size()) / static_cast<double>(total_words)) : 0.5;
    double entropy = 0.0;
    if (sampled_chars > 0) {
        for (uint64_t c : byte_freq) {
            if (c > 0) {
                double p = static_cast<double>(c) / static_cast<double>(sampled_chars);
                entropy -= p * std::log2(p);
            }
        }
    }

    auto cands = build_search_candidates(dataset, est_total_chars, lexical_div, entropy);
    out_candidates_evaluated = cands.size();

    // Pick top 6 diverse finalists for rapid empirical holdout probe
    std::vector<AutoHyperParams> finalists;
    for (const auto& c : cands) {
        bool dup = false;
        for (const auto& f : finalists) {
            if (f.cfg.d_model == c.cfg.d_model && f.cfg.n_layers == c.cfg.n_layers &&
                std::abs(f.dropout - c.dropout) < 0.03f && std::abs(f.peak_lr - c.peak_lr) < 5e-4f) {
                dup = true;
                break;
            }
        }
        if (!dup) finalists.push_back(c);
        if (finalists.size() >= 6) break;
    }
    out_finalists_probed = finalists.size();
    if (finalists.size() <= 1 || dataset.size() < 6) {
        return finalists.front();
    }

    // Build BPE tokenizer once on representative strided corpus for fast tournament probing
    const size_t tok_step = std::max<size_t>(1, dataset.size() / 8000);
    std::vector<std::string> corpus;
    corpus.reserve(std::min<size_t>(16000, dataset.size() * 2));
    for (size_t di = 0; di < dataset.size(); di += tok_step) {
        corpus.push_back(dataset[di].prompt);
        corpus.push_back(dataset[di].response);
    }
    uint32_t probe_vocab = finalists.front().target_vocab;
    BpeTokenizer probe_tok;
    probe_tok.train(corpus, probe_vocab);

    // Deterministic representative split for tournament scoring
    const size_t pool_limit = std::min<size_t>(dataset.size(), 2000);
    const size_t pool_stride = std::max<size_t>(1, dataset.size() / pool_limit);
    std::vector<size_t> idxs;
    idxs.reserve(pool_limit + 1);
    for (size_t di = 0; di < dataset.size(); di += pool_stride) idxs.push_back(di);
    std::mt19937_64 sp_rng(777123ULL);
    std::shuffle(idxs.begin(), idxs.end(), sp_rng);

    const size_t val_n = std::max<size_t>(2, std::min<size_t>(8, idxs.size() / 8));
    const size_t tr_n = std::min<size_t>(14, idxs.size() - val_n);

    struct ProbeSeq { std::vector<uint32_t> tok; size_t plen = 0; };
    std::vector<ProbeSeq> tr_seqs, val_seqs;
    tr_seqs.reserve(tr_n);
    val_seqs.reserve(val_n);
    for (size_t i = 0; i < val_n; ++i) {
        ProbeSeq ps;
        ps.tok = probe_tok.encode_chat_sample(fold_turkish_ascii(dataset[idxs[i]].prompt), dataset[idxs[i]].response, ps.plen);
        if (ps.tok.size() >= 3) val_seqs.push_back(std::move(ps));
    }
    for (size_t i = val_n; i < val_n + tr_n; ++i) {
        ProbeSeq ps;
        ps.tok = probe_tok.encode_chat_sample(dataset[idxs[i]].prompt, dataset[idxs[i]].response, ps.plen);
        if (ps.tok.size() >= 3) tr_seqs.push_back(std::move(ps));
    }

    if (tr_seqs.empty() || val_seqs.empty()) {
        return finalists.front();
    }

    // Parallel finalist probing across CPU threads (each finalist runs self-contained single-threaded engine)
    std::vector<double> cand_scores(finalists.size(), std::numeric_limits<double>::max());
    auto run_probe = [&](size_t fi_begin, size_t fi_end) {
        for (size_t fi = fi_begin; fi < fi_end; ++fi) {
            auto& f = finalists[fi];
            LityxNeuralEngine probe_eng("probe", "fast", false);
            probe_eng.hw_ = hw_;
            probe_eng.tokenizer_.load_raw(probe_tok.vocab_bytes(), probe_tok.merges());
            probe_eng.cfg_ = f.cfg;
            probe_eng.cfg_.vocab_size = probe_tok.vocab_size();
            probe_eng.init_weights_xavier(0xABCDEF1234ULL + fi);

            SeqWorkspace ws;
            std::vector<float> d_tok(probe_eng.tok_emb_.size(), 0.0f);
            std::vector<float> d_rms_f(probe_eng.rms_final_.size(), 0.0f);
            std::vector<LayerGrads> d_l(probe_eng.cfg_.n_layers);
            std::vector<float> m_tok(probe_eng.tok_emb_.size(), 0.0f), v_tok(probe_eng.tok_emb_.size(), 0.0f);
            std::vector<float> m_rf(probe_eng.rms_final_.size(), 0.0f), v_rf(probe_eng.rms_final_.size(), 0.0f);
            std::vector<LayerWeights> m_l(probe_eng.cfg_.n_layers), v_l(probe_eng.cfg_.n_layers);
            for (size_t l = 0; l < probe_eng.cfg_.n_layers; ++l) {
                const auto& lw = probe_eng.layers_[l];
                auto alloc_g = [&](LayerGrads& g) {
                    g.rms_att.assign(lw.rms_att.size(), 0.0f); g.wq.assign(lw.wq.size(), 0.0f);
                    g.wk.assign(lw.wk.size(), 0.0f); g.wv.assign(lw.wv.size(), 0.0f);
                    g.wo.assign(lw.wo.size(), 0.0f); g.rms_ffn.assign(lw.rms_ffn.size(), 0.0f);
                    g.w_gate.assign(lw.w_gate.size(), 0.0f); g.w_up.assign(lw.w_up.size(), 0.0f);
                    g.w_down.assign(lw.w_down.size(), 0.0f);
                };
                auto alloc_m = [&](LayerWeights& mw) {
                    mw.rms_att.assign(lw.rms_att.size(), 0.0f); mw.wq.assign(lw.wq.size(), 0.0f);
                    mw.wk.assign(lw.wk.size(), 0.0f); mw.wv.assign(lw.wv.size(), 0.0f);
                    mw.wo.assign(lw.wo.size(), 0.0f); mw.rms_ffn.assign(lw.rms_ffn.size(), 0.0f);
                    mw.w_gate.assign(lw.w_gate.size(), 0.0f); mw.w_up.assign(lw.w_up.size(), 0.0f);
                    mw.w_down.assign(lw.w_down.size(), 0.0f);
                };
                alloc_g(d_l[l]); alloc_m(m_l[l]); alloc_m(v_l[l]);
            }

            double tr_loss = 0.0;
            uint64_t step = 0;
            const size_t probe_bs = std::min<size_t>(f.batch_size, tr_seqs.size());
            for (int pe = 0; pe < 3; ++pe) {
                tr_loss = 0.0;
                for (size_t b = 0; b < tr_seqs.size(); b += probe_bs) {
                    size_t bend = std::min(tr_seqs.size(), b + probe_bs);
                    std::memset(d_tok.data(), 0, d_tok.size() * sizeof(float));
                    std::memset(d_rms_f.data(), 0, d_rms_f.size() * sizeof(float));
                    for (auto& gl : d_l) {
                        std::memset(gl.rms_att.data(), 0, gl.rms_att.size() * sizeof(float));
                        std::memset(gl.wq.data(), 0, gl.wq.size() * sizeof(float));
                        std::memset(gl.wk.data(), 0, gl.wk.size() * sizeof(float));
                        std::memset(gl.wv.data(), 0, gl.wv.size() * sizeof(float));
                        std::memset(gl.wo.data(), 0, gl.wo.size() * sizeof(float));
                        std::memset(gl.rms_ffn.data(), 0, gl.rms_ffn.size() * sizeof(float));
                        std::memset(gl.w_gate.data(), 0, gl.w_gate.size() * sizeof(float));
                        std::memset(gl.w_up.data(), 0, gl.w_up.size() * sizeof(float));
                        std::memset(gl.w_down.data(), 0, gl.w_down.size() * sizeof(float));
                    }
                    for (size_t i = b; i < bend; ++i) {
                        tr_loss += probe_eng.forward_backward_seq(
                            tr_seqs[i].tok, tr_seqs[i].plen, ws, d_tok, d_l, d_rms_f,
                            f.label_smoothing, f.dropout, 1000ULL + i + pe * 97ULL, false);
                    }
                    float inv_bs = 1.0f / static_cast<float>(bend - b);
                    ++step;
                    float bc1 = 1.0f - std::pow(0.9f, static_cast<float>(step));
                    float bc2 = 1.0f - std::pow(0.98f, static_cast<float>(step));
                    float lr = f.peak_lr * 0.7f;
                    auto p_upd = [&](std::vector<float>& w, const std::vector<float>& g,
                                     std::vector<float>& m, std::vector<float>& v, float wd) {
                        for (size_t k = 0; k < w.size(); ++k) {
                            float gi = g[k] * inv_bs;
                            float mi = 0.9f * m[k] + 0.1f * gi;
                            float vi = 0.98f * v[k] + 0.02f * gi * gi;
                            m[k] = mi; v[k] = vi;
                            float wi = w[k];
                            if (wd > 0.0f) wi -= lr * wd * wi;
                            w[k] = wi - lr * (mi / bc1) / (std::sqrt(vi / bc2) + 1e-8f);
                        }
                    };
                    p_upd(probe_eng.tok_emb_, d_tok, m_tok, v_tok, 0.0f);
                    p_upd(probe_eng.rms_final_, d_rms_f, m_rf, v_rf, 0.0f);
                    for (size_t l = 0; l < probe_eng.cfg_.n_layers; ++l) {
                        p_upd(probe_eng.layers_[l].rms_att, d_l[l].rms_att, m_l[l].rms_att, v_l[l].rms_att, 0.0f);
                        p_upd(probe_eng.layers_[l].wq, d_l[l].wq, m_l[l].wq, v_l[l].wq, f.weight_decay);
                        p_upd(probe_eng.layers_[l].wk, d_l[l].wk, m_l[l].wk, v_l[l].wk, f.weight_decay);
                        p_upd(probe_eng.layers_[l].wv, d_l[l].wv, m_l[l].wv, v_l[l].wv, f.weight_decay);
                        p_upd(probe_eng.layers_[l].wo, d_l[l].wo, m_l[l].wo, v_l[l].wo, f.weight_decay);
                        p_upd(probe_eng.layers_[l].rms_ffn, d_l[l].rms_ffn, m_l[l].rms_ffn, v_l[l].rms_ffn, 0.0f);
                        p_upd(probe_eng.layers_[l].w_gate, d_l[l].w_gate, m_l[l].w_gate, v_l[l].w_gate, f.weight_decay);
                        p_upd(probe_eng.layers_[l].w_up, d_l[l].w_up, m_l[l].w_up, v_l[l].w_up, f.weight_decay);
                        p_upd(probe_eng.layers_[l].w_down, d_l[l].w_down, m_l[l].w_down, v_l[l].w_down, f.weight_decay);
                    }
                }
                tr_loss /= static_cast<double>(tr_seqs.size());
            }

            double val_loss = 0.0;
            for (const auto& vs : val_seqs) {
                val_loss += probe_eng.eval_loss_seq(vs.tok, vs.plen, ws, f.label_smoothing, false);
            }
            val_loss /= static_cast<double>(val_seqs.size());
            f.probe_val_loss = val_loss;
            f.probe_gap = std::max(0.0, val_loss - tr_loss);
            cand_scores[fi] = val_loss + 0.35 * f.probe_gap + 0.08 * f.analytic_score;
        }
    };

    if (pool_ && finalists.size() > 1) {
        pool_->parallel_for(finalists.size(), run_probe);
    } else {
        run_probe(0, finalists.size());
    }

    size_t best_idx = 0;
    double best_score = std::numeric_limits<double>::max();
    for (size_t fi = 0; fi < finalists.size(); ++fi) {
        if (cand_scores[fi] < best_score) {
            best_score = cand_scores[fi];
            best_idx = fi;
        }
    }
    return finalists[best_idx];
}

bool LityxNeuralEngine::enable_knowledge_pack(const std::string& pack_name, bool deep) {
    std::string norm = normalize_pack_name(pack_name);
    if (!is_valid_knowledge_pack(norm)) {
        std::cerr << "[Lityx AI] Error: Unknown knowledge pack '" << pack_name
                  << "'. Available: aimath, ailang, aiscience, aicode, ailogic, aiturkce, aihistory, aigeo, aicompute, aihealth, aiecon, aichat, aiall.\n";
        return false;
    }
    if (norm == "aiall") {
        for (const auto& m : list_knowledge_packs()) {
            enable_knowledge_pack(m.name, deep);
        }
        return true;
    }
    for (auto& existing : enabled_packs_) {
        if (existing.name == norm) {
            if (deep) existing.deep = true;
            return true;
        }
    }
    enabled_packs_.push_back({norm, deep});
    return true;
}

bool LityxNeuralEngine::train_on_dataset(const std::string& dataset_path, const std::string& out_lai_path) {
    std::string resolved_out = out_lai_path;
    if (resolved_out.empty()) {
        if (!dataset_path.empty()) {
            std::filesystem::path dp(dataset_path);
            resolved_out = (dp.parent_path() / (dp.stem().string() + ".lai")).string();
        }
        if (resolved_out.empty()) resolved_out = "model.lai";
    }

    hw_ = probe_hardware(resolved_out);
    std::string err;
    std::vector<TrainingExample> user_dataset;
    if (!dataset_path.empty()) {
        user_dataset = load_dataset(dataset_path, err);
        if (user_dataset.empty()) {
            std::cerr << "[Lityx AI] Error: " << err << "\n";
            return false;
        }
    } else if (enabled_packs_.empty()) {
        std::cerr << "[Lityx AI] Error: No dataset path or knowledge pack specified.\n";
        return false;
    }

    std::vector<TrainingExample> dataset;
    size_t user_pair_count = user_dataset.size();
    size_t pack_pair_count = 0;
    std::set<std::string> seen_prompts;

    for (const auto& ex : user_dataset) {
        std::string key = fold_turkish_ascii(trim_str(ex.prompt));
        if (!key.empty()) seen_prompts.insert(key);
        dataset.push_back(ex);
    }

    if (!enabled_packs_.empty()) {
        std::vector<std::pair<std::string, std::string>> pack_pairs;
        for (const auto& spec : enabled_packs_) {
            append_knowledge_pack_examples(spec.name, spec.deep, pack_pairs);
        }
        for (auto& kv : pack_pairs) {
            std::string key = fold_turkish_ascii(trim_str(kv.first));
            if (!key.empty() && seen_prompts.count(key) > 0) continue;
            if (!key.empty()) seen_prompts.insert(key);
            dataset.push_back(TrainingExample{std::move(kv.first), std::move(kv.second)});
            ++pack_pair_count;
        }
        // Keep user dataset responsive when mixed with large built-in deep packs
        if (user_pair_count > 0 && user_pair_count * 4 < pack_pair_count) {
            for (const auto& ex : user_dataset) {
                dataset.push_back(ex);
            }
        }
    }

    if (dataset.empty()) {
        std::cerr << "[Lityx AI] Error: Combined training dataset is empty.\n";
        return false;
    }

    std::error_code tec;
    std::filesystem::path ssd_ws_dir = std::filesystem::temp_directory_path(tec) / "lityx_ssd_cache";
    std::filesystem::create_directories(ssd_ws_dir, tec);

    size_t candidates_eval = 0, finalists_probed = 0;
    AutoHyperParams hp = select_optimal_hyperparams(
        dataset, dataset_path, ssd_ws_dir.string(), candidates_eval, finalists_probed);

    // SSD-backed BPE cache keyed by dataset path, enabled packs, size, row count, sample fingerprint, and target_vocab
    uint64_t ds_hash = 14695981039346656037ULL;
    ds_hash = fnv1a_update(ds_hash, dataset_path.data(), dataset_path.size());
    std::error_code fsec;
    uint64_t ds_size = dataset_path.empty() ? 0ULL : std::filesystem::file_size(dataset_path, fsec);
    uint64_t ds_rows = static_cast<uint64_t>(dataset.size());
    ds_hash = fnv1a_update(ds_hash, &ds_size, sizeof(ds_size));
    ds_hash = fnv1a_update(ds_hash, &ds_rows, sizeof(ds_rows));
    ds_hash = fnv1a_update(ds_hash, &hp.target_vocab, sizeof(hp.target_vocab));
    for (const auto& sp : enabled_packs_) {
        ds_hash = fnv1a_update(ds_hash, sp.name.data(), sp.name.size());
        uint8_t dflag = sp.deep ? 1U : 0U;
        ds_hash = fnv1a_update(ds_hash, &dflag, 1);
    }
    ds_hash = fnv1a_update(ds_hash, dataset[0].prompt.data(), std::min<size_t>(16, dataset[0].prompt.size()));
    ds_hash = fnv1a_update(ds_hash, dataset.back().response.data(), std::min<size_t>(16, dataset.back().response.size()));
    std::string bpe_cache_path = (ssd_ws_dir / ("bpe_" + std::to_string(ds_hash) + ".bin")).string();

    bool loaded_bpe_from_ssd = false;
    {
        std::ifstream bfs(bpe_cache_path, std::ios::binary);
        uint32_t magic = 0, vsz = 0, msz = 0;
        if (bfs && bfs.read(reinterpret_cast<char*>(&magic), 4) && magic == 0x42504533U &&
            bfs.read(reinterpret_cast<char*>(&vsz), 4) && bfs.read(reinterpret_cast<char*>(&msz), 4) &&
            vsz >= BpeTokenizer::BASE_VOCAB && vsz <= 32768 && msz <= vsz) {
            std::vector<std::string> vb(vsz);
            bool ok = true;
            for (uint32_t i = 0; i < vsz && ok; ++i) {
                uint16_t tl = 0;
                if (!bfs.read(reinterpret_cast<char*>(&tl), 2)) { ok = false; break; }
                vb[i].resize(tl);
                if (tl > 0 && !bfs.read(vb[i].data(), tl)) ok = false;
            }
            std::vector<BpeTokenizer::MergePair> mp(msz);
            for (uint32_t i = 0; i < msz && ok; ++i) {
                if (!bfs.read(reinterpret_cast<char*>(&mp[i].left), 4) ||
                    !bfs.read(reinterpret_cast<char*>(&mp[i].right), 4) ||
                    !bfs.read(reinterpret_cast<char*>(&mp[i].merged_id), 4)) ok = false;
            }
            if (ok) {
                tokenizer_.load_raw(std::move(vb), std::move(mp));
                loaded_bpe_from_ssd = true;
            }
        }
    }
    if (!loaded_bpe_from_ssd) {
        const size_t bpe_step = std::max<size_t>(1, dataset.size() / 16000);
        std::vector<std::string> corpus;
        corpus.reserve(std::min<size_t>(32000, dataset.size() * 2));
        for (size_t di = 0; di < dataset.size(); di += bpe_step) {
            corpus.push_back(dataset[di].prompt);
            corpus.push_back(dataset[di].response);
        }
        tokenizer_.train(corpus, hp.target_vocab);
        std::ofstream bfs(bpe_cache_path, std::ios::binary);
        if (bfs) {
            uint32_t magic = 0x42504533U;
            uint32_t vsz = static_cast<uint32_t>(tokenizer_.vocab_bytes().size());
            uint32_t msz = static_cast<uint32_t>(tokenizer_.merges().size());
            bfs.write(reinterpret_cast<const char*>(&magic), 4);
            bfs.write(reinterpret_cast<const char*>(&vsz), 4);
            bfs.write(reinterpret_cast<const char*>(&msz), 4);
            for (const auto& tok : tokenizer_.vocab_bytes()) {
                uint16_t tl = static_cast<uint16_t>(tok.size());
                bfs.write(reinterpret_cast<const char*>(&tl), 2);
                if (tl > 0) bfs.write(tok.data(), tl);
            }
            for (const auto& mp : tokenizer_.merges()) {
                bfs.write(reinterpret_cast<const char*>(&mp.left), 4);
                bfs.write(reinterpret_cast<const char*>(&mp.right), 4);
                bfs.write(reinterpret_cast<const char*>(&mp.merged_id), 4);
            }
        }
    }

    cfg_ = hp.cfg;
    cfg_.vocab_size = tokenizer_.vocab_size();
    init_weights_xavier(0x4C495459584149ULL ^ (static_cast<uint64_t>(dataset.size()) * 1315423911ULL));

    struct EncodedVariant {
        std::vector<uint32_t> tokens;
        size_t prompt_len = 0;
    };
    struct SampleGroup {
        std::vector<EncodedVariant> variants;
    };

    auto make_keyword_prompt = [](const std::string& p) -> std::string {
        std::string low = fold_turkish_ascii(p);
        std::istringstream iss(low);
        std::vector<std::string> kept;
        std::string w;
        while (iss >> w) {
            while (!w.empty() && (w.back() == '?' || w.back() == '!' || w.back() == '.' || w.back() == ',')) w.pop_back();
            if (w.empty()) continue;
            if (w == "nedir" || w == "nasil" || w == "neden" || w == "ne" || w == "ise" ||
                w == "yarar" || w == "midir" || w == "mi" || w == "mu" || w == "bir" ||
                w == "tur" || w == "hangi" || w == "onemlidir" || w == "onemi" || w == "soyle") {
                continue;
            }
            kept.push_back(w);
        }
        if (kept.empty()) return {};
        std::string out;
        for (size_t k = 0; k < kept.size(); ++k) {
            if (k > 0) out.push_back(' ');
            out += kept[k];
        }
        return out;
    };

    auto strip_punct = [](std::string s) {
        while (!s.empty() && (s.back() == '?' || s.back() == '!' || s.back() == '.')) s.pop_back();
        return trim_str(s);
    };

    const bool compact_mode = (dataset.size() > 2000);
    const size_t num_workers = std::max<size_t>(1, pool_ ? pool_->thread_count() : 1);

    std::vector<SampleGroup> samples;
    std::vector<uint32_t> csr_tokens;
    std::vector<uint32_t> csr_offsets;
    std::vector<uint16_t> csr_plens;
    std::vector<EncodedVariant> val_probes;
    val_probes.reserve(std::min<size_t>(24, dataset.size()));

    size_t num_sequences = 0;
    size_t tokens_per_epoch = 0;

    if (!compact_mode) {
        std::vector<SampleGroup> raw_samples(dataset.size());
        pool_->parallel_for_indexed(dataset.size(), [&](size_t /*wid*/, size_t b, size_t e) {
            std::unordered_map<std::string, std::vector<uint32_t>> chunk_cache;
            chunk_cache.reserve(2048);
            for (size_t di = b; di < e; ++di) {
                const auto& ex = dataset[di];
                SampleGroup sg;
                auto push_variant = [&](const std::string& p_text) {
                    if (p_text.empty()) return;
                    EncodedVariant ev;
                    ev.tokens = tokenizer_.encode_chat_sample(p_text, ex.response, ev.prompt_len, &chunk_cache, system_prompt_);
                    if (ev.tokens.size() >= 3) sg.variants.push_back(std::move(ev));
                };
                push_variant(ex.prompt);
                std::string low_p = strip_punct(to_lower_utf8(ex.prompt));
                if (low_p != ex.prompt) push_variant(low_p);
                std::string asc_p = strip_punct(fold_turkish_ascii(ex.prompt));
                if (asc_p != ex.prompt && asc_p != low_p) push_variant(asc_p);
                std::string kw_p = make_keyword_prompt(ex.prompt);
                if (!kw_p.empty() && kw_p != asc_p && kw_p != low_p) push_variant(kw_p);
                raw_samples[di] = std::move(sg);
            }
        });
        samples.reserve(dataset.size());
        for (auto& sg : raw_samples) {
            if (!sg.variants.empty()) {
                tokens_per_epoch += sg.variants.front().tokens.size();
                samples.push_back(std::move(sg));
            }
        }
        num_sequences = samples.size();
    } else {
        struct WorkerTokBuf {
            std::vector<uint32_t> flat;
            std::vector<uint32_t> lens;
            std::vector<uint16_t> plens;
        };
        std::vector<WorkerTokBuf> wtoks(num_workers);
        const size_t est_per_worker = (dataset.size() / num_workers) + 16;
        for (auto& wb : wtoks) {
            wb.flat.reserve(est_per_worker * 48);
            wb.lens.reserve(est_per_worker);
            wb.plens.reserve(est_per_worker);
        }
        pool_->parallel_for_indexed(dataset.size(), [&](size_t wid, size_t b, size_t e) {
            std::unordered_map<std::string, std::vector<uint32_t>> chunk_cache;
            chunk_cache.reserve(8192);
            auto& wb = wtoks[wid];
            for (size_t di = b; di < e; ++di) {
                const auto& ex = dataset[di];
                size_t plen = 0;
                auto toks = tokenizer_.encode_chat_sample(ex.prompt, ex.response, plen, &chunk_cache, system_prompt_);
                if (toks.size() > cfg_.max_seq_len) toks.resize(cfg_.max_seq_len);
                if (toks.size() < 3) continue;
                if (plen >= toks.size()) plen = toks.size() - 2;
                wb.flat.insert(wb.flat.end(), toks.begin(), toks.end());
                wb.lens.push_back(static_cast<uint32_t>(toks.size()));
                wb.plens.push_back(static_cast<uint16_t>(plen));
            }
        });

        size_t total_toks = 0;
        size_t total_seqs = 0;
        for (const auto& wb : wtoks) {
            total_toks += wb.flat.size();
            total_seqs += wb.lens.size();
        }
        csr_tokens.reserve(total_toks);
        csr_offsets.reserve(total_seqs + 1);
        csr_plens.reserve(total_seqs);
        csr_offsets.push_back(0);
        for (auto& wb : wtoks) {
            csr_tokens.insert(csr_tokens.end(), wb.flat.begin(), wb.flat.end());
            for (size_t i = 0; i < wb.lens.size(); ++i) {
                csr_offsets.push_back(csr_offsets.back() + wb.lens[i]);
                csr_plens.push_back(wb.plens[i]);
            }
            std::vector<uint32_t>().swap(wb.flat);
            std::vector<uint32_t>().swap(wb.lens);
            std::vector<uint16_t>().swap(wb.plens);
        }
        num_sequences = csr_plens.size();
        tokens_per_epoch = total_toks;
    }

    // Populate generalization validation probes using ASCII-folded / keyword-perturbed unseen prompts
    const size_t max_val = compact_mode ? 24 : 12;
    const size_t val_stride = std::max<size_t>(1, dataset.size() / max_val);
    for (size_t di = 0; di < dataset.size() && val_probes.size() < max_val; di += val_stride) {
        const auto& ex = dataset[di];
        std::string probe_p = (val_probes.size() % 2 == 0) ? strip_punct(fold_turkish_ascii(ex.prompt))
                                                           : make_keyword_prompt(ex.prompt);
        if (probe_p.empty()) probe_p = strip_punct(fold_turkish_ascii(ex.prompt));
        EncodedVariant vp;
        vp.tokens = tokenizer_.encode_chat_sample(probe_p.empty() ? ex.prompt : probe_p, ex.response, vp.prompt_len, nullptr, system_prompt_);
        if (vp.tokens.size() >= 3) val_probes.push_back(std::move(vp));
    }

    if (num_sequences == 0) {
        std::cerr << "[Lityx AI] Error: Failed to tokenize any training samples.\n";
        return false;
    }

    const uint32_t epochs = hp.epochs;
    const uint32_t batch_size = hp.batch_size;
    const float peak_lr = hp.peak_lr;
    const uint64_t params = compute_param_count();
    const uint64_t est_bytes = params * (precision_ == ModelPrecision::F16 ? 2ULL : 4ULL) + 8192ULL;
    created_unix_sec_ = static_cast<uint64_t>(
        std::chrono::duration_cast<std::chrono::seconds>(
            std::chrono::system_clock::now().time_since_epoch()).count());

    const std::string& effective_out_lai = resolved_out;
    const uint64_t ram_budget_bytes = (hw_.ram_free_mb > 0 ? hw_.ram_free_mb : 2048ULL) * 1024ULL * 1024ULL;
    const bool use_ssd_ckpt_spill = (params > 15000000ULL) || (est_bytes * 6ULL > ram_budget_bytes);
    const std::string ssd_ckpt_path = effective_out_lai + ".ckpt.tmp";

    std::cout << "=================================================================\n";
    std::cout << " Lityx Neural AI Engine v2.4 — High-Speed Generalized Trainer\n";
    std::cout << "=================================================================\n";
    std::cout << " Model Name   : " << name_ << " (preset: " << preset_
              << ", format: .lai v2, precision: " << (precision_ == ModelPrecision::F16 ? "f16" : "f32") << ")\n";
    std::cout << " Dataset      : " << (dataset_path.empty() ? "(built-in knowledge packs)" : dataset_path)
              << " (" << dataset.size() << " pairs";
    if (pack_pair_count > 0) {
        std::cout << ": " << user_pair_count << " user + " << pack_pair_count << " pack";
    }
    std::cout << ", " << num_sequences << (compact_mode ? " compact-CSR seqs, " : " sequences, ")
              << tokens_per_epoch << " tok/epoch)\n";
    if (!enabled_packs_.empty()) {
        std::cout << " Knowledge    : ";
        for (size_t pi = 0; pi < enabled_packs_.size(); ++pi) {
            if (pi > 0) std::cout << ", ";
            std::cout << "std:" << enabled_packs_[pi].name << (enabled_packs_[pi].deep ? "[deep]" : "");
        }
        std::cout << "\n";
    }
    std::cout << " Output File  : " << effective_out_lai << " (est. ~" << format_bytes(est_bytes) << ")\n";
    std::cout << " Architecture : " << cfg_.n_layers << "L | d=" << cfg_.d_model
              << " | heads=" << cfg_.n_heads << " | ff=" << cfg_.d_ff
              << " | vocab=" << cfg_.vocab_size << " | params=" << params << "\n";
    std::cout << " CPU / Cores  : " << hw_.cpu_brand << " (" << hw_.cpu_physical_cores << "C / "
              << hw_.cpu_threads << "T"
              << (hw_.cpu_ghz > 0.1 ? ([&]() { std::ostringstream gs; gs << " @ " << std::fixed << std::setprecision(2) << hw_.cpu_ghz << " GHz"; return gs.str(); }()) : "")
              << ")" << (hw_.avx2_supported ? (hw_.fma_supported ? " [AVX2+FMA]" : " [AVX2]") : (hw_.neon_supported ? " [NEON]" : "")) << "\n";
    std::cout << " Engine Math  : " << hw_.blas_backend << "\n";
    std::cout << " RAM & SSD    : RAM " << std::fixed << std::setprecision(1)
              << (static_cast<double>(hw_.ram_free_mb) / 1024.0) << "/" << (static_cast<double>(hw_.ram_total_mb) / 1024.0) << " GB | "
              << hw_.storage_type << " " << hw_.storage_free_gb << " GB free"
              << (loaded_bpe_from_ssd ? " [SSD-Cache Hit]" : " [SSD-Cache Active]")
              << (use_ssd_ckpt_spill ? " [SSD-Ckpt]" : " [RAM-Fast]") << "\n";
    std::cout << " Auto-Search  : " << candidates_eval << " candidates -> probed Top " << finalists_probed
              << " (parallel) -> Selected [" << hp.tag << "]\n";
    std::cout << " Anti-Mem Plan: " << epochs << " max epochs | batch=" << batch_size
              << " | lr=" << std::scientific << std::setprecision(2) << peak_lr << std::defaultfloat
              << " | drop=" << std::fixed << std::setprecision(2) << hp.dropout
              << " | wd=" << hp.weight_decay << " | ls=" << hp.label_smoothing << "\n";
    std::cout << "-----------------------------------------------------------------\n";
    std::cout.flush();

    // Master gradients & AdamW moments
    std::vector<float> d_tok_emb(tok_emb_.size(), 0.0f);
    std::vector<float> d_rms_final(rms_final_.size(), 0.0f);
    std::vector<LayerGrads> d_layers(cfg_.n_layers);

    std::vector<float> m_tok(tok_emb_.size(), 0.0f), v_tok(tok_emb_.size(), 0.0f);
    std::vector<float> m_rms_f(rms_final_.size(), 0.0f), v_rms_f(rms_final_.size(), 0.0f);
    std::vector<LayerWeights> m_layers(cfg_.n_layers), v_layers(cfg_.n_layers);

    for (size_t l = 0; l < cfg_.n_layers; ++l) {
        const auto& lw = layers_[l];
        auto init_grad = [&](LayerGrads& g) {
            g.rms_att.assign(lw.rms_att.size(), 0.0f); g.wq.assign(lw.wq.size(), 0.0f);
            g.wk.assign(lw.wk.size(), 0.0f); g.wv.assign(lw.wv.size(), 0.0f);
            g.wo.assign(lw.wo.size(), 0.0f); g.rms_ffn.assign(lw.rms_ffn.size(), 0.0f);
            g.w_gate.assign(lw.w_gate.size(), 0.0f); g.w_up.assign(lw.w_up.size(), 0.0f);
            g.w_down.assign(lw.w_down.size(), 0.0f);
        };
        init_grad(d_layers[l]);

        auto init_moment = [&](LayerWeights& mw) {
            mw.rms_att.assign(lw.rms_att.size(), 0.0f); mw.wq.assign(lw.wq.size(), 0.0f);
            mw.wk.assign(lw.wk.size(), 0.0f); mw.wv.assign(lw.wv.size(), 0.0f);
            mw.wo.assign(lw.wo.size(), 0.0f); mw.rms_ffn.assign(lw.rms_ffn.size(), 0.0f);
            mw.w_gate.assign(lw.w_gate.size(), 0.0f); mw.w_up.assign(lw.w_up.size(), 0.0f);
            mw.w_down.assign(lw.w_down.size(), 0.0f);
        };
        init_moment(m_layers[l]);
        init_moment(v_layers[l]);
    }

    // Worker-indexed gradient states + zero-allocation SeqWorkspaces
    struct WorkerTrainState {
        std::vector<float> d_tok;
        std::vector<float> d_rms_f;
        std::vector<LayerGrads> d_l;
        SeqWorkspace ws;
        std::vector<uint32_t> scratch_tokens;
        double loss = 0.0;
        size_t count = 0;
        uint64_t tokens_done = 0;
    };
    std::vector<WorkerTrainState> wstates(num_workers);
    for (auto& ws_state : wstates) {
        ws_state.d_tok.assign(tok_emb_.size(), 0.0f);
        ws_state.d_rms_f.assign(rms_final_.size(), 0.0f);
        ws_state.d_l.resize(cfg_.n_layers);
        for (size_t l = 0; l < cfg_.n_layers; ++l) {
            const auto& lw = layers_[l];
            ws_state.d_l[l].rms_att.assign(lw.rms_att.size(), 0.0f);
            ws_state.d_l[l].wq.assign(lw.wq.size(), 0.0f);
            ws_state.d_l[l].wk.assign(lw.wk.size(), 0.0f);
            ws_state.d_l[l].wv.assign(lw.wv.size(), 0.0f);
            ws_state.d_l[l].wo.assign(lw.wo.size(), 0.0f);
            ws_state.d_l[l].rms_ffn.assign(lw.rms_ffn.size(), 0.0f);
            ws_state.d_l[l].w_gate.assign(lw.w_gate.size(), 0.0f);
            ws_state.d_l[l].w_up.assign(lw.w_up.size(), 0.0f);
            ws_state.d_l[l].w_down.assign(lw.w_down.size(), 0.0f);
        }
    }

    struct TensorRef {
        std::vector<float>* w;
        std::vector<float>* g;
        std::vector<float>* m;
        std::vector<float>* v;
        float wd;
    };
    std::vector<TensorRef> trefs;
    trefs.reserve(2 + cfg_.n_layers * 9);
    trefs.push_back({&tok_emb_, &d_tok_emb, &m_tok, &v_tok, 0.0f});
    trefs.push_back({&rms_final_, &d_rms_final, &m_rms_f, &v_rms_f, 0.0f});
    for (size_t l = 0; l < cfg_.n_layers; ++l) {
        auto& lw = layers_[l]; auto& gl = d_layers[l];
        auto& ml = m_layers[l]; auto& vl = v_layers[l];
        trefs.push_back({&lw.rms_att, &gl.rms_att, &ml.rms_att, &vl.rms_att, 0.0f});
        trefs.push_back({&lw.wq, &gl.wq, &ml.wq, &vl.wq, hp.weight_decay});
        trefs.push_back({&lw.wk, &gl.wk, &ml.wk, &vl.wk, hp.weight_decay});
        trefs.push_back({&lw.wv, &gl.wv, &ml.wv, &vl.wv, hp.weight_decay});
        trefs.push_back({&lw.wo, &gl.wo, &ml.wo, &vl.wo, hp.weight_decay});
        trefs.push_back({&lw.rms_ffn, &gl.rms_ffn, &ml.rms_ffn, &vl.rms_ffn, 0.0f});
        trefs.push_back({&lw.w_gate, &gl.w_gate, &ml.w_gate, &vl.w_gate, hp.weight_decay});
        trefs.push_back({&lw.w_up, &gl.w_up, &ml.w_up, &vl.w_up, hp.weight_decay});
        trefs.push_back({&lw.w_down, &gl.w_down, &ml.w_down, &vl.w_down, hp.weight_decay});
    }

    auto get_worker_grad_ptr = [&](size_t wid, size_t tidx) -> const std::vector<float>& {
        auto& ws_st = wstates[wid];
        if (tidx == 0) return ws_st.d_tok;
        if (tidx == 1) return ws_st.d_rms_f;
        size_t rem = tidx - 2;
        size_t l = rem / 9;
        size_t k = rem % 9;
        const auto& gl = ws_st.d_l[l];
        switch (k) {
            case 0: return gl.rms_att; case 1: return gl.wq; case 2: return gl.wk;
            case 3: return gl.wv; case 4: return gl.wo; case 5: return gl.rms_ffn;
            case 6: return gl.w_gate; case 7: return gl.w_up; default: return gl.w_down;
        }
    };

    const size_t steps_per_epoch = (num_sequences + batch_size - 1) / batch_size;
    const uint64_t total_steps = std::max<uint64_t>(1, static_cast<uint64_t>(epochs) * steps_per_epoch);
    const uint64_t warmup_steps = std::max<uint64_t>(4, total_steps / 10);
    const float min_lr = peak_lr * 0.08f;
    const float beta1 = 0.9f;
    const float beta2 = 0.98f;
    const float eps = 1e-8f;

    double best_gen_loss = std::numeric_limits<double>::max();
    std::vector<float> best_tok_emb;
    std::vector<float> best_rms_final;
    std::vector<LayerWeights> best_layers;
    bool has_ssd_ckpt = false;

    // Exponential Moving Average (EMA) shadow weights for smoother generalization
    const bool use_ema = !use_ssd_ckpt_spill;
    std::vector<float> ema_tok_emb;
    std::vector<float> ema_rms_final;
    std::vector<LayerWeights> ema_layers;
    std::vector<std::vector<float>*> ema_ptrs;
    if (use_ema) {
        ema_tok_emb = tok_emb_;
        ema_rms_final = rms_final_;
        ema_layers = layers_;
        ema_ptrs.reserve(trefs.size());
        ema_ptrs.push_back(&ema_tok_emb);
        ema_ptrs.push_back(&ema_rms_final);
        for (size_t l = 0; l < cfg_.n_layers; ++l) {
            auto& el = ema_layers[l];
            ema_ptrs.push_back(&el.rms_att);
            ema_ptrs.push_back(&el.wq);
            ema_ptrs.push_back(&el.wk);
            ema_ptrs.push_back(&el.wv);
            ema_ptrs.push_back(&el.wo);
            ema_ptrs.push_back(&el.rms_ffn);
            ema_ptrs.push_back(&el.w_gate);
            ema_ptrs.push_back(&el.w_up);
            ema_ptrs.push_back(&el.w_down);
        }
    }

    std::vector<size_t> order(num_sequences);
    std::iota(order.begin(), order.end(), 0);
    std::mt19937_64 shuffle_rng(20261208ULL);

    auto t_start = std::chrono::steady_clock::now();
    auto last_print = t_start;
    uint64_t step = 0;
    uint64_t total_tokens_trained = 0;
    double last_epoch_loss = 0.0;
    double last_gen_loss = 0.0;
    uint32_t actual_epochs = 0;
    uint32_t eval_interval = std::max<uint32_t>(compact_mode ? 1U : 2U, epochs / 18);
    uint32_t no_improve_evals = 0;
    bool early_stopped = false;

    auto eval_validation = [&]() -> double {
        if (val_probes.empty()) return last_epoch_loss;
        std::vector<double> worker_vloss(num_workers, 0.0);
        pool_->parallel_for_indexed(val_probes.size(), [&](size_t wid, size_t vb, size_t ve) {
            auto& ws_st = wstates[wid];
            for (size_t vi = vb; vi < ve; ++vi) {
                worker_vloss[wid] += eval_loss_seq(
                    val_probes[vi].tokens, val_probes[vi].prompt_len,
                    ws_st.ws, hp.label_smoothing, false);
            }
        });
        double vsum = 0.0;
        for (double vl : worker_vloss) vsum += vl;
        return vsum / static_cast<double>(val_probes.size());
    };

    auto eval_raw_and_ema_checkpoint = [&](bool count_patience) {
        double raw_val = eval_validation();
        double chosen_val = raw_val;
        bool ema_won = false;
        if (use_ema) {
            std::swap(tok_emb_, ema_tok_emb);
            std::swap(rms_final_, ema_rms_final);
            std::swap(layers_, ema_layers);
            double ema_val = eval_validation();
            if (std::isfinite(ema_val) && (!std::isfinite(raw_val) || ema_val <= raw_val)) {
                chosen_val = ema_val;
                ema_won = true;
            }
            if (std::isfinite(chosen_val) && chosen_val + 0.0015 < best_gen_loss) {
                best_gen_loss = chosen_val;
                if (count_patience) no_improve_evals = 0;
                if (ema_won) {
                    best_tok_emb = tok_emb_;
                    best_rms_final = rms_final_;
                    best_layers = layers_;
                } else {
                    best_tok_emb = ema_tok_emb;
                    best_rms_final = ema_rms_final;
                    best_layers = ema_layers;
                }
            } else if (count_patience && actual_epochs >= std::max<uint32_t>(compact_mode ? 2 : 12, epochs / 3)) {
                ++no_improve_evals;
            }
            std::swap(tok_emb_, ema_tok_emb);
            std::swap(rms_final_, ema_rms_final);
            std::swap(layers_, ema_layers);
        } else {
            if (std::isfinite(raw_val) && raw_val + 0.0015 < best_gen_loss) {
                best_gen_loss = raw_val;
                if (count_patience) no_improve_evals = 0;
                if (use_ssd_ckpt_spill) {
                    has_ssd_ckpt = save_lai(ssd_ckpt_path);
                } else {
                    best_tok_emb = tok_emb_;
                    best_rms_final = rms_final_;
                    best_layers = layers_;
                }
            } else if (count_patience && actual_epochs >= std::max<uint32_t>(compact_mode ? 2 : 12, epochs / 3)) {
                ++no_improve_evals;
            }
        }
        last_gen_loss = chosen_val;
    };

    for (uint32_t ep = 1; ep <= epochs; ++ep) {
        actual_epochs = ep;
        std::shuffle(order.begin(), order.end(), shuffle_rng);
        double epoch_loss = 0.0;
        size_t epoch_count = 0;

        for (size_t b_start = 0; b_start < order.size(); b_start += batch_size) {
            size_t b_end = std::min(order.size(), b_start + batch_size);
            size_t cur_bs = b_end - b_start;

            for (auto& ws_st : wstates) {
                ws_st.loss = 0.0;
                ws_st.count = 0;
                ws_st.tokens_done = 0;
                std::memset(ws_st.d_tok.data(), 0, ws_st.d_tok.size() * sizeof(float));
                std::memset(ws_st.d_rms_f.data(), 0, ws_st.d_rms_f.size() * sizeof(float));
                for (auto& g : ws_st.d_l) {
                    std::memset(g.rms_att.data(), 0, g.rms_att.size() * sizeof(float));
                    std::memset(g.wq.data(), 0, g.wq.size() * sizeof(float));
                    std::memset(g.wk.data(), 0, g.wk.size() * sizeof(float));
                    std::memset(g.wv.data(), 0, g.wv.size() * sizeof(float));
                    std::memset(g.wo.data(), 0, g.wo.size() * sizeof(float));
                    std::memset(g.rms_ffn.data(), 0, g.rms_ffn.size() * sizeof(float));
                    std::memset(g.w_gate.data(), 0, g.w_gate.size() * sizeof(float));
                    std::memset(g.w_up.data(), 0, g.w_up.size() * sizeof(float));
                    std::memset(g.w_down.data(), 0, g.w_down.size() * sizeof(float));
                }
            }

            pool_->parallel_for_indexed(cur_bs, [&](size_t wid, size_t s_begin, size_t s_end) {
                auto& ws_st = wstates[wid];
                for (size_t local_i = s_begin; local_i < s_end; ++local_i) {
                    const size_t row_idx = order[b_start + local_i];
                    uint64_t seed = (static_cast<uint64_t>(ep) * 1000003ULL) ^
                                    (static_cast<uint64_t>(b_start + local_i) * 911382323ULL);
                    const std::vector<uint32_t>* tok_ptr = nullptr;
                    size_t plen = 0;
                    if (!compact_mode) {
                        const auto& sg = samples[row_idx];
                        size_t v_idx = 0;
                        if (sg.variants.size() > 1) {
                            uint64_t v_rng = seed ^ 0x9E3779B97F4A7C15ULL;
                            uint64_t vr = xorshift64(v_rng);
                            if ((vr % 100ULL) >= 35ULL) {
                                v_idx = 1 + (static_cast<size_t>(vr >> 8) % (sg.variants.size() - 1));
                            }
                        }
                        const auto& samp = sg.variants[v_idx];
                        plen = samp.prompt_len;
                        tok_ptr = &samp.tokens;
                        if (hp.prompt_drop > 0.001f && plen > 4 && ((seed & 1ULL) == 0)) {
                            ws_st.scratch_tokens = samp.tokens;
                            tok_ptr = &ws_st.scratch_tokens;
                        }
                    } else {
                        const uint32_t off_b = csr_offsets[row_idx];
                        const uint32_t off_e = csr_offsets[row_idx + 1];
                        ws_st.scratch_tokens.assign(csr_tokens.begin() + off_b, csr_tokens.begin() + off_e);
                        plen = csr_plens[row_idx];
                        tok_ptr = &ws_st.scratch_tokens;
                    }

                    if (tok_ptr == &ws_st.scratch_tokens && hp.prompt_drop > 0.001f && plen > 4 && ((seed & 1ULL) == 0)) {
                        uint64_t m_rng = seed ^ 0x5555555555555555ULL;
                        uint64_t mask_thresh = static_cast<uint64_t>(hp.prompt_drop * static_cast<double>(0xFFFFFFFFU));
                        for (size_t pi = 2; pi + 1 < plen; ++pi) {
                            if ((xorshift64(m_rng) & 0xFFFFFFFFU) < mask_thresh) {
                                ws_st.scratch_tokens[pi] = BpeTokenizer::TOK_SEP;
                            }
                        }
                    }
                    ws_st.tokens_done += std::min<size_t>(tok_ptr->size(), cfg_.max_seq_len);
                    ws_st.loss += forward_backward_seq(
                        *tok_ptr, plen, ws_st.ws,
                        ws_st.d_tok, ws_st.d_l, ws_st.d_rms_f,
                        hp.label_smoothing, hp.dropout, seed, false);
                    ++ws_st.count;
                }
            });

            for (const auto& ws_st : wstates) {
                epoch_loss += ws_st.loss;
                epoch_count += ws_st.count;
                total_tokens_trained += ws_st.tokens_done;
            }

            // Multi-threaded AVX2+FMA gradient reduction + scaling + per-tensor norm_sq
            const float inv_bs = 1.0f / static_cast<float>(cur_bs);
            std::vector<double> t_norms(trefs.size(), 0.0);
            pool_->parallel_for(trefs.size(), [&](size_t ti_b, size_t ti_e) {
                for (size_t ti = ti_b; ti < ti_e; ++ti) {
                    auto& dst = *trefs[ti].g;
                    const size_t n = dst.size();
                    float* dptr = dst.data();
                    std::memset(dptr, 0, n * sizeof(float));
                    for (size_t wid = 0; wid < num_workers; ++wid) {
                        if (wstates[wid].count == 0) continue;
                        const float* src = get_worker_grad_ptr(wid, ti).data();
                        size_t k = 0;
#if defined(__AVX2__)
                        for (; k + 7 < n; k += 8) {
                            _mm256_storeu_ps(dptr + k, _mm256_add_ps(_mm256_loadu_ps(dptr + k), _mm256_loadu_ps(src + k)));
                        }
#endif
                        for (; k < n; ++k) dptr[k] += src[k];
                    }
                    double nsq = 0.0;
                    size_t k = 0;
#if defined(__AVX2__)
                    __m256 vinv = _mm256_set1_ps(inv_bs);
                    __m256 vsq = _mm256_setzero_ps();
                    for (; k + 7 < n; k += 8) {
                        __m256 vx = _mm256_mul_ps(_mm256_loadu_ps(dptr + k), vinv);
                        _mm256_storeu_ps(dptr + k, vx);
                        vsq = fmadd256_ps(vx, vx, vsq);
                    }
                    nsq += static_cast<double>(hsum256_ps(vsq));
#endif
                    for (; k < n; ++k) {
                        float x = dptr[k] * inv_bs;
                        dptr[k] = x;
                        nsq += static_cast<double>(x) * static_cast<double>(x);
                    }
                    t_norms[ti] = nsq;
                }
            });

            double total_norm_sq = 0.0;
            for (double ns : t_norms) total_norm_sq += ns;
            float grad_norm = static_cast<float>(std::sqrt(total_norm_sq));
            float clip_scale = grad_norm > 1.0f ? (1.0f / grad_norm) : 1.0f;

            ++step;
            float lr = peak_lr;
            if (step < warmup_steps) {
                lr = peak_lr * (static_cast<float>(step) / static_cast<float>(warmup_steps));
            } else {
                double prog = static_cast<double>(step - warmup_steps) /
                              static_cast<double>(std::max<uint64_t>(1, total_steps - warmup_steps));
                prog = std::min(1.0, std::max(0.0, prog));
                lr = min_lr + 0.5f * (peak_lr - min_lr) * static_cast<float>(1.0 + std::cos(3.14159265358979323846 * prog));
            }
            float bc1 = 1.0f - std::pow(beta1, static_cast<float>(step));
            float bc2 = 1.0f - std::pow(beta2, static_cast<float>(step));
            const float inv_bc1 = 1.0f / std::max(1e-7f, bc1);
            const float inv_bc2 = 1.0f / std::max(1e-7f, bc2);
            const float one_m_b1 = 1.0f - beta1;
            const float one_m_b2 = 1.0f - beta2;

            // Multi-threaded AVX2+FMA AdamW update across tensors (+ EMA shadow weights)
            const float ema_decay = std::min(0.995f, (1.0f + static_cast<float>(step)) / (10.0f + static_cast<float>(step)));
            const float one_m_ema = 1.0f - ema_decay;
            pool_->parallel_for(trefs.size(), [&](size_t ti_b, size_t ti_e) {
                for (size_t ti = ti_b; ti < ti_e; ++ti) {
                    float* w = trefs[ti].w->data();
                    const float* g = trefs[ti].g->data();
                    float* m = trefs[ti].m->data();
                    float* v = trefs[ti].v->data();
                    float* ema_w = use_ema ? ema_ptrs[ti]->data() : nullptr;
                    const float wd = trefs[ti].wd;
                    const size_t n = trefs[ti].w->size();
                    const float wd_scale = 1.0f - lr * wd;
                    size_t i = 0;
#if defined(__AVX2__)
                    const __m256 vclip = _mm256_set1_ps(clip_scale);
                    const __m256 vb1 = _mm256_set1_ps(beta1);
                    const __m256 v1mb1 = _mm256_set1_ps(one_m_b1);
                    const __m256 vb2 = _mm256_set1_ps(beta2);
                    const __m256 v1mb2 = _mm256_set1_ps(one_m_b2);
                    const __m256 vibc1 = _mm256_set1_ps(inv_bc1);
                    const __m256 vibc2 = _mm256_set1_ps(inv_bc2);
                    const __m256 vlr = _mm256_set1_ps(lr);
                    const __m256 veps = _mm256_set1_ps(eps);
                    const __m256 vwds = _mm256_set1_ps(wd_scale);
                    const __m256 vedec = _mm256_set1_ps(ema_decay);
                    const __m256 v1med = _mm256_set1_ps(one_m_ema);
                    for (; i + 7 < n; i += 8) {
                        __m256 gi = _mm256_mul_ps(_mm256_loadu_ps(g + i), vclip);
                        __m256 mi = fmadd256_ps(v1mb1, gi, _mm256_mul_ps(vb1, _mm256_loadu_ps(m + i)));
                        __m256 vi = fmadd256_ps(v1mb2, _mm256_mul_ps(gi, gi), _mm256_mul_ps(vb2, _mm256_loadu_ps(v + i)));
                        _mm256_storeu_ps(m + i, mi);
                        _mm256_storeu_ps(v + i, vi);
                        __m256 m_hat = _mm256_mul_ps(mi, vibc1);
                        __m256 v_hat = _mm256_mul_ps(vi, vibc2);
                        __m256 denom = _mm256_add_ps(_mm256_sqrt_ps(v_hat), veps);
                        __m256 wi = _mm256_loadu_ps(w + i);
                        if (wd > 0.0f) wi = _mm256_mul_ps(wi, vwds);
                        wi = _mm256_sub_ps(wi, _mm256_div_ps(_mm256_mul_ps(vlr, m_hat), denom));
                        _mm256_storeu_ps(w + i, wi);
                        if (ema_w) {
                            __m256 ew = _mm256_loadu_ps(ema_w + i);
                            ew = fmadd256_ps(v1med, wi, _mm256_mul_ps(vedec, ew));
                            _mm256_storeu_ps(ema_w + i, ew);
                        }
                    }
#endif
                    for (; i < n; ++i) {
                        float gi = g[i] * clip_scale;
                        float mi = beta1 * m[i] + one_m_b1 * gi;
                        float vi = beta2 * v[i] + one_m_b2 * gi * gi;
                        m[i] = mi;
                        v[i] = vi;
                        float m_hat = mi * inv_bc1;
                        float v_hat = vi * inv_bc2;
                        float wi = w[i];
                        if (wd > 0.0f) wi *= wd_scale;
                        wi -= lr * m_hat / (std::sqrt(v_hat) + eps);
                        w[i] = wi;
                        if (ema_w) {
                            ema_w[i] = ema_decay * ema_w[i] + one_m_ema * wi;
                        }
                    }
                }
            });

            // Intra-epoch progress & mid-epoch validation/checkpoint for large datasets
            const size_t step_in_ep = (b_start / batch_size) + 1;
            if (steps_per_epoch >= 16) {
                auto now = std::chrono::steady_clock::now();
                double since_print = std::chrono::duration<double>(now - last_print).count();
                bool mid_eval = (steps_per_epoch >= 400 && step_in_ep == steps_per_epoch / 2);
                if (mid_eval) {
                    last_epoch_loss = epoch_loss / static_cast<double>(std::max<size_t>(1, epoch_count));
                    eval_raw_and_ema_checkpoint(false);
                }
                if (since_print >= 0.55 || mid_eval) {
                    double cur_tr = epoch_loss / static_cast<double>(std::max<size_t>(1, epoch_count));
                    double cur_gen = last_gen_loss > 0.0 ? last_gen_loss : cur_tr;
                    double elapsed = std::chrono::duration<double>(now - t_start).count();
                    double progress = static_cast<double>(step) / static_cast<double>(total_steps);
                    double eta = (progress > 0.0) ? (elapsed / progress) * (1.0 - progress) : 0.0;
                    double ppl = std::exp(std::min(20.0, cur_gen));
                    double tok_per_sec = (elapsed > 1e-4) ? (static_cast<double>(total_tokens_trained) / elapsed) : 0.0;
                    int pct = static_cast<int>(std::llround(progress * 100.0));
                    std::cout << "  [" << std::setw(3) << pct << "%] Epoch " << std::setw(2) << ep << "/" << epochs
                              << " Step " << step_in_ep << "/" << steps_per_epoch
                              << " | Train: " << std::fixed << std::setprecision(4) << cur_tr
                              << " | Gen: " << cur_gen
                              << " | PPL: " << std::setprecision(2) << ppl
                              << " | " << std::setprecision(0) << tok_per_sec << " tok/s"
                              << " | Elapsed: " << format_duration(elapsed)
                              << " | ETA: ~" << format_duration(eta) << "\n";
                    std::cout.flush();
                    last_print = now;
                }
            }
        }

        last_epoch_loss = epoch_loss / static_cast<double>(std::max<size_t>(1, epoch_count));

        // Periodically evaluate generalization loss on unseen probes to stop memorization early
        bool do_eval = (ep == 1) || (ep == epochs) || (ep % eval_interval == 0);
        if (do_eval) {
            eval_raw_and_ema_checkpoint(true);

            // Early stopping: prevents rote memorization ("ne fazla ne az")
            double gen_gap = last_gen_loss - last_epoch_loss;
            if (ep >= std::max<uint32_t>(compact_mode ? 2 : 16, epochs / 3) &&
                ((no_improve_evals >= 3 && last_gen_loss < 0.35) ||
                 (gen_gap > 0.25 && no_improve_evals >= 2) ||
                 (last_gen_loss < 0.14 && last_epoch_loss < 0.18))) {
                early_stopped = true;
            }
        }

        auto now = std::chrono::steady_clock::now();
        double since_print = std::chrono::duration<double>(now - last_print).count();
        bool should_print = (ep == 1) || (ep == epochs) || early_stopped || do_eval || (since_print >= 0.45);
        if (should_print) {
            double elapsed = std::chrono::duration<double>(now - t_start).count();
            double progress = early_stopped ? 1.0 : (static_cast<double>(step) / static_cast<double>(total_steps));
            double eta = (progress > 0.0 && !early_stopped) ? (elapsed / progress) * (1.0 - progress) : 0.0;
            double ppl = std::exp(std::min(20.0, last_gen_loss > 0.0 ? last_gen_loss : last_epoch_loss));
            double tok_per_sec = (elapsed > 1e-4) ? (static_cast<double>(total_tokens_trained) / elapsed) : 0.0;
            int pct = static_cast<int>(std::llround(progress * 100.0));
            std::cout << "  [" << std::setw(3) << pct << "%] Epoch " << std::setw(3) << ep << "/" << epochs
                      << " | Train: " << std::fixed << std::setprecision(4) << last_epoch_loss
                      << " | Gen: " << last_gen_loss
                      << " | PPL: " << std::setprecision(2) << ppl
                      << " | " << std::setprecision(0) << tok_per_sec << " tok/s"
                      << " | Elapsed: " << format_duration(elapsed)
                      << " | ETA: ~" << format_duration(eta) << "\n";
            std::cout.flush();
            last_print = now;
        }
        if (early_stopped) break;
    }

    if (use_ssd_ckpt_spill && has_ssd_ckpt) {
        if (best_gen_loss < last_gen_loss) {
            load_lai(ssd_ckpt_path);
            last_gen_loss = best_gen_loss;
        }
        std::filesystem::remove(ssd_ckpt_path, tec);
    } else if (!use_ssd_ckpt_spill && !best_tok_emb.empty() && best_gen_loss <= last_gen_loss) {
        tok_emb_ = std::move(best_tok_emb);
        rms_final_ = std::move(best_rms_final);
        layers_ = std::move(best_layers);
        last_gen_loss = best_gen_loss;
    }

    auto t_end = std::chrono::steady_clock::now();
    metrics_.epochs_trained = actual_epochs;
    metrics_.steps_trained = step;
    metrics_.dataset_rows = dataset.size();
    metrics_.total_params = params;
    metrics_.final_loss = last_gen_loss > 0.0 ? last_gen_loss : last_epoch_loss;
    metrics_.elapsed_sec = std::chrono::duration<double>(t_end - t_start).count();

    if (!save_lai(effective_out_lai)) {
        std::cerr << "[Lityx AI] Error: Failed to save trained model to '" << effective_out_lai << "'.\n";
        return false;
    }

    uint64_t final_bytes = std::filesystem::file_size(effective_out_lai, fsec);
    std::cout << "-----------------------------------------------------------------\n";
    std::cout << " Training complete in " << format_duration(metrics_.elapsed_sec)
              << (early_stopped ? " [Early-Stopped: Optimal Generalization]" : "")
              << " | GenLoss: " << std::fixed << std::setprecision(4) << metrics_.final_loss
              << " (PPL: " << std::setprecision(2) << std::exp(std::min(20.0, metrics_.final_loss)) << ")\n";
    std::cout << " Saved native neural model -> " << effective_out_lai
              << " (" << format_bytes(final_bytes) << ")\n";
    std::cout << " Chat locally via: lx runai " << effective_out_lai << "\n";
    std::cout << "=================================================================\n";
    std::cout.flush();
    return true;
}

// ============================================================================
// Binary .lai Serialization v2 (Supports LAI1/LAI2 & Atomic Streaming I/O)
// ============================================================================
bool LityxNeuralEngine::save_lai(const std::string& out_lai_path) const {
    if (!weights_initialized_) return false;

    std::error_code ec;
    auto target_path = std::filesystem::path(out_lai_path);
    auto parent = target_path.parent_path();
    if (!parent.empty()) {
        std::filesystem::create_directories(parent, ec);
    }
    std::string tmp_path = out_lai_path + ".tmp";

    {
        BinWriter w(tmp_path);
        if (!w.ok()) return false;

        const char magic[4] = {'L', 'A', 'I', '2'};
        uint32_t version = 2;
        uint32_t flags = (precision_ == ModelPrecision::F16) ? 1U : 0U;

        w.write_raw(magic, 4);
        w.write_pod(version);
        w.write_pod(flags);
        w.write_str(name_);
        w.write_str(preset_);
        w.write_str(system_prompt_);
        w.write_pod(created_unix_sec_);

        // Default inference decoding config
        float def_temp = 0.25f;
        uint32_t def_topk = 16;
        float def_topp = 0.90f;
        float def_rep = 1.12f;
        w.write_pod(def_temp);
        w.write_pod(def_topk);
        w.write_pod(def_topp);
        w.write_pod(def_rep);

        // TransformerConfig
        w.write_pod(cfg_.vocab_size);
        w.write_pod(cfg_.d_model);
        w.write_pod(cfg_.n_layers);
        w.write_pod(cfg_.n_heads);
        w.write_pod(cfg_.d_ff);
        w.write_pod(cfg_.max_seq_len);
        w.write_pod(cfg_.rope_theta);
        w.write_pod(cfg_.norm_eps);

        // TrainMetrics
        w.write_pod(metrics_.epochs_trained);
        w.write_pod(metrics_.steps_trained);
        w.write_pod(metrics_.dataset_rows);
        w.write_pod(metrics_.total_params);
        w.write_pod(metrics_.final_loss);
        w.write_pod(metrics_.elapsed_sec);

        // Tokenizer vocabulary & merges
        const auto& vbytes = tokenizer_.vocab_bytes();
        const auto& merges = tokenizer_.merges();
        uint32_t vsz = static_cast<uint32_t>(vbytes.size());
        uint32_t msz = static_cast<uint32_t>(merges.size());
        w.write_pod(vsz);
        w.write_pod(msz);
        for (const auto& tok : vbytes) {
            uint16_t tlen = static_cast<uint16_t>(tok.size());
            w.write_pod(tlen);
            w.write_raw(tok.data(), tlen);
        }
        for (const auto& mp : merges) {
            w.write_pod(mp.left);
            w.write_pod(mp.right);
            w.write_pod(mp.merged_id);
        }

        // Weight tensors (streamed cleanly without duplicating multi-GB models)
        w.write_tensor(tok_emb_, precision_);
        w.write_tensor(rms_final_, precision_);
        for (const auto& lw : layers_) {
            w.write_tensor(lw.rms_att, precision_);
            w.write_tensor(lw.wq, precision_);
            w.write_tensor(lw.wk, precision_);
            w.write_tensor(lw.wv, precision_);
            w.write_tensor(lw.wo, precision_);
            w.write_tensor(lw.rms_ffn, precision_);
            w.write_tensor(lw.w_gate, precision_);
            w.write_tensor(lw.w_up, precision_);
            w.write_tensor(lw.w_down, precision_);
        }

        w.write_footer_checksum();
        if (!w.ok()) {
            std::filesystem::remove(tmp_path, ec);
            return false;
        }
    }

    std::filesystem::rename(tmp_path, target_path, ec);
    if (ec) {
        std::filesystem::remove(target_path, ec);
        ec.clear();
        std::filesystem::rename(tmp_path, target_path, ec);
        if (ec) {
            std::filesystem::remove(tmp_path, ec);
            return false;
        }
    }
    return true;
}

bool LityxNeuralEngine::load_lai(const std::string& lai_path, std::string* err_out) {
    auto fail = [&](const std::string& msg) {
        if (err_out) *err_out = msg;
        return false;
    };

    BinReader r(lai_path);
    if (!r.ok()) return fail("Cannot open file");

    char magic[4] = {};
    uint32_t version = 0;
    uint32_t flags = 0;
    if (!r.read_raw(magic, 4)) return fail("Failed to read .lai header");

    bool is_v1 = (std::memcmp(magic, "LAI1", 4) == 0);
    bool is_v2 = (std::memcmp(magic, "LAI2", 4) == 0);
    if (!is_v1 && !is_v2) return fail("Invalid .lai magic header (expected LAI1 or LAI2)");

    if (!r.read_pod(version)) return fail("Failed to read format version");
    if ((is_v1 && version != 1) || (is_v2 && version != 2)) {
        return fail("Unsupported .lai version");
    }
    format_version_ = version;

    if (!r.read_pod(flags)) return fail("Failed to read flags");
    precision_ = (flags & 1U) ? ModelPrecision::F16 : ModelPrecision::F32;

    if (!r.read_str(name_) || !r.read_str(preset_)) return fail("Failed to read model name/preset");

    if (is_v2) {
        float def_t = 0.25f, def_p = 0.90f, def_r = 1.12f;
        uint32_t def_k = 16;
        if (!r.read_str(system_prompt_) || !r.read_pod(created_unix_sec_) ||
            !r.read_pod(def_t) || !r.read_pod(def_k) || !r.read_pod(def_p) || !r.read_pod(def_r)) {
            return fail("Failed to read LAI2 metadata");
        }
    } else {
        system_prompt_.clear();
        created_unix_sec_ = 0;
    }

    if (!r.read_pod(cfg_.vocab_size) || !r.read_pod(cfg_.d_model) ||
        !r.read_pod(cfg_.n_layers) || !r.read_pod(cfg_.n_heads) ||
        !r.read_pod(cfg_.d_ff) || !r.read_pod(cfg_.max_seq_len) ||
        !r.read_pod(cfg_.rope_theta) || !r.read_pod(cfg_.norm_eps)) {
        return fail("Failed to read Transformer config");
    }

    if (cfg_.vocab_size < BpeTokenizer::BASE_VOCAB || cfg_.d_model == 0 ||
        cfg_.n_layers == 0 || cfg_.n_heads == 0 || (cfg_.d_model % cfg_.n_heads) != 0) {
        return fail("Corrupt Transformer hyperparameters in .lai");
    }

    if (!r.read_pod(metrics_.epochs_trained) || !r.read_pod(metrics_.steps_trained) ||
        !r.read_pod(metrics_.dataset_rows) || !r.read_pod(metrics_.total_params) ||
        !r.read_pod(metrics_.final_loss) || !r.read_pod(metrics_.elapsed_sec)) {
        return fail("Failed to read training metrics");
    }

    uint32_t vsz = 0, msz = 0;
    if (!r.read_pod(vsz) || !r.read_pod(msz) || vsz != cfg_.vocab_size) {
        return fail("Corrupt tokenizer table size");
    }
    std::vector<std::string> vbytes(vsz);
    for (uint32_t i = 0; i < vsz; ++i) {
        uint16_t tlen = 0;
        if (!r.read_pod(tlen)) return fail("Corrupt tokenizer entry length");
        vbytes[i].resize(tlen);
        if (!r.read_raw(vbytes[i].data(), tlen)) return fail("Corrupt tokenizer entry bytes");
    }
    std::vector<BpeTokenizer::MergePair> merges(msz);
    for (uint32_t i = 0; i < msz; ++i) {
        if (!r.read_pod(merges[i].left) || !r.read_pod(merges[i].right) || !r.read_pod(merges[i].merged_id)) {
            return fail("Corrupt BPE merge entry");
        }
        if (merges[i].left >= vsz || merges[i].right >= vsz || merges[i].merged_id >= vsz) {
            return fail("Out-of-range BPE merge token ID");
        }
    }
    tokenizer_.load_raw(std::move(vbytes), std::move(merges));

    allocate_weights();
    if (!r.read_tensor(tok_emb_, static_cast<size_t>(cfg_.vocab_size) * cfg_.d_model)) return fail("Corrupt embedding tensor");
    if (!r.read_tensor(rms_final_, cfg_.d_model)) return fail("Corrupt final norm tensor");
    for (auto& lw : layers_) {
        if (!r.read_tensor(lw.rms_att, cfg_.d_model) ||
            !r.read_tensor(lw.wq, static_cast<size_t>(cfg_.d_model) * cfg_.d_model) ||
            !r.read_tensor(lw.wk, static_cast<size_t>(cfg_.d_model) * cfg_.d_model) ||
            !r.read_tensor(lw.wv, static_cast<size_t>(cfg_.d_model) * cfg_.d_model) ||
            !r.read_tensor(lw.wo, static_cast<size_t>(cfg_.d_model) * cfg_.d_model) ||
            !r.read_tensor(lw.rms_ffn, cfg_.d_model) ||
            !r.read_tensor(lw.w_gate, static_cast<size_t>(cfg_.d_ff) * cfg_.d_model) ||
            !r.read_tensor(lw.w_up, static_cast<size_t>(cfg_.d_ff) * cfg_.d_model) ||
            !r.read_tensor(lw.w_down, static_cast<size_t>(cfg_.d_model) * cfg_.d_ff)) {
            return fail("Corrupt layer weight tensor");
        }
    }

    if (!r.verify_footer_checksum()) return fail("FNV-1a integrity checksum mismatch (file corrupted)");
    weights_initialized_ = true;
    return true;
}

// ============================================================================
// Autoregressive KV-Cache Inference (AVX2+FMA Vectorized + Prefix Cache + UTF-8 FSM)
// ============================================================================
void LityxNeuralEngine::init_kv_cache(KVCache& cache) const {
    cache.max_len = cfg_.max_seq_len;
    cache.d_model = cfg_.d_model;
    cache.cur_len = 0;
    cache.k.assign(cfg_.n_layers, std::vector<float>(static_cast<size_t>(cfg_.max_seq_len) * cfg_.d_model, 0.0f));
    cache.v.assign(cfg_.n_layers, std::vector<float>(static_cast<size_t>(cfg_.max_seq_len) * cfg_.d_model, 0.0f));
    cache.x.resize(cfg_.d_model);
    cache.xb.resize(cfg_.d_model);
    cache.q.resize(cfg_.d_model);
    cache.k_buf.resize(cfg_.d_model);
    cache.v_buf.resize(cfg_.d_model);
    cache.ctx.resize(cfg_.d_model);
    cache.attn_out.resize(cfg_.d_model);
    cache.gate.resize(cfg_.d_ff);
    cache.up.resize(cfg_.d_ff);
    cache.ffn_in.resize(cfg_.d_ff);
    cache.ffn_out.resize(cfg_.d_model);
    cache.scores.resize(cfg_.max_seq_len);
}

void LityxNeuralEngine::clone_kv_prefix(const KVCache& src, uint32_t prefix_len, KVCache& dst) const {
    if (dst.max_len != src.max_len || dst.d_model != src.d_model || dst.k.size() != src.k.size()) {
        init_kv_cache(dst);
    }
    const uint32_t copy_len = std::min(prefix_len, src.max_len);
    const size_t copy_elems = static_cast<size_t>(copy_len) * src.d_model;
    for (size_t l = 0; l < src.k.size(); ++l) {
        if (copy_elems > 0) {
            std::memcpy(dst.k[l].data(), src.k[l].data(), copy_elems * sizeof(float));
            std::memcpy(dst.v[l].data(), src.v[l].data(), copy_elems * sizeof(float));
        }
    }
    dst.cur_len = copy_len;
}

void LityxNeuralEngine::forward_step_kv(uint32_t token_id, uint32_t pos, KVCache& cache, std::vector<float>& logits_out) {
    const size_t D = cfg_.d_model;
    const size_t H = cfg_.n_heads;
    const size_t HD = D / H;
    const size_t HALF = HD / 2;
    const size_t F = cfg_.d_ff;
    const size_t V = cfg_.vocab_size;
    const float attn_scale = 1.0f / std::sqrt(static_cast<float>(HD));

    if (pos >= cache.max_len) return;
    uint32_t tid = token_id < V ? token_id : 0;

    auto& x = cache.x;
    auto& xb = cache.xb;
    auto& q = cache.q;
    auto& k = cache.k_buf;
    auto& v = cache.v_buf;
    auto& ctx = cache.ctx;
    auto& attn_out = cache.attn_out;
    auto& gate = cache.gate;
    auto& up = cache.up;
    auto& ffn_in = cache.ffn_in;
    auto& ffn_out = cache.ffn_out;
    auto& scores = cache.scores;

    std::memcpy(x.data(), tok_emb_.data() + static_cast<size_t>(tid) * D, D * sizeof(float));

    const float* cs = rope_cos_.data() + static_cast<size_t>(pos) * HALF;
    const float* sn = rope_sin_.data() + static_cast<size_t>(pos) * HALF;

    for (size_t l = 0; l < cfg_.n_layers; ++l) {
        const auto& lw = layers_[l];
        float inv1 = 1.0f;
        rmsnorm_fwd_row(x.data(), lw.rms_att.data(), xb.data(), D, cfg_.norm_eps, inv1);

        matmul_nt(xb.data(), lw.wq.data(), q.data(), 1, D, D, false, false);
        matmul_nt(xb.data(), lw.wk.data(), k.data(), 1, D, D, false, false);
        matmul_nt(xb.data(), lw.wv.data(), v.data(), 1, D, D, false, false);

        // RoPE
        for (size_t h = 0; h < H; ++h) {
            float* qh = q.data() + h * HD;
            float* kh = k.data() + h * HD;
            for (size_t i = 0; i < HALF; ++i) {
                float c = cs[i], s = sn[i];
                float q0 = qh[2 * i], q1 = qh[2 * i + 1];
                qh[2 * i] = q0 * c - q1 * s;
                qh[2 * i + 1] = q0 * s + q1 * c;
                float k0 = kh[2 * i], k1 = kh[2 * i + 1];
                kh[2 * i] = k0 * c - k1 * s;
                kh[2 * i + 1] = k0 * s + k1 * c;
            }
        }

        // Write K, V into KV cache
        std::memcpy(cache.k[l].data() + static_cast<size_t>(pos) * D, k.data(), D * sizeof(float));
        std::memcpy(cache.v[l].data() + static_cast<size_t>(pos) * D, v.data(), D * sizeof(float));

        // AVX2+FMA Causal attention over 0..pos
        std::memset(ctx.data(), 0, D * sizeof(float));
        for (size_t h = 0; h < H; ++h) {
            const float* qh = q.data() + h * HD;
            const float* kh_base = cache.k[l].data() + h * HD;
            const float* vh_base = cache.v[l].data() + h * HD;
            float max_s = -1e30f;
            for (uint32_t s = 0; s <= pos; ++s) {
                float sc = vec_dot_ps(qh, kh_base + static_cast<size_t>(s) * D, HD) * attn_scale;
                scores[s] = sc;
                if (sc > max_s) max_s = sc;
            }
            float sum_e = 0.0f;
            for (uint32_t s = 0; s <= pos; ++s) {
                float e = std::exp(scores[s] - max_s);
                scores[s] = e;
                sum_e += e;
            }
            float inv_s = 1.0f / (sum_e + 1e-12f);
            float* out_h = ctx.data() + h * HD;
            for (uint32_t s = 0; s <= pos; ++s) {
                float p = scores[s] * inv_s;
                vec_fmadd_scalar_ps(out_h, vh_base + static_cast<size_t>(s) * D, p, HD);
            }
        }

        matmul_nt(ctx.data(), lw.wo.data(), attn_out.data(), 1, D, D, false, false);
        size_t d = 0;
#if defined(__AVX2__)
        for (; d + 7 < D; d += 8) {
            _mm256_storeu_ps(x.data() + d, _mm256_add_ps(_mm256_loadu_ps(x.data() + d), _mm256_loadu_ps(attn_out.data() + d)));
        }
#endif
        for (; d < D; ++d) x[d] += attn_out[d];

        // RMSNorm2
        float inv2 = 1.0f;
        rmsnorm_fwd_row(x.data(), lw.rms_ffn.data(), xb.data(), D, cfg_.norm_eps, inv2);

        // SwiGLU FFN
        matmul_nt(xb.data(), lw.w_gate.data(), gate.data(), 1, F, D, false, false);
        matmul_nt(xb.data(), lw.w_up.data(), up.data(), 1, F, D, false, false);
        for (size_t i = 0; i < F; ++i) {
            float g = gate[i];
            float sig = 1.0f / (1.0f + std::exp(-std::max(-30.0f, std::min(30.0f, g))));
            ffn_in[i] = (g * sig) * up[i];
        }
        matmul_nt(ffn_in.data(), lw.w_down.data(), ffn_out.data(), 1, D, F, false, false);
        d = 0;
#if defined(__AVX2__)
        for (; d + 7 < D; d += 8) {
            _mm256_storeu_ps(x.data() + d, _mm256_add_ps(_mm256_loadu_ps(x.data() + d), _mm256_loadu_ps(ffn_out.data() + d)));
        }
#endif
        for (; d < D; ++d) x[d] += ffn_out[d];
    }

    // Final RMSNorm & logits
    float invf = 1.0f;
    rmsnorm_fwd_row(x.data(), rms_final_.data(), xb.data(), D, cfg_.norm_eps, invf);

    logits_out.resize(V);
    matmul_nt(xb.data(), tok_emb_.data(), logits_out.data(), 1, V, D, false, false);
    cache.cur_len = pos + 1;
}

uint32_t LityxNeuralEngine::sample_next_token_utf8(
    std::vector<float>& logits,
    const std::vector<uint32_t>& generated,
    int pending_utf8_cont,
    float temperature,
    uint32_t top_k,
    float top_p,
    float min_p,
    float repeat_penalty,
    uint64_t& rng_state,
    double* out_token_logp
) const {
    const size_t V = logits.size();
    if (V == 0) return BpeTokenizer::TOK_EOS;

    // 1. Suppress control tokens (and block EOS/USER mid-UTF-8 character so multi-byte Turkish chars finish cleanly)
    logits[BpeTokenizer::TOK_PAD] = -1e9f;
    logits[BpeTokenizer::TOK_BOS] = -1e9f;
    logits[BpeTokenizer::TOK_BOT] = -1e9f;
    logits[BpeTokenizer::TOK_SEP] = -1e9f;
    if (pending_utf8_cont > 0) {
        logits[BpeTokenizer::TOK_EOS] = -1e9f;
        logits[BpeTokenizer::TOK_USER] = -1e9f;
    }

    // 2. Enforce UTF-8 FSM validity at every token boundary (guarantees valid Turkish ı, ö, ü, ğ, ş, ç, İ, Ö, Ü, Ş, Ğ, Ç)
    int any_valid_count = 0;
    for (size_t v = 0; v < V; ++v) {
        uint32_t vid = static_cast<uint32_t>(v);
        if (vid == BpeTokenizer::TOK_EOS || vid == BpeTokenizer::TOK_USER) {
            if (pending_utf8_cont == 0) ++any_valid_count;
            continue;
        }
        if (vid < BpeTokenizer::NUM_SPECIAL) continue;
        int np = 0;
        if (!tokenizer_.token_valid_with_pending(vid, pending_utf8_cont, np)) {
            logits[v] = -1e9f;
        } else {
            ++any_valid_count;
        }
    }
    if (any_valid_count == 0 && pending_utf8_cont > 0) {
        // Fallback: allow valid UTF-8 continuation bytes in [0x80..0xBF]
        for (uint32_t b = 0x80U; b <= 0xBFU; ++b) {
            uint32_t vid = BpeTokenizer::BYTE_OFFSET + b;
            if (vid < V) logits[vid] = std::max(logits[vid], -50.0f);
        }
    }

    // 3. Unique-window repetition penalty — NEVER penalize raw non-ASCII bytes (>= 0x80) used in Turkish UTF-8 pairs!
    if (repeat_penalty > 1.0f && !generated.empty()) {
        const size_t win_start = generated.size() > 64 ? generated.size() - 64 : 0;
        std::vector<uint32_t> uniq(generated.begin() + static_cast<std::ptrdiff_t>(win_start), generated.end());
        std::sort(uniq.begin(), uniq.end());
        uniq.erase(std::unique(uniq.begin(), uniq.end()), uniq.end());
        for (uint32_t prev_id : uniq) {
            if (prev_id < V && prev_id >= BpeTokenizer::NUM_SPECIAL && !tokenizer_.is_raw_nonascii_byte(prev_id)) {
                if (logits[prev_id] > -1e8f) {
                    if (logits[prev_id] > 0.0f) logits[prev_id] /= repeat_penalty;
                    else logits[prev_id] *= repeat_penalty;
                }
            }
        }
    }

    // 4. 3-gram no-repeat blocking to prevent degenerated loops while preserving valid multi-byte UTF-8 continuation
    if (generated.size() >= 2 && pending_utf8_cont == 0) {
        const uint32_t a = generated[generated.size() - 2];
        const uint32_t b = generated[generated.size() - 1];
        for (size_t i = 0; i + 2 < generated.size(); ++i) {
            if (generated[i] == a && generated[i + 1] == b) {
                uint32_t banned = generated[i + 2];
                if (banned < V && banned >= BpeTokenizer::NUM_SPECIAL && !tokenizer_.is_raw_nonascii_byte(banned)) {
                    logits[banned] = -1e9f;
                }
            }
        }
    }

    // Compute calibrated log-Z over valid logits for confidence scoring
    float max_raw = *std::max_element(logits.begin(), logits.end());
    double log_z = static_cast<double>(max_raw);
    if (out_token_logp != nullptr) {
        double sum_exp_raw = 0.0;
        for (float lv : logits) {
            if (lv > -1e8f) sum_exp_raw += std::exp(static_cast<double>(lv - max_raw));
        }
        log_z = static_cast<double>(max_raw) + std::log(sum_exp_raw + 1e-12);
    }

    uint32_t next_id = BpeTokenizer::TOK_EOS;
    if (temperature <= 0.01f) {
        next_id = static_cast<uint32_t>(std::max_element(logits.begin(), logits.end()) - logits.begin());
    } else {
        std::vector<std::pair<float, uint32_t>> cand;
        cand.reserve(V);
        const float inv_t = 1.0f / temperature;
        for (size_t v = 0; v < V; ++v) {
            if (logits[v] > -1e8f) {
                cand.emplace_back(logits[v] * inv_t, static_cast<uint32_t>(v));
            }
        }
        if (cand.empty()) return BpeTokenizer::TOK_EOS;
        size_t k = std::min<size_t>(top_k > 0 ? top_k : cand.size(), cand.size());
        std::partial_sort(cand.begin(), cand.begin() + static_cast<std::ptrdiff_t>(k), cand.end(),
                          [](const auto& a, const auto& b) { return a.first > b.first; });
        cand.resize(k);

        float max_l = cand[0].first;
        float sum_e = 0.0f;
        for (auto& c : cand) {
            c.first = std::exp(c.first - max_l);
            sum_e += c.first;
        }
        for (auto& c : cand) c.first /= (sum_e + 1e-12f);

        // Min-P truncation relative to peak candidate probability
        const float p_max = cand[0].first;
        const float min_thresh = p_max * std::max(0.0f, std::min(0.5f, min_p));

        float cum = 0.0f;
        size_t cut = 0;
        for (size_t i = 0; i < cand.size(); ++i) {
            if (i > 0 && cand[i].first < min_thresh) break;
            cum += cand[i].first;
            cut = i + 1;
            if (cum >= top_p) break;
        }
        cand.resize(std::max<size_t>(1, cut));

        float renorm = 0.0f;
        for (const auto& c : cand) renorm += c.first;
        double u01 = static_cast<double>(xorshift64(rng_state) >> 11) * (1.0 / 9007199254740992.0);
        float r = static_cast<float>(u01) * renorm;
        float acc = 0.0f;
        next_id = cand.back().second;
        for (const auto& c : cand) {
            acc += c.first;
            if (r <= acc) {
                next_id = c.second;
                break;
            }
        }
    }

    if (out_token_logp != nullptr) {
        *out_token_logp = static_cast<double>(logits[next_id]) - log_z;
    }
    return next_id;
}

std::string LityxNeuralEngine::run_rollout_from_prefix(
    const KVCache& prefix_cache,
    const std::vector<float>& prefix_logits,
    uint32_t prefix_pos,
    KVCache& scratch_cache,
    uint32_t max_new_tokens,
    float temperature,
    uint32_t top_k,
    float top_p,
    float repeat_penalty,
    uint64_t seed_val,
    double& out_avg_logp,
    bool& out_clean_eos,
    const std::function<void(const std::string&)>& piece_cb
) {
    clone_kv_prefix(prefix_cache, prefix_pos, scratch_cache);
    std::vector<float> logits = prefix_logits;
    uint32_t pos = prefix_pos;

    std::vector<uint32_t> generated;
    uint64_t rng_state = seed_val ? seed_val : 0x9E3779B97F4A7C15ULL;
    std::string response;
    std::string utf8_buf;
    int pending_utf8 = 0;
    double sum_logp = 0.0;
    out_clean_eos = false;
    const uint32_t limit = (pos < cfg_.max_seq_len) ? std::min<uint32_t>(max_new_tokens, cfg_.max_seq_len - pos) : 0U;

    for (uint32_t step = 0; step < limit; ++step) {
        double tok_lp = 0.0;
        uint32_t next_id = sample_next_token_utf8(
            logits, generated, pending_utf8,
            temperature, top_k, top_p, 0.05f, repeat_penalty,
            rng_state, &tok_lp);

        if (next_id == BpeTokenizer::TOK_EOS || next_id == BpeTokenizer::TOK_USER) {
            out_clean_eos = true;
            break;
        }
        int next_pending = 0;
        if (!tokenizer_.token_valid_with_pending(next_id, pending_utf8, next_pending)) {
            next_pending = 0;
        }
        pending_utf8 = next_pending;

        sum_logp += tok_lp;
        generated.push_back(next_id);

        std::string piece = tokenizer_.decode_token(next_id);
        response += piece;
        if (piece_cb && !piece.empty()) {
            utf8_buf += piece;
            if (pending_utf8 == 0) {
                std::string clean_piece = sanitize_utf8(utf8_buf);
                if (!clean_piece.empty()) piece_cb(clean_piece);
                utf8_buf.clear();
            }
        }
        if (pos >= cfg_.max_seq_len) break;
        forward_step_kv(next_id, pos++, scratch_cache, logits);
    }

    if (piece_cb && !utf8_buf.empty()) {
        std::string clean_tail = sanitize_utf8(utf8_buf);
        if (!clean_tail.empty()) piece_cb(clean_tail);
    }
    out_avg_logp = generated.empty() ? -10.0 : (sum_logp / static_cast<double>(generated.size()));
    return trim_str(sanitize_utf8(response));
}

std::string LityxNeuralEngine::generate(
    const std::string& prompt,
    uint32_t max_new_tokens,
    float temperature,
    uint32_t top_k,
    float top_p,
    float repeat_penalty,
    const std::function<void(const std::string&)>& on_piece
) {
    if (!weights_initialized_) return {};

    auto prompt_ids = tokenizer_.encode_chat_prompt(prompt, system_prompt_);
    if (prompt_ids.size() >= cfg_.max_seq_len) {
        prompt_ids.resize(cfg_.max_seq_len - 1);
    }

    KVCache cache;
    init_kv_cache(cache);
    std::vector<float> logits;
    uint32_t pos = 0;
    for (uint32_t tid : prompt_ids) {
        forward_step_kv(tid, pos++, cache, logits);
    }

    KVCache scratch;
    double dummy_lp = 0.0;
    bool dummy_eos = false;
    uint64_t seed = static_cast<uint64_t>(
        std::chrono::high_resolution_clock::now().time_since_epoch().count());
    return run_rollout_from_prefix(
        cache, logits, pos, scratch,
        max_new_tokens, temperature, top_k, top_p, repeat_penalty,
        seed, dummy_lp, dummy_eos, on_piece);
}

std::string LityxNeuralEngine::generate_planned(
    const std::string& prompt,
    uint32_t max_new_tokens,
    float temperature,
    uint32_t top_k,
    float top_p,
    float repeat_penalty,
    const std::function<void(const std::string&)>& on_think,
    const std::function<void()>& on_stream_start,
    const std::function<void(const std::string&)>& on_piece
) {
    if (!weights_initialized_) return {};

    auto strip_p = [](std::string s) {
        s = trim_str(s);
        while (!s.empty() && (s.back() == '?' || s.back() == '!' || s.back() == '.')) {
            s.pop_back();
        }
        return trim_str(s);
    };
    auto extract_words = [](const std::string& s) {
        std::vector<std::string> out;
        std::string low = fold_turkish_ascii(s);
        std::string cur;
        for (unsigned char c : low) {
            if (std::isalnum(c)) cur.push_back(static_cast<char>(c));
            else if (!cur.empty()) { out.push_back(cur); cur.clear(); }
        }
        if (!cur.empty()) out.push_back(cur);
        return out;
    };
    auto is_filler_tr = [](const std::string& w) {
        return w == "nedir" || w == "nasil" || w == "neden" || w == "ne" || w == "ise" ||
               w == "yarar" || w == "midir" || w == "mi" || w == "mu" || w == "bir" ||
               w == "tur" || w == "hangi" || w == "onemlidir" || w == "onemi" || w == "soyle" ||
               w == "hakkinda" || w == "kisaca" || w == "bana" || w == "lutfen" || w == "ve" ||
               w == "ile" || w == "bu" || w == "su" || w == "o" || w == "kadar" || w == "nelerdir";
    };

    // Build genuine multi-perspective neural inputs for internal reasoning
    std::vector<std::string> perspectives;
    auto add_persp = [&](const std::string& cand) {
        std::string c = trim_str(cand);
        if (c.empty()) return;
        for (const auto& ex : perspectives) if (ex == c) return;
        perspectives.push_back(c);
    };

    add_persp(prompt);
    add_persp(strip_p(to_lower_utf8(prompt)));
    add_persp(strip_p(fold_turkish_ascii(prompt)));
    {
        auto words = extract_words(prompt);
        std::string core;
        for (const auto& w : words) {
            if (is_filler_tr(w)) continue;
            if (!core.empty()) core.push_back(' ');
            core += w;
        }
        add_persp(core);
        if (words.size() >= 2 && !words.front().empty() && !is_filler_tr(words.front())) {
            add_persp(words.front());
        }
    }
    if (perspectives.empty()) perspectives.push_back(prompt);

    const uint64_t params = compute_param_count();
    std::vector<float> rollout_temps;
    if (params < 2000000ULL) {
        rollout_temps = {0.02f, 0.10f, 0.18f, std::max(0.22f, temperature), 0.30f, 0.38f, 0.46f, 0.55f};
    } else if (params < 12000000ULL) {
        rollout_temps = {0.02f, 0.14f, std::max(0.22f, temperature), 0.34f};
    } else {
        rollout_temps = {0.02f, std::max(0.16f, temperature * 0.8f)};
    }

    struct ThoughtPlan {
        size_t persp_idx = 0;
        float temp = 0.02f;
        uint64_t rng_seed = 1;
        std::string text;
        double score = -1e9;
    };

    if (on_think) on_think("Baglam ve istem analiz ediliyor...");
    const uint64_t base_seed = static_cast<uint64_t>(
        std::chrono::high_resolution_clock::now().time_since_epoch().count());
    const auto prompt_words = extract_words(prompt);

    std::vector<ThoughtPlan> plans;
    plans.reserve(perspectives.size() * rollout_temps.size());
    std::vector<KVCache> prefix_caches(perspectives.size());
    std::vector<std::vector<float>> prefix_logits(perspectives.size());
    std::vector<uint32_t> prefix_positions(perspectives.size(), 0);
    KVCache rollout_scratch;
    init_kv_cache(rollout_scratch);
    SeqWorkspace ver_ws;

    for (size_t pi = 0; pi < perspectives.size(); ++pi) {
        if (on_think && pi == 1) on_think("Coklu sinir agi dusunce dallari olusturuluyor...");
        auto prompt_ids = tokenizer_.encode_chat_prompt(perspectives[pi], system_prompt_);
        if (prompt_ids.size() >= cfg_.max_seq_len) prompt_ids.resize(cfg_.max_seq_len - 1);
        init_kv_cache(prefix_caches[pi]);
        uint32_t ppos = 0;
        for (uint32_t tid : prompt_ids) {
            forward_step_kv(tid, ppos++, prefix_caches[pi], prefix_logits[pi]);
        }
        prefix_positions[pi] = ppos;

        for (size_t ti = 0; ti < rollout_temps.size(); ++ti) {
            uint64_t seed_v = base_seed ^ (static_cast<uint64_t>(pi + 1) * 1315423911ULL) ^
                              (static_cast<uint64_t>(ti + 1) * 2654435761ULL);
            double avg_lp = -10.0;
            bool clean_eos = false;
            std::string cand_text = run_rollout_from_prefix(
                prefix_caches[pi], prefix_logits[pi], prefix_positions[pi], rollout_scratch,
                max_new_tokens, rollout_temps[ti], top_k, top_p, repeat_penalty,
                seed_v, avg_lp, clean_eos, nullptr);
            if (cand_text.empty()) continue;

            size_t plen = 0;
            auto ver_toks = tokenizer_.encode_chat_sample(perspectives[pi], cand_text, plen, nullptr, system_prompt_);
            double ver_nll = (ver_toks.size() >= 3) ? eval_loss_seq(ver_toks, plen, ver_ws, 0.0f, false) : 5.0;

            auto resp_words = extract_words(cand_text);
            int topic_hits = 0;
            for (const auto& pw : prompt_words) {
                if (pw.size() < 3 || is_filler_tr(pw)) continue;
                for (const auto& rw : resp_words) {
                    if (rw == pw || (rw.size() >= 4 && pw.size() >= 4 && (rw.rfind(pw, 0) == 0 || pw.rfind(rw, 0) == 0))) {
                        ++topic_hits;
                        break;
                    }
                }
            }

            int rep_count = 0;
            for (size_t wi = 1; wi < resp_words.size(); ++wi) {
                if (resp_words[wi] == resp_words[wi - 1]) ++rep_count;
            }

            double len_bonus = std::min(0.8, static_cast<double>(cand_text.size()) / 60.0);
            double score = (avg_lp * 1.15) - (ver_nll * 0.45) + (clean_eos ? 0.55 : -0.45) +
                           (topic_hits * 0.40) + len_bonus - (rep_count * 0.65) - (pi == 0 ? 0.0 : 0.04 * pi);

            plans.push_back({pi, rollout_temps[ti], seed_v, std::move(cand_text), score});
        }
    }

    if (on_think) on_think("En tutarli yanit plani seciliyor...");
    ThoughtPlan best;
    best.persp_idx = 0;
    best.temp = rollout_temps.front();
    best.rng_seed = base_seed;
    if (!plans.empty()) {
        best = *std::max_element(plans.begin(), plans.end(), [](const ThoughtPlan& a, const ThoughtPlan& b) {
            return a.score < b.score;
        });
    }

    if (on_stream_start) on_stream_start();

    double dummy_lp = 0.0;
    bool dummy_eos = false;
    return run_rollout_from_prefix(
        prefix_caches[best.persp_idx], prefix_logits[best.persp_idx], prefix_positions[best.persp_idx],
        rollout_scratch, max_new_tokens, best.temp, top_k, top_p, repeat_penalty,
        best.rng_seed, dummy_lp, dummy_eos, on_piece);
}

std::string LityxNeuralEngine::generate_chat_planned(
    const std::vector<ChatTurn>& history,
    uint32_t max_new_tokens,
    float temperature,
    uint32_t top_k,
    float top_p,
    float repeat_penalty,
    const std::function<void(const std::string&)>& on_think,
    const std::function<void()>& on_stream_start,
    const std::function<void(const std::string&)>& on_piece
) {
    if (!weights_initialized_ || history.empty()) return {};

    std::string last_user;
    for (size_t i = history.size(); i-- > 0;) {
        std::string r = to_lower_ascii(history[i].role);
        if (r == "user" || r == "human" || r == "kullanici" || i + 1 == history.size()) {
            last_user = trim_str(history[i].content);
            if (!last_user.empty()) break;
        }
    }
    if (last_user.empty()) last_user = trim_str(history.back().content);
    if (history.size() <= 1) {
        return generate_planned(last_user, max_new_tokens, temperature, top_k, top_p, repeat_penalty,
                                on_think, on_stream_start, on_piece);
    }

    auto strip_p = [](std::string s) {
        s = trim_str(s);
        while (!s.empty() && (s.back() == '?' || s.back() == '!' || s.back() == '.')) s.pop_back();
        return trim_str(s);
    };
    auto extract_words = [](const std::string& s) {
        std::vector<std::string> out;
        std::string low = fold_turkish_ascii(s);
        std::string cur;
        for (unsigned char c : low) {
            if (std::isalnum(c)) cur.push_back(static_cast<char>(c));
            else if (!cur.empty()) { out.push_back(cur); cur.clear(); }
        }
        if (!cur.empty()) out.push_back(cur);
        return out;
    };
    auto is_filler_tr = [](const std::string& w) {
        return w == "nedir" || w == "nasil" || w == "neden" || w == "ne" || w == "ise" ||
               w == "yarar" || w == "midir" || w == "mi" || w == "mu" || w == "bir" ||
               w == "tur" || w == "hangi" || w == "onemlidir" || w == "onemi" || w == "soyle" ||
               w == "hakkinda" || w == "kisaca" || w == "bana" || w == "lutfen" || w == "ve" ||
               w == "ile" || w == "bu" || w == "su" || w == "o" || w == "kadar" || w == "nelerdir";
    };

    const uint32_t ctx_budget = std::max<uint32_t>(32, cfg_.max_seq_len - std::min<uint32_t>(max_new_tokens, cfg_.max_seq_len / 2));
    struct ChatPerspective {
        std::vector<uint32_t> prompt_ids;
        bool is_multiturn = false;
    };
    std::vector<ChatPerspective> cand_prompts;
    auto add_prompt_ids = [&](std::vector<uint32_t> ids, bool is_mt) {
        if (ids.empty()) return;
        for (const auto& ex : cand_prompts) {
            if (ex.prompt_ids == ids) return;
        }
        cand_prompts.push_back({std::move(ids), is_mt});
    };

    add_prompt_ids(tokenizer_.encode_conversation_prompt(history, ctx_budget, system_prompt_), true);
    if (history.size() > 3) {
        std::vector<ChatTurn> recent(history.end() - 3, history.end());
        add_prompt_ids(tokenizer_.encode_conversation_prompt(recent, ctx_budget, system_prompt_), true);
    }
    add_prompt_ids(tokenizer_.encode_chat_prompt(last_user, system_prompt_), false);
    std::string folded_user = strip_p(fold_turkish_ascii(last_user));
    if (!folded_user.empty() && folded_user != last_user) {
        add_prompt_ids(tokenizer_.encode_chat_prompt(folded_user, system_prompt_), false);
    }

    const uint64_t params = compute_param_count();
    std::vector<float> rollout_temps;
    if (params < 2000000ULL) {
        rollout_temps = {0.02f, 0.12f, std::max(0.22f, temperature), 0.34f};
    } else if (params < 12000000ULL) {
        rollout_temps = {0.02f, std::max(0.15f, temperature), 0.30f};
    } else {
        rollout_temps = {0.02f, std::max(0.16f, temperature * 0.8f)};
    }

    if (on_think) on_think("Sohbet gecmisi ve mevcut istem analiz ediliyor...");
    const uint64_t base_seed = static_cast<uint64_t>(
        std::chrono::high_resolution_clock::now().time_since_epoch().count());
    const auto user_words = extract_words(last_user);
    std::vector<std::string> ctx_words;
    for (const auto& t : history) {
        auto tw = extract_words(t.content);
        ctx_words.insert(ctx_words.end(), tw.begin(), tw.end());
    }

    struct ChatThoughtPlan {
        size_t persp_idx = 0;
        float temp = 0.02f;
        uint64_t rng_seed = 1;
        double score = -1e9;
    };

    std::vector<ChatThoughtPlan> plans;
    plans.reserve(cand_prompts.size() * rollout_temps.size());
    std::vector<KVCache> prefix_caches(cand_prompts.size());
    std::vector<std::vector<float>> prefix_logits(cand_prompts.size());
    std::vector<uint32_t> prefix_positions(cand_prompts.size(), 0);
    KVCache rollout_scratch;
    init_kv_cache(rollout_scratch);
    SeqWorkspace ver_ws;

    for (size_t pi = 0; pi < cand_prompts.size(); ++pi) {
        if (on_think && pi == 1) on_think("Coklu sohbet baglami ve dusunce dallari karsilastiriliyor...");
        std::vector<uint32_t> p_ids = cand_prompts[pi].prompt_ids;
        if (p_ids.size() >= cfg_.max_seq_len) p_ids.resize(cfg_.max_seq_len - 1);
        init_kv_cache(prefix_caches[pi]);
        uint32_t ppos = 0;
        for (uint32_t tid : p_ids) {
            forward_step_kv(tid, ppos++, prefix_caches[pi], prefix_logits[pi]);
        }
        prefix_positions[pi] = ppos;

        for (size_t ti = 0; ti < rollout_temps.size(); ++ti) {
            uint64_t seed_v = base_seed ^ (static_cast<uint64_t>(pi + 1) * 1315423911ULL) ^
                              (static_cast<uint64_t>(ti + 1) * 2654435761ULL);
            double avg_lp = -10.0;
            bool clean_eos = false;
            std::string cand_text = run_rollout_from_prefix(
                prefix_caches[pi], prefix_logits[pi], prefix_positions[pi], rollout_scratch,
                max_new_tokens, rollout_temps[ti], top_k, top_p, repeat_penalty,
                seed_v, avg_lp, clean_eos, nullptr);
            if (cand_text.empty()) continue;

            auto r_toks = tokenizer_.encode(cand_text);
            std::vector<uint32_t> ver_seq = p_ids;
            size_t plen = ver_seq.size();
            ver_seq.insert(ver_seq.end(), r_toks.begin(), r_toks.end());
            ver_seq.push_back(BpeTokenizer::TOK_EOS);
            if (ver_seq.size() > cfg_.max_seq_len) ver_seq.resize(cfg_.max_seq_len);
            double ver_nll = (ver_seq.size() >= 3 && plen < ver_seq.size())
                ? eval_loss_seq(ver_seq, plen, ver_ws, 0.0f, false)
                : 5.0;

            auto resp_words = extract_words(cand_text);
            int topic_hits = 0;
            for (const auto& pw : user_words) {
                if (pw.size() < 3 || is_filler_tr(pw)) continue;
                for (const auto& rw : resp_words) {
                    if (rw == pw || (rw.size() >= 4 && pw.size() >= 4 && (rw.rfind(pw, 0) == 0 || pw.rfind(rw, 0) == 0))) {
                        ++topic_hits;
                        break;
                    }
                }
            }
            int ctx_hits = 0;
            for (const auto& cw : ctx_words) {
                if (cw.size() < 4 || is_filler_tr(cw)) continue;
                for (const auto& rw : resp_words) {
                    if (rw == cw) { ++ctx_hits; break; }
                }
            }
            ctx_hits = std::min(ctx_hits, 3);

            int rep_count = 0;
            for (size_t wi = 1; wi < resp_words.size(); ++wi) {
                if (resp_words[wi] == resp_words[wi - 1]) ++rep_count;
            }
            double len_bonus = std::min(0.8, static_cast<double>(cand_text.size()) / 60.0);
            double mt_bonus = (cand_prompts[pi].is_multiturn && topic_hits > 0) ? 0.14 : 0.0;
            double score = (avg_lp * 1.15) - (ver_nll * 0.45) + (clean_eos ? 0.55 : -0.45) +
                           (topic_hits * 0.42) + (ctx_hits * 0.12) + len_bonus + mt_bonus - (rep_count * 0.65);

            plans.push_back({pi, rollout_temps[ti], seed_v, score});
        }
    }

    if (on_think) on_think("En tutarli yanit plani seciliyor...");
    ChatThoughtPlan best{0, rollout_temps.front(), base_seed, -1e9};
    if (!plans.empty()) {
        best = *std::max_element(plans.begin(), plans.end(), [](const ChatThoughtPlan& a, const ChatThoughtPlan& b) {
            return a.score < b.score;
        });
    }

    if (on_stream_start) on_stream_start();
    double dummy_lp = 0.0;
    bool dummy_eos = false;
    return run_rollout_from_prefix(
        prefix_caches[best.persp_idx], prefix_logits[best.persp_idx], prefix_positions[best.persp_idx],
        rollout_scratch, max_new_tokens, best.temp, top_k, top_p, repeat_penalty,
        best.rng_seed, dummy_lp, dummy_eos, on_piece);
}

std::string LityxNeuralEngine::describe() const {
    std::ostringstream oss;
    oss << "LityxModel{name=\"" << name_ << "\", preset=\"" << preset_
        << "\", format=\"lai-v" << format_version_
        << "\", precision=\"" << (precision_ == ModelPrecision::F16 ? "f16" : "f32")
        << "\", layers=" << cfg_.n_layers << ", d_model=" << cfg_.d_model
        << ", heads=" << cfg_.n_heads << ", vocab=" << cfg_.vocab_size
        << ", params=" << compute_param_count()
        << ", epochs=" << metrics_.epochs_trained
        << ", loss=" << std::fixed << std::setprecision(4) << metrics_.final_loss << "}";
    return oss.str();
}

// ============================================================================
// Interactive Terminal Chat REPL (`lx runai model.lai`) & Worker Mode
// ============================================================================
int run_interactive_chat(const std::string& lai_path) {
#if defined(_WIN32)
    SetConsoleOutputCP(CP_UTF8);
    SetConsoleCP(CP_UTF8);
#endif
    std::error_code ec;
    if (!std::filesystem::exists(lai_path, ec)) {
        std::cerr << "error: model file not found: " << lai_path << "\n";
        return 1;
    }

    LityxNeuralEngine engine("local", "auto");
    std::string load_err;
    if (!engine.load_lai(lai_path, &load_err)) {
        std::cerr << "error: failed to load valid .lai model from '" << lai_path << "': " << load_err << "\n";
        return 1;
    }

    uint64_t fsize = std::filesystem::file_size(lai_path, ec);
    HardwareProfile hp = LityxNeuralEngine::probe_hardware(lai_path);
    float temp = 0.25f;
    uint32_t top_k = 16;
    std::vector<std::pair<std::string, std::string>> history;

    std::cout << "=================================================================\n";
    std::cout << " Lityx Local AI Chat (`lx runai`)\n";
    std::cout << "=================================================================\n";
    std::cout << " Model   : " << engine.name() << " (" << lai_path << ", " << format_bytes(fsize) << ")\n";
    std::cout << " Spec    : " << engine.config().n_layers << "L | d=" << engine.config().d_model
              << " | heads=" << engine.config().n_heads << " | vocab=" << engine.config().vocab_size
              << " | params=" << engine.metrics().total_params << "\n";
    std::cout << " Device  : " << hp.cpu_brand << " (" << hp.cpu_physical_cores << "C / "
              << hp.cpu_threads << "T"
              << (hp.cpu_ghz > 0.1 ? ([&]() { std::ostringstream gs; gs << " @ " << std::fixed << std::setprecision(2) << hp.cpu_ghz << " GHz"; return gs.str(); }()) : "")
              << ") | " << hp.storage_type << (hp.gpu_detected ? (" | GPU: " + hp.gpu_name) : "") << "\n";
    std::cout << " Bilgi   : Sohbet basladi. Mesajinizi yazip Enter'a basin; exit yazarak cikis yapin.\n";
    std::cout << " Commands: /info, /history, /clear, /temp <val>, /topk <val>, /help, exit\n";
    std::cout << "-----------------------------------------------------------------\n";
    std::cout.flush();

    std::string line;
    while (true) {
        std::cout << "\nYou> " << std::flush;
        if (!read_utf8_console_line(line)) {
            if (std::cin.eof()) {
                std::cout << "\n";
                break;
            }
            std::cin.clear();
            continue;
        }
        std::string prompt = trim_str(line);
        if (prompt.empty()) continue;

        std::string lower = to_lower_ascii(prompt);
        if (lower == "exit" || lower == "quit" || lower == "/exit" || lower == "/quit") {
            std::cout << "Lityx AI sohbeti sonlandirildi.\n";
            break;
        }
        if (lower == "/help") {
            std::cout << "  /info        Show loaded .lai architecture & training metrics\n";
            std::cout << "  /history     Show conversation history from this session\n";
            std::cout << "  /clear       Clear session history display\n";
            std::cout << "  /temp <val>  Set sampling temperature (current: " << temp << ")\n";
            std::cout << "  /topk <val>  Set top-k sampling limit (current: " << top_k << ")\n";
            std::cout << "  exit         Exit local chat permanently\n";
            continue;
        }
        if (lower == "/info") {
            std::cout << "  " << engine.describe() << "\n";
            continue;
        }
        if (lower == "/clear") {
            history.clear();
            std::cout << "  Session history cleared.\n";
            continue;
        }
        if (lower == "/history") {
            if (history.empty()) {
                std::cout << "  (no messages yet)\n";
            } else {
                for (size_t i = 0; i < history.size(); ++i) {
                    std::cout << "  [" << (i + 1) << "] You: " << history[i].first << "\n";
                    std::cout << "      AI : " << history[i].second << "\n";
                }
            }
            continue;
        }
        if (lower.rfind("/temp ", 0) == 0) {
            temp = std::max(0.0f, std::min(2.0f, std::strtof(prompt.substr(6).c_str(), nullptr)));
            std::cout << "  temperature = " << temp << "\n";
            continue;
        }
        if (lower.rfind("/topk ", 0) == 0) {
            long tk = std::strtol(prompt.substr(6).c_str(), nullptr, 10);
            top_k = static_cast<uint32_t>(std::max<long>(1, tk));
            std::cout << "  top_k = " << top_k << "\n";
            continue;
        }

        std::cout << "AI> " << std::flush;
        std::string reply = engine.generate(prompt, 128, temp, top_k, 0.90f, 1.12f, [](const std::string& piece) {
            std::cout << piece << std::flush;
        });
        std::cout << "\n" << std::flush;
        history.emplace_back(prompt, reply);
    }

    return 0;
}

int run_worker_loop(const std::string& lai_path) {
    LityxNeuralEngine engine("local", "auto");
    std::string load_err;
    if (!engine.load_lai(lai_path, &load_err)) {
        std::cout << "ERR\t" << base64_encode(load_err.empty() ? "failed to load .lai" : load_err) << "\n" << std::flush;
        return 1;
    }

    std::cout << "READY\t" << engine.name()
              << "\t" << engine.config().n_layers
              << "\t" << engine.config().d_model
              << "\t" << engine.config().n_heads
              << "\t" << engine.config().vocab_size
              << "\t" << engine.metrics().total_params
              << "\t" << engine.file_format_version()
              << "\t" << (engine.precision() == ModelPrecision::F16 ? "f16" : "f32")
              << "\t" << std::fixed << std::setprecision(4) << engine.metrics().final_loss
              << "\t" << engine.metrics().epochs_trained
              << "\n" << std::flush;

    std::string line;
    while (std::getline(std::cin, line)) {
        if (!line.empty() && line.back() == '\r') line.pop_back();
        if (line.empty()) continue;
        if (line == "QUIT") break;
        if (line == "INFO") {
            std::cout << "OK\t" << base64_encode(engine.describe()) << "\n" << std::flush;
            continue;
        }
        if (line.rfind("ASK\t", 0) == 0) {
            size_t p1 = line.find('\t', 4);
            std::string b64 = (p1 == std::string::npos) ? line.substr(4) : line.substr(4, p1 - 4);
            float temp = 0.25f;
            uint32_t top_k = 16;
            uint32_t max_tok = 128;
            if (p1 != std::string::npos) {
                size_t p2 = line.find('\t', p1 + 1);
                temp = std::strtof(line.substr(p1 + 1, p2 == std::string::npos ? std::string::npos : p2 - p1 - 1).c_str(), nullptr);
                if (p2 != std::string::npos) {
                    size_t p3 = line.find('\t', p2 + 1);
                    top_k = static_cast<uint32_t>(std::max<long>(1, std::strtol(line.substr(p2 + 1, p3 == std::string::npos ? std::string::npos : p3 - p2 - 1).c_str(), nullptr, 10)));
                    if (p3 != std::string::npos) {
                        max_tok = static_cast<uint32_t>(std::max<long>(1, std::strtol(line.substr(p3 + 1).c_str(), nullptr, 10)));
                    }
                }
            }
            std::string prompt = base64_decode(b64);
            std::string reply = engine.generate(prompt, max_tok, temp, top_k, 0.90f, 1.12f);
            std::cout << "OK\t" << base64_encode(reply) << "\n" << std::flush;
            continue;
        }
        if (line.rfind("STREAM_PLAN\t", 0) == 0) {
            size_t p1 = line.find('\t', 12);
            std::string b64 = (p1 == std::string::npos) ? line.substr(12) : line.substr(12, p1 - 12);
            float temp = 0.25f;
            uint32_t top_k = 16;
            uint32_t max_tok = 128;
            if (p1 != std::string::npos) {
                size_t p2 = line.find('\t', p1 + 1);
                temp = std::strtof(line.substr(p1 + 1, p2 == std::string::npos ? std::string::npos : p2 - p1 - 1).c_str(), nullptr);
                if (p2 != std::string::npos) {
                    size_t p3 = line.find('\t', p2 + 1);
                    top_k = static_cast<uint32_t>(std::max<long>(1, std::strtol(line.substr(p2 + 1, p3 == std::string::npos ? std::string::npos : p3 - p2 - 1).c_str(), nullptr, 10)));
                    if (p3 != std::string::npos) {
                        max_tok = static_cast<uint32_t>(std::max<long>(1, std::strtol(line.substr(p3 + 1).c_str(), nullptr, 10)));
                    }
                }
            }
            std::string prompt = base64_decode(b64);
            auto t0 = std::chrono::steady_clock::now();
            engine.generate_planned(
                prompt, max_tok, temp, top_k, 0.90f, 1.12f,
                [](const std::string& phase) {
                    std::cout << "THINK\t" << base64_encode(phase) << "\n" << std::flush;
                },
                []() {
                    std::cout << "STREAM_START\n" << std::flush;
                },
                [](const std::string& piece) {
                    std::cout << "TOK\t" << base64_encode(piece) << "\n" << std::flush;
                }
            );
            auto ms = std::chrono::duration_cast<std::chrono::milliseconds>(
                std::chrono::steady_clock::now() - t0).count();
            std::cout << "DONE\t" << ms << "\n" << std::flush;
            continue;
        }
        if (line.rfind("STREAM_CHAT\t", 0) == 0) {
            size_t p1 = line.find('\t', 12);
            std::string b64 = (p1 == std::string::npos) ? line.substr(12) : line.substr(12, p1 - 12);
            float temp = 0.25f;
            uint32_t top_k = 16;
            uint32_t max_tok = 128;
            if (p1 != std::string::npos) {
                size_t p2 = line.find('\t', p1 + 1);
                temp = std::strtof(line.substr(p1 + 1, p2 == std::string::npos ? std::string::npos : p2 - p1 - 1).c_str(), nullptr);
                if (p2 != std::string::npos) {
                    size_t p3 = line.find('\t', p2 + 1);
                    top_k = static_cast<uint32_t>(std::max<long>(1, std::strtol(line.substr(p2 + 1, p3 == std::string::npos ? std::string::npos : p3 - p2 - 1).c_str(), nullptr, 10)));
                    if (p3 != std::string::npos) {
                        max_tok = static_cast<uint32_t>(std::max<long>(1, std::strtol(line.substr(p3 + 1).c_str(), nullptr, 10)));
                    }
                }
            }
            std::string json_raw = base64_decode(b64);
            std::vector<ChatTurn> turns;
            std::string latest_prompt;
            JsonVal root;
            std::string jerr;
            JsonParser parser(json_raw);
            if (parser.parse(root, jerr) && root.kind == JsonVal::Kind::Object) {
                latest_prompt = trim_str(root.get_str("prompt"));
                if (const JsonVal* arr = root.get("history")) {
                    if (arr->kind == JsonVal::Kind::Array) {
                        for (const auto& item : arr->arr_val) {
                            if (item.kind != JsonVal::Kind::Object) continue;
                            std::string role = item.get_str("role");
                            std::string content = trim_str(item.get_str("content"));
                            if (!content.empty()) turns.push_back({role.empty() ? "user" : role, std::move(content)});
                        }
                    }
                }
            } else {
                latest_prompt = trim_str(json_raw);
            }
            if (!latest_prompt.empty()) {
                if (turns.empty() || to_lower_ascii(turns.back().role) != "user" || turns.back().content != latest_prompt) {
                    turns.push_back({"user", latest_prompt});
                }
            }
            auto t0 = std::chrono::steady_clock::now();
            engine.generate_chat_planned(
                turns, max_tok, temp, top_k, 0.90f, 1.12f,
                [](const std::string& phase) {
                    std::cout << "THINK\t" << base64_encode(phase) << "\n" << std::flush;
                },
                []() {
                    std::cout << "STREAM_START\n" << std::flush;
                },
                [](const std::string& piece) {
                    std::cout << "TOK\t" << base64_encode(piece) << "\n" << std::flush;
                }
            );
            auto ms = std::chrono::duration_cast<std::chrono::milliseconds>(
                std::chrono::steady_clock::now() - t0).count();
            std::cout << "DONE\t" << ms << "\n" << std::flush;
            continue;
        }
        std::cout << "ERR\t" << base64_encode("unknown worker command") << "\n" << std::flush;
    }
    return 0;
}

} // namespace lityx::ai

// ============================================================================
// C ABI Exports for LLVM Compiled Lityx Programs (`std.ai`)
// ============================================================================
extern "C" {

uint64_t lityx_rt_ai_create(const uint8_t* name_ptr, size_t name_len) {
    return lityx_rt_ai_create_sized(name_ptr, name_len, nullptr, 0);
}

uint64_t lityx_rt_ai_create_sized(
    const uint8_t* name_ptr,
    size_t name_len,
    const uint8_t* preset_ptr,
    size_t preset_len
) {
    std::string name = lityx::ai::c_bytes_to_str(name_ptr, name_len);
    std::string preset = lityx::ai::c_bytes_to_str(preset_ptr, preset_len);
    std::lock_guard<std::mutex> lock(lityx::ai::g_ai_registry_mu);
    uint64_t id = lityx::ai::g_next_ai_id++;
    lityx::ai::g_ai_models[id] = std::make_unique<lityx::ai::LityxNeuralEngine>(name, preset);
    return id;
}

void lityx_rt_ai_set_epochs(uint64_t id, int64_t epochs) {
    std::lock_guard<std::mutex> lock(lityx::ai::g_ai_registry_mu);
    auto it = lityx::ai::g_ai_models.find(id);
    if (it != lityx::ai::g_ai_models.end()) {
        it->second->set_epochs(epochs);
    }
}

void lityx_rt_ai_set_precision(uint64_t id, const uint8_t* prec_ptr, size_t prec_len) {
    std::string p = lityx::ai::to_lower_ascii(lityx::ai::c_bytes_to_str(prec_ptr, prec_len));
    std::lock_guard<std::mutex> lock(lityx::ai::g_ai_registry_mu);
    auto it = lityx::ai::g_ai_models.find(id);
    if (it != lityx::ai::g_ai_models.end()) {
        it->second->set_precision(p == "f16" ? lityx::ai::ModelPrecision::F16 : lityx::ai::ModelPrecision::F32);
    }
}

void lityx_rt_ai_set_system(uint64_t id, const uint8_t* sys_ptr, size_t sys_len) {
    std::string sys = lityx::ai::c_bytes_to_str(sys_ptr, sys_len);
    std::lock_guard<std::mutex> lock(lityx::ai::g_ai_registry_mu);
    auto it = lityx::ai::g_ai_models.find(id);
    if (it != lityx::ai::g_ai_models.end()) {
        it->second->set_system_prompt(sys);
    }
}

bool lityx_rt_ai_train(
    uint64_t id,
    const uint8_t* dataset_ptr,
    size_t dataset_len,
    const uint8_t* out_lai_ptr,
    size_t out_lai_len
) {
    std::string ds = lityx::ai::c_bytes_to_str(dataset_ptr, dataset_len);
    std::string out = lityx::ai::c_bytes_to_str(out_lai_ptr, out_lai_len);
    lityx::ai::LityxNeuralEngine* engine = nullptr;
    {
        std::lock_guard<std::mutex> lock(lityx::ai::g_ai_registry_mu);
        auto it = lityx::ai::g_ai_models.find(id);
        if (it == lityx::ai::g_ai_models.end()) return false;
        engine = it->second.get();
    }
    return engine->train_on_dataset(ds, out);
}

bool lityx_rt_ai_train_file(
    const uint8_t* dataset_ptr,
    size_t dataset_len,
    const uint8_t* out_lai_ptr,
    size_t out_lai_len
) {
    std::string ds = lityx::ai::c_bytes_to_str(dataset_ptr, dataset_len);
    std::string out = lityx::ai::c_bytes_to_str(out_lai_ptr, out_lai_len);
    lityx::ai::LityxNeuralEngine engine("lityx-auto", "auto");
    return engine.train_on_dataset(ds, out);
}

uint64_t lityx_rt_ai_load(const uint8_t* lai_ptr, size_t lai_len) {
    std::string path = lityx::ai::c_bytes_to_str(lai_ptr, lai_len);
    auto engine = std::make_unique<lityx::ai::LityxNeuralEngine>("loaded", "auto");
    if (!engine->load_lai(path)) {
        return 0;
    }
    std::lock_guard<std::mutex> lock(lityx::ai::g_ai_registry_mu);
    uint64_t id = lityx::ai::g_next_ai_id++;
    lityx::ai::g_ai_models[id] = std::move(engine);
    return id;
}

LityxStrSlice lityx_rt_ai_ask(uint64_t id, const uint8_t* prompt_ptr, size_t prompt_len) {
    return lityx_rt_ai_ask_opts(id, prompt_ptr, prompt_len, 128, 0.25);
}

LityxStrSlice lityx_rt_ai_ask_opts(
    uint64_t id,
    const uint8_t* prompt_ptr,
    size_t prompt_len,
    int64_t max_tokens,
    double temperature
) {
    std::string prompt = lityx::ai::c_bytes_to_str(prompt_ptr, prompt_len);
    lityx::ai::LityxNeuralEngine* engine = nullptr;
    {
        std::lock_guard<std::mutex> lock(lityx::ai::g_ai_registry_mu);
        auto it = lityx::ai::g_ai_models.find(id);
        if (it == lityx::ai::g_ai_models.end()) return lityx::ai::make_c_slice("");
        engine = it->second.get();
    }
    uint32_t mt = max_tokens > 0 ? static_cast<uint32_t>(max_tokens) : 128U;
    float temp = static_cast<float>(std::max(0.0, std::min(2.0, temperature)));
    return lityx::ai::make_c_slice(engine->generate(prompt, mt, temp, 16, 0.90f, 1.12f));
}

LityxStrSlice lityx_rt_ai_info(uint64_t id) {
    std::lock_guard<std::mutex> lock(lityx::ai::g_ai_registry_mu);
    auto it = lityx::ai::g_ai_models.find(id);
    if (it == lityx::ai::g_ai_models.end()) return lityx::ai::make_c_slice("");
    return lityx::ai::make_c_slice(it->second->describe());
}

void lityx_rt_ai_destroy(uint64_t id) {
    std::lock_guard<std::mutex> lock(lityx::ai::g_ai_registry_mu);
    lityx::ai::g_ai_models.erase(id);
}

int32_t lityx_rt_ai_runai_repl(const uint8_t* lai_ptr, size_t lai_len) {
    return lityx::ai::run_interactive_chat(lityx::ai::c_bytes_to_str(lai_ptr, lai_len));
}

bool lityx_rt_ai_enable_pack(uint64_t id, const uint8_t* pack_ptr, size_t pack_len, bool deep) {
    std::string pack = lityx::ai::c_bytes_to_str(pack_ptr, pack_len);
    std::lock_guard<std::mutex> lock(lityx::ai::g_ai_registry_mu);
    auto it = lityx::ai::g_ai_models.find(id);
    if (it == lityx::ai::g_ai_models.end()) return false;
    return it->second->enable_knowledge_pack(pack, deep);
}

namespace {
std::unique_ptr<lityx::ai::LityxNeuralEngine> g_default_trainer;
std::mutex g_default_trainer_mu;

lityx::ai::LityxNeuralEngine& get_default_trainer_locked() {
    if (!g_default_trainer) {
        g_default_trainer = std::make_unique<lityx::ai::LityxNeuralEngine>("lityx-trainer", "auto");
    }
    return *g_default_trainer;
}
} // namespace

void lityx_rt_ai_trainer_reset() {
    std::lock_guard<std::mutex> lock(g_default_trainer_mu);
    g_default_trainer = std::make_unique<lityx::ai::LityxNeuralEngine>("lityx-trainer", "auto");
}

bool lityx_rt_ai_trainer_enable(const uint8_t* pack_ptr, size_t pack_len, bool deep) {
    std::string pack = lityx::ai::c_bytes_to_str(pack_ptr, pack_len);
    std::lock_guard<std::mutex> lock(g_default_trainer_mu);
    return get_default_trainer_locked().enable_knowledge_pack(pack, deep);
}

void lityx_rt_ai_trainer_set_name(const uint8_t* name_ptr, size_t name_len) {
    std::string n = lityx::ai::c_bytes_to_str(name_ptr, name_len);
    std::lock_guard<std::mutex> lock(g_default_trainer_mu);
    // Recreate preserving packs/options if needed, or recreate if fresh
    auto prev_packs = get_default_trainer_locked().enabled_packs();
    auto prev_prec = get_default_trainer_locked().precision();
    auto prev_sys = get_default_trainer_locked().system_prompt();
    auto prev_preset = get_default_trainer_locked().preset();
    g_default_trainer = std::make_unique<lityx::ai::LityxNeuralEngine>(n, prev_preset);
    g_default_trainer->set_precision(prev_prec);
    if (!prev_sys.empty()) g_default_trainer->set_system_prompt(prev_sys);
    for (const auto& p : prev_packs) g_default_trainer->enable_knowledge_pack(p.name, p.deep);
}

void lityx_rt_ai_trainer_set_preset(const uint8_t* preset_ptr, size_t preset_len) {
    std::string pr = lityx::ai::c_bytes_to_str(preset_ptr, preset_len);
    std::lock_guard<std::mutex> lock(g_default_trainer_mu);
    get_default_trainer_locked().set_preset(pr);
}

void lityx_rt_ai_trainer_set_epochs(int64_t epochs) {
    std::lock_guard<std::mutex> lock(g_default_trainer_mu);
    get_default_trainer_locked().set_epochs(epochs);
}

void lityx_rt_ai_trainer_set_precision(const uint8_t* prec_ptr, size_t prec_len) {
    std::string p = lityx::ai::to_lower_ascii(lityx::ai::c_bytes_to_str(prec_ptr, prec_len));
    std::lock_guard<std::mutex> lock(g_default_trainer_mu);
    get_default_trainer_locked().set_precision(
        p == "f16" ? lityx::ai::ModelPrecision::F16 : lityx::ai::ModelPrecision::F32);
}

void lityx_rt_ai_trainer_set_system(const uint8_t* sys_ptr, size_t sys_len) {
    std::string s = lityx::ai::c_bytes_to_str(sys_ptr, sys_len);
    std::lock_guard<std::mutex> lock(g_default_trainer_mu);
    get_default_trainer_locked().set_system_prompt(s);
}

bool lityx_rt_ai_trainer_train(
    const uint8_t* dataset_ptr,
    size_t dataset_len,
    const uint8_t* out_lai_ptr,
    size_t out_lai_len
) {
    std::string ds = lityx::ai::c_bytes_to_str(dataset_ptr, dataset_len);
    std::string out = lityx::ai::c_bytes_to_str(out_lai_ptr, out_lai_len);
    std::lock_guard<std::mutex> lock(g_default_trainer_mu);
    return get_default_trainer_locked().train_on_dataset(ds, out);
}

LityxStrSlice lityx_rt_ai_trainer_ask(const uint8_t* prompt_ptr, size_t prompt_len) {
    std::string p = lityx::ai::c_bytes_to_str(prompt_ptr, prompt_len);
    std::lock_guard<std::mutex> lock(g_default_trainer_mu);
    return lityx::ai::make_c_slice(get_default_trainer_locked().generate(p, 128, 0.25f, 16, 0.90f, 1.12f));
}

LityxStrSlice lityx_rt_ai_trainer_info() {
    std::lock_guard<std::mutex> lock(g_default_trainer_mu);
    return lityx::ai::make_c_slice(get_default_trainer_locked().describe());
}

} // extern "C"
