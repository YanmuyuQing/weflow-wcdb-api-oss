#pragma once

#include "report_text.hpp"
#include <string_view>

namespace weflow::sns {

using View = std::string_view;

// Match the element name exactly, independent of case and underscore spelling.
// A prefix match on <User> also matches <UserName> and loses siblings.
inline bool Is(View name, View expected) {
    size_t i = 0;
    for (char ch : name) {
        if (ch == '_') continue;
        if (ch >= 'A' && ch <= 'Z') ch += 'a' - 'A';
        if (i == expected.size() || ch != expected[i++]) return false;
    }
    return i == expected.size();
}

struct Tag {
    View name;
    bool closing = false;
    bool empty = false;
};

// SNS payloads can contain multiple top-level XML fragments. Skip CDATA
// and comments so literal tag examples in the post never become real likes.
inline bool NextTag(View xml, size_t& pos, Tag& tag) {
    while ((pos = xml.find('<', pos)) != View::npos) {
        if (xml.substr(pos, 9) == "<![CDATA[" || xml.substr(pos, 4) == "<!--") {
            auto end = xml.find(xml[pos + 2] == '[' ? "]]>" : "-->", pos + 4);
            if (end == View::npos) return false;
            pos = end + 3;
            continue;
        }
        if (++pos == xml.size()) return false;
        tag.closing = xml[pos] == '/';
        if (tag.closing) ++pos;
        auto end = xml.find_first_of(" \r\n\t/>", pos);
        if (end == View::npos) return false;
        tag.name = xml.substr(pos, end - pos);
        auto gt = xml.find('>', end);
        if (gt == View::npos) return false;
        tag.empty = xml[gt - 1] == '/';
        pos = gt + 1;
        if (!tag.name.empty()) return true;
    }
    return false;
}

inline std::string Text(View value) {
    std::string text = report::Trim(std::string(value));
    if (text.size() >= 12 && text.compare(0, 9, "<![CDATA[") == 0 &&
        text.compare(text.size() - 3, 3, "]]>") == 0) {
        return report::Trim(text.substr(9, text.size() - 12));
    }
    return text.find('&') == text.npos ? text : UnescapeXmlEntities(text);
}

inline std::string ValueAt(View xml, size_t pos) {
    auto end = xml.find("</", pos);
    if (xml.substr(pos, 9) == "<![CDATA[") {
        auto close = xml.find("]]>", pos + 9);
        if (close != View::npos) end = close + 3;
    }
    return end == View::npos ? std::string{} : Text(xml.substr(pos, end - pos));
}

// A missing author field must never be taken from a like, reply or link.
inline std::string AuthorField(View xml, View field) {
    Tag tag;
    size_t pos = 0;
    while (NextTag(xml, pos, tag)) {
        if ((tag.closing && Is(tag.name, "timelineobject")) ||
            Is(tag.name, "likeuserlist") || Is(tag.name, "likelist") ||
            Is(tag.name, "commentuserlist") || Is(tag.name, "commentlist") ||
            Is(tag.name, "contentobject") || Is(tag.name, "medialist")) break;
        if (!tag.closing && !tag.empty && Is(tag.name, field)) return ValueAt(xml, pos);
    }
    return {};
}

struct Interaction {
    std::string username, nickname, id, content, refId, refUsername, refNickname;
    int64_t createTime = 0;
};

template <typename Callback>
void Interactions(View xml, bool likes, Callback visit) {
    auto list = [likes](View tag) {
        return likes ? Is(tag, "likeuserlist") || Is(tag, "likelist")
                     : Is(tag, "commentuserlist") || Is(tag, "commentlist");
    };
    auto item = [likes](View tag) {
        return Is(tag, "usercomment") || Is(tag, "user") ||
               (likes ? Is(tag, "likeuser") || Is(tag, "like")
                      : Is(tag, "commentuser") || Is(tag, "comment"));
    };
    std::unordered_set<std::string> seen;
    bool inList = false, inItem = false;
    size_t pos = 0;
    Tag tag;
    Interaction user;
    while (NextTag(xml, pos, tag)) {
        if (tag.empty) continue;
        if (list(tag.name)) {
            if (tag.closing && inList) break;
            inList = !tag.closing;
            continue;
        }
        if (!inList) continue;
        if (item(tag.name)) {
            if (tag.closing && inItem && (!user.username.empty() || !user.nickname.empty())) {
                // A WeChat account can only like a post once. Nicknames alone
                // are not IDs, so two different contacts may share a nickname.
                if (!likes || user.username.empty() || seen.insert(user.username).second) visit(user);
            }
            inItem = !tag.closing;
            user = {};
            continue;
        }
        if (!inItem || tag.closing) continue;
        auto value = [&]() { return ValueAt(xml, pos); };
        if (Is(tag.name, "username")) user.username = value();
        else if (Is(tag.name, "nickname")) user.nickname = value();
        else if (!likes) {
            if (Is(tag.name, "id") || Is(tag.name, "cmtid") || Is(tag.name, "commentid")) user.id = value();
            else if (Is(tag.name, "content")) user.content = value();
            else if (Is(tag.name, "createtime")) user.createTime = std::strtoll(value().c_str(), nullptr, 10);
            else if (Is(tag.name, "refcommentid") || Is(tag.name, "replycommentid")) user.refId = value();
            else if (Is(tag.name, "refusername")) user.refUsername = value();
            else if (Is(tag.name, "refnickname") || Is(tag.name, "replynickname")) user.refNickname = value();
        }
    }
}

} // namespace weflow::sns
