#pragma once

#include "internal.hpp"
#include <string_view>

namespace weflow::report {

inline std::string Trim(std::string text) {
    constexpr auto spaces = " \t\r\n\v\f";
    auto start = text.find_first_not_of(spaces);
    if (start == text.npos) return {};
    text.erase(text.find_last_not_of(spaces) + 1);
    text.erase(0, start);
    return text;
}

// Native callers may pass a single ID, a quoted string, or a JSON array.
inline std::vector<std::string> Identifiers(const char* json) {
    auto input = Trim(json ? json : "");
    if (input.empty()) return {};
    if (input.front() != '[' && input.front() != '"') return {input};
    auto ids = ParseJsonStringArray(input.c_str());
    std::unordered_set<std::string> seen;
    ids.erase(std::remove_if(ids.begin(), ids.end(), [&](const auto& id) {
        return id.empty() || !seen.insert(id).second;
    }), ids.end());
    return ids;
}

inline std::string ReadText(const WCDB::Value& value) {
    if (value.isNull()) return {};
    std::string text;
    if (value.getType() == WCDB::Value::Type::BLOB) {
        auto blob = value.blobValue();
        if (!blob.size()) return {};
        if (TryDecompressZstd(blob.buffer(), blob.size(), text)) return text;
        text.assign(reinterpret_cast<const char*>(blob.buffer()), blob.size());
    } else {
        text = static_cast<std::string>(value.textValue());
        std::string decoded;
        if (TryDecompressZstd(text.data(), text.size(), decoded)) return decoded;
    }
    // A damaged frame must not be emitted as raw XML or mask a plain body.
    if (text.compare(0, 4, "\x28\xb5\x2f\xfd") == 0) return {};
    return text;
}

// The JS fallback measures length in UTF-16 code units. Reject invalid binary
// text instead of letting a broken compressed row invalidate the entire JSON.
inline bool IsShortPhrase(std::string_view text) {
    if (text.size() < 2 || text.size() > 60 || text[0] == '[' ||
        text.find('<') != text.npos || text.find("http") != text.npos) return false;
    size_t units = 0;
    for (size_t i = 0; i < text.size();) {
        unsigned char first = text[i++];
        if (first == 0 || first >= 0xf5 || (first >= 0x80 && first < 0xc2)) return false;
        int extra = first < 0x80 ? 0 : first < 0xe0 ? 1 : first < 0xf0 ? 2 : 3;
        if (i + extra > text.size()) return false;
        if (extra >= 2) {
            unsigned char next = text[i];
            if ((first == 0xe0 && next < 0xa0) || (first == 0xed && next >= 0xa0) ||
                (first == 0xf0 && next < 0x90) || (first == 0xf4 && next >= 0x90)) return false;
        }
        units += extra == 3 ? 2 : 1;
        for (int j = 0; j < extra; ++j) if ((text[i++] & 0xc0) != 0x80) return false;
    }
    return units >= 2 && units <= 20;
}

} // namespace weflow::report
