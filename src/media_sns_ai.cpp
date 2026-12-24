#include "internal.hpp"
#include "sns_interactions.hpp"

namespace weflow {

namespace {

std::vector<std::shared_ptr<WCDB::Database>> FindMediaDatabases(AccountContext& ctx) {
    std::lock_guard<std::recursive_mutex> lock(ctx.mutex);
    std::vector<std::shared_ptr<WCDB::Database>> result;
    fs::path base(ctx.db_storage_dir);
    for (const char* sub : {"media", "message"}) {
        fs::path dir = base / sub;
        std::error_code ec;
        if (!fs::exists(dir, ec) || !fs::is_directory(dir, ec)) continue;
        for (auto it = fs::recursive_directory_iterator(dir, ec);
             it != fs::recursive_directory_iterator(); it.increment(ec)) {
            if (ec || !it->is_regular_file(ec)) continue;
            std::string fname = ToLower(it->path().filename().string());
            if (fname.rfind("media_", 0) == 0 && fname.size() > 9 && fname.substr(fname.size() - 3) == ".db") {
                if (auto db = OpenEncryptedDb(ctx, it->path().string(), false)) {
                    result.push_back(db);
                }
            }
        }
    }
    return result;
}

bool QueryVoiceRecord(
    AccountContext& ctx,
    int64_t serverId,
    int64_t localId,
    std::vector<uint8_t>& outBytes,
    int64_t& outDataSize,
    int64_t& outCreateTime) {
    auto mediaDbs = FindMediaDatabases(ctx);
    for (const auto& db : mediaDbs) {
        WCDB::Handle dbHandle = db->getHandle();
        std::vector<std::string> tables;
        WCDB::Statement tstmt = MakeRawStatement(
            "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'VoiceInfo%'");
        if (dbHandle.prepare(tstmt)) {
            while (dbHandle.step()) {
                WCDB::Value v = dbHandle.getValue(0);
                if (!v.isNull()) tables.push_back(static_cast<std::string>(v.textValue()));
            }
            dbHandle.finalize();
        }
        for (const auto& tbl : tables) {
            std::ostringstream sql;
            sql << "SELECT voice_data, data_size, create_time FROM " << tbl << " WHERE ";
            if (serverId != 0) {
                sql << "svr_id = " << serverId;
                if (localId > 0) sql << " OR local_id = " << localId;
            } else {
                sql << "local_id = " << localId;
            }
            sql << " LIMIT 1";
            WCDB::Statement stmt = MakeRawStatement(sql.str());
            if (dbHandle.prepare(stmt)) {
                if (dbHandle.step()) {
                    WCDB::Value bv = dbHandle.getValue(0);
                    if (bv.getType() == WCDB::Value::Type::BLOB) {
                        WCDB::Data d = bv.blobValue();
                        outBytes.assign(d.buffer(), d.buffer() + d.size());
                        outDataSize = dbHandle.getValue(1).isNull()
                            ? static_cast<int64_t>(outBytes.size())
                            : dbHandle.getValue(1).intValue();
                        outCreateTime = dbHandle.getValue(2).intValue();
                        dbHandle.finalize();
                        return true;
                    }
                }
                dbHandle.finalize();
            }
        }
    }
    return false;
}

std::string ToHex(const std::vector<uint8_t>& data) {
    static const char hexChars[] = "0123456789abcdef";
    std::string s;
    s.reserve(data.size() * 2);
    for (uint8_t b : data) {
        s.push_back(hexChars[(b >> 4) & 0x0F]);
        s.push_back(hexChars[b & 0x0F]);
    }
    return s;
}

std::string ExtractXmlTag(const std::string& xml, const std::string& tag, size_t startPos = 0, size_t* outEndPos = nullptr) {
    std::string openTag = "<" + tag;
    size_t open = xml.find(openTag, startPos);
    auto isExactTag = [&](size_t at) {
        size_t after = at + openTag.size();
        return after < xml.size() &&
            (xml[after] == '>' || xml[after] == '/' || xml[after] == ' ' ||
             xml[after] == '\t' || xml[after] == '\r' || xml[after] == '\n');
    };
    while (open != std::string::npos && !isExactTag(open)) {
        open = xml.find(openTag, open + openTag.size());
    }
    if (open == std::string::npos) return "";
    size_t tagEnd = xml.find('>', open);
    if (tagEnd == std::string::npos) return "";
    if (tagEnd > open && xml[tagEnd - 1] == '/') {
        if (outEndPos) *outEndPos = tagEnd + 1;
        return "";
    }
    std::string closeTag = "</" + tag + ">";
    size_t close = xml.find(closeTag, tagEnd);
    // LivePhoto can contain a nested <media>; do not end the parent at its close.
    if (tag == "media") {
        size_t nested = xml.find(openTag, tagEnd + 1);
        while (close != std::string::npos && nested != std::string::npos && nested < close) {
            size_t nestedEnd = xml.find('>', nested);
            if (nestedEnd == std::string::npos) return "";
            if (isExactTag(nested) && xml[nestedEnd - 1] != '/') {
                close = xml.find(closeTag, close + closeTag.size());
            }
            nested = xml.find(openTag, nestedEnd + 1);
        }
    }
    if (close == std::string::npos) return "";
    if (outEndPos) *outEndPos = close + closeTag.size();
    return xml.substr(tagEnd + 1, close - tagEnd - 1);
}

std::string ExtractXmlAttr(const std::string& xml, const std::string& attr, size_t startPos = 0) {
    std::string t1 = attr + "=\"";
    size_t p = xml.find(t1, startPos);
    char quote = '"';
    if (p == std::string::npos) {
        std::string t2 = attr + "='";
        p = xml.find(t2, startPos);
        quote = '\'';
        if (p == std::string::npos) return "";
        p += t2.size();
    } else {
        p += t1.size();
    }
    size_t end = xml.find(quote, p);
    if (end == std::string::npos) return "";
    return xml.substr(p, end - p);
}

struct ExtractedMedia {
    std::string url;
    std::string thumb;
    std::string md5;
    std::string token;
    std::string thumbToken;
    std::string key;
    std::string encIdx;
    struct LivePhotoData {
        std::string url;
        std::string thumb;
        std::string md5;
        std::string token;
        std::string thumbToken;
        std::string key;
        std::string encIdx;
    };
    std::optional<LivePhotoData> livePhoto;
};

void ParseMediaList(const std::string& xml, std::vector<ExtractedMedia>& outMedias) {
    size_t pos = 0;
    while (true) {
        size_t nextEnd = 0;
        std::string mediaXml = ExtractXmlTag(xml, "media", pos, &nextEnd);
        if (mediaXml.empty() && nextEnd == 0) break;
        pos = (nextEnd > pos) ? nextEnd : (pos + 7);

        ExtractedMedia m;
        size_t urlTagPos = mediaXml.find("<url");
        if (urlTagPos != std::string::npos) {
            size_t endUrlTag = mediaXml.find('>', urlTagPos);
            if (endUrlTag != std::string::npos) {
                std::string header = mediaXml.substr(urlTagPos, endUrlTag - urlTagPos);
                m.token = ExtractXmlAttr(header, "token");
                m.key = ExtractXmlAttr(header, "key");
                m.md5 = ExtractXmlAttr(header, "md5");
                m.encIdx = ExtractXmlAttr(header, "enc_idx");
                if (m.encIdx.empty()) m.encIdx = ExtractXmlAttr(header, "encIdx");
            }
        }
        m.url = ExtractXmlTag(mediaXml, "url");

        size_t thumbTagPos = mediaXml.find("<thumb");
        if (thumbTagPos != std::string::npos) {
            size_t endThumbTag = mediaXml.find('>', thumbTagPos);
            if (endThumbTag != std::string::npos) {
                std::string header = mediaXml.substr(thumbTagPos, endThumbTag - thumbTagPos);
                m.thumbToken = ExtractXmlAttr(header, "token");
                if (m.key.empty()) m.key = ExtractXmlAttr(header, "key");
                if (m.md5.empty()) m.md5 = ExtractXmlAttr(header, "md5");
                if (m.encIdx.empty()) m.encIdx = ExtractXmlAttr(header, "enc_idx");
                if (m.encIdx.empty()) m.encIdx = ExtractXmlAttr(header, "encIdx");
            }
        }
        m.thumb = ExtractXmlTag(mediaXml, "thumb");
        // Modern clients put these on <url>/<thumb>; older data uses child tags.
        // Keep keys as strings: ISAAC seeds can exceed JavaScript's safe integers.
        if (m.md5.empty()) m.md5 = ExtractXmlTag(mediaXml, "md5");
        if (m.key.empty()) m.key = ExtractXmlTag(mediaXml, "key");

        size_t lpPos = mediaXml.find("<LivePhoto");
        if (lpPos != std::string::npos) {
            std::string lpXml = ExtractXmlTag(mediaXml, "LivePhoto", lpPos);
            if (!lpXml.empty()) {
                std::string subMedia = ExtractXmlTag(lpXml, "media");
                ExtractedMedia::LivePhotoData lpd;
                size_t lUrlPos = subMedia.find("<url");
                if (lUrlPos != std::string::npos) {
                    size_t endLUrl = subMedia.find('>', lUrlPos);
                    if (endLUrl != std::string::npos) {
                        std::string h = subMedia.substr(lUrlPos, endLUrl - lUrlPos);
                        lpd.token = ExtractXmlAttr(h, "token");
                        lpd.key = ExtractXmlAttr(h, "key");
                        lpd.md5 = ExtractXmlAttr(h, "md5");
                        lpd.encIdx = ExtractXmlAttr(h, "enc_idx");
                        if (lpd.encIdx.empty()) lpd.encIdx = ExtractXmlAttr(h, "encIdx");
                    }
                }
                size_t lThumbPos = subMedia.find("<thumb");
                if (lThumbPos != std::string::npos) {
                    size_t endLThumb = subMedia.find('>', lThumbPos);
                    if (endLThumb != std::string::npos) {
                        std::string h = subMedia.substr(lThumbPos, endLThumb - lThumbPos);
                        lpd.thumbToken = ExtractXmlAttr(h, "token");
                        if (lpd.key.empty()) lpd.key = ExtractXmlAttr(h, "key");
                        if (lpd.md5.empty()) lpd.md5 = ExtractXmlAttr(h, "md5");
                        if (lpd.encIdx.empty()) lpd.encIdx = ExtractXmlAttr(h, "enc_idx");
                        if (lpd.encIdx.empty()) lpd.encIdx = ExtractXmlAttr(h, "encIdx");
                    }
                }
                lpd.url = ExtractXmlTag(subMedia, "url");
                lpd.thumb = ExtractXmlTag(subMedia, "thumb");
                if (lpd.md5.empty()) lpd.md5 = ExtractXmlTag(subMedia, "md5");
                if (lpd.key.empty()) lpd.key = ExtractXmlTag(subMedia, "key");
                m.livePhoto = lpd;
            }
        }

        outMedias.push_back(std::move(m));
    }
}

std::string SerializeSnsPost(
    const std::string& tid,
    const std::string& username,
    const std::string& rawXml,
    int64_t fallbackCreateTime) {
    std::ostringstream oss;
    oss << "{\"tid\":\"" << weflow::EscapeJson(tid) << "\","
        << "\"id\":\"" << weflow::EscapeJson(tid) << "\",";

    auto nickname = sns::AuthorField(rawXml, "nickname");
    oss << "\"username\":\"" << weflow::EscapeJson(username) << "\",";
    oss << "\"nickname\":\"" << weflow::EscapeJson(nickname) << "\",";

    int64_t cTime = fallbackCreateTime;
    oss << "\"createTime\":" << cTime << ",";

    auto contentDesc = sns::Text(ExtractXmlTag(rawXml, "contentDesc"));
    oss << "\"contentDesc\":\"" << weflow::EscapeJson(contentDesc) << "\",";

    auto styleStr = sns::Text(ExtractXmlTag(rawXml, "contentStyle"));
    int32_t type = styleStr.empty() ? 1 : static_cast<int32_t>(std::strtol(styleStr.c_str(), nullptr, 10));
    oss << "\"type\":" << type << ",";

    std::string mediaListXml = ExtractXmlTag(rawXml, "mediaList");
    std::vector<ExtractedMedia> medias;
    if (!mediaListXml.empty()) {
        ParseMediaList(mediaListXml, medias);
    }
    oss << "\"media\":[";
    for (size_t i = 0; i < medias.size(); ++i) {
        if (i > 0) oss << ",";
        const auto& m = medias[i];
        oss << "{\"url\":\"" << weflow::EscapeJson(m.url) << "\","
            << "\"thumb\":\"" << weflow::EscapeJson(m.thumb) << "\","
            << "\"md5\":\"" << weflow::EscapeJson(m.md5) << "\","
            << "\"token\":\"" << weflow::EscapeJson(m.token) << "\","
            << "\"thumbToken\":\"" << weflow::EscapeJson(m.thumbToken) << "\","
            << "\"key\":\"" << weflow::EscapeJson(m.key) << "\","
            << "\"encIdx\":\"" << weflow::EscapeJson(m.encIdx) << "\"";
        if (m.livePhoto.has_value()) {
            const auto& lp = *m.livePhoto;
            oss << ",\"livePhoto\":{"
                << "\"url\":\"" << weflow::EscapeJson(lp.url) << "\","
                << "\"thumb\":\"" << weflow::EscapeJson(lp.thumb) << "\","
                << "\"md5\":\"" << weflow::EscapeJson(lp.md5) << "\","
                << "\"token\":\"" << weflow::EscapeJson(lp.token) << "\","
                << "\"thumbToken\":\"" << weflow::EscapeJson(lp.thumbToken) << "\","
                << "\"key\":\"" << weflow::EscapeJson(lp.key) << "\","
                << "\"encIdx\":\"" << weflow::EscapeJson(lp.encIdx) << "\"}";
        }
        oss << "}";
    }
    oss << "],";

    // WeFlow's renderer and exporters expect display strings, while ranking
    // needs stable account IDs to keep namesakes separate across posts.
    std::ostringstream identities;
    oss << "\"likes\":[";
    bool firstLike = true;
    sns::Interactions(rawXml, true, [&](const sns::Interaction& user) {
        if (!firstLike) {
            oss << ',';
            identities << ',';
        }
        firstLike = false;
        oss << '"' << EscapeJson(user.nickname.empty() ? user.username : user.nickname) << '"';
        identities << "{\"username\":\"" << EscapeJson(user.username)
                   << "\",\"nickname\":\"" << EscapeJson(user.nickname) << "\"}";
    });
    oss << "],\"likeUsers\":[" << identities.str() << "],\"comments\":[";
    bool firstComment = true;
    sns::Interactions(rawXml, false, [&](const sns::Interaction& user) {
        if (!firstComment) oss << ',';
        firstComment = false;
        oss << "{\"id\":\"" << EscapeJson(user.id) << "\","
            << "\"username\":\"" << EscapeJson(user.username) << "\","
            << "\"nickname\":\"" << EscapeJson(user.nickname) << "\","
            << "\"content\":\"" << EscapeJson(user.content) << "\","
            << "\"createTime\":" << user.createTime << ","
            << "\"refCommentId\":\"" << EscapeJson(user.refId) << "\","
            << "\"refUsername\":\"" << EscapeJson(user.refUsername) << "\","
            << "\"refNickname\":\"" << EscapeJson(user.refNickname) << "\"}";
    });
    oss << "],";

    oss << "\"rawXml\":\"" << weflow::EscapeJson(rawXml) << "\"}";
    return oss.str();
}

int64_t PostTime(const std::string& xml, int64_t fallback) {
    auto ts = fallback;
    if (ts <= 0) {
        auto text = sns::Text(ExtractXmlTag(xml, "createTime"));
        ts = std::strtoll(text.c_str(), nullptr, 10);
    }
    return ts >= 1000000000000LL ? ts / 1000 : ts;
}

// The feed, count and annual API must use the same filters on both the
// older XML-only schema and the schema with a timestamp column.
struct TimelineFilter {
    std::vector<std::string> users;
    std::string keyword;
    int64_t start;
    int64_t end;

    TimelineFilter(const char* usernames, const char* search, int64_t from, int64_t to)
        : users(report::Identifiers(usernames)), keyword(search ? search : ""), start(from), end(to) {}
};

template <typename Visit>
int64_t ScanTimeline(WCDB::Handle& db, const TimelineFilter& filter, int limit, int offset,
                     bool countOnly, Visit visit) {
    std::string author = "user_name", time;
    if (!db.prepare(MakeRawStatement("PRAGMA table_info(SnsTimeLine)")))
        throw std::runtime_error("Cannot read timeline schema");
    while (db.step()) {
        auto name = ToLower(static_cast<std::string>(db.getValue(1).textValue()));
        if (name == "username") author = name;
        if (name == "create_time" || name == "createtime") time = name;
    }
    db.finalize();

    const bool byTime = filter.start > 0 || filter.end > 0;
    const bool checkXml = byTime || !filter.keyword.empty();
    const bool fastCount = countOnly && !checkXml;
    std::ostringstream sql;
    if (fastCount) sql << "SELECT COUNT(*)";
    else sql << "SELECT tid, " << author << ", content, " << (time.empty() ? "0" : time);
    sql << " FROM SnsTimeLine WHERE 1=1";
    if (!filter.users.empty()) {
        sql << " AND " << author << " IN (";
        bool first = true;
        for (const auto& user : filter.users) {
            if (!first) sql << ',';
            first = false;
            sql << "'" << EscapeSqlLiteral(user) << "'";
        }
        sql << ')';
    }
    if (limit > 0) {
        sql << " ORDER BY tid DESC";
        if (!checkXml) sql << " LIMIT " << limit << " OFFSET " << offset;
    }
    if (!db.prepare(MakeRawStatement(sql.str()))) throw std::runtime_error("Cannot query timeline");
    int64_t count = 0;
    while (true) {
        if (!db.rawStep()) {
            db.finalize();
            throw std::runtime_error("Cannot read timeline");
        }
        if (db.done()) break;
        if (fastCount) {
            count = db.getValue(0).intValue();
            break;
        }
        int64_t columnTime = time.empty() ? 0 : db.getValue(3).intValue();
        auto inRange = [&](int64_t ts) {
            return (filter.start <= 0 || ts >= filter.start) && (filter.end <= 0 || ts <= filter.end);
        };
        if (byTime && columnTime > 0) {
            if (!inRange(PostTime({}, columnTime))) continue;
            if (countOnly && filter.keyword.empty()) {
                ++count;
                continue;
            }
        }
        auto xml = report::ReadText(db.getValue(2));
        int64_t ts = PostTime(xml, columnTime);
        if (!inRange(ts) || (!filter.keyword.empty() && xml.find(filter.keyword) == std::string::npos)) continue;
        if (checkXml && offset > 0) {
            --offset;
            continue;
        }
        if (!countOnly) {
            auto id = db.getValue(0);
            auto user = db.getValue(1);
            std::string tid = id.getType() == WCDB::Value::Type::Integer ? std::to_string(id.intValue())
                : static_cast<std::string>(id.textValue());
            auto name = user.isNull() ? std::string{} : static_cast<std::string>(user.textValue());
            if (name.empty()) name = sns::AuthorField(xml, "username");
            visit(tid, name, xml, ts);
        }
        ++count;
        if (limit > 0 && count >= limit) break;
    }
    db.finalize();
    return count;
}

} // namespace

} // namespace weflow

extern "C" {

// ============================================================================
// Hardlinks (Image & Video)
// ============================================================================

WCDB_API int32_t wcdb_resolve_image_hardlink(
    int64_t handle, const char* md5, const char* accountDir, char** outJson) {
    if (!md5 || !outJson) return -1;
    *outJson = nullptr;
    auto ctx = weflow::GetAccount(handle);
    if (!ctx) return -1;

    try {
        std::lock_guard<std::recursive_mutex> lock(ctx->mutex);
        auto hlDb = weflow::ResolveDbByKindOrPath(*ctx, "hardlink");
        if (!hlDb) {
            *outJson = weflow::AllocCString("{}");
            return 0;
        }
        WCDB::Handle dbHandle = hlDb->getHandle();
        std::string infoTable, dirTable;
        {
            WCDB::Statement s1 = weflow::MakeRawStatement(
                "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'image_hardlink_info%' ORDER BY name DESC LIMIT 1");
            if (dbHandle.prepare(s1)) {
                if (dbHandle.step() && !dbHandle.getValue(0).isNull()) {
                    infoTable = static_cast<std::string>(dbHandle.getValue(0).textValue());
                }
                dbHandle.finalize();
            }
            WCDB::Statement s2 = weflow::MakeRawStatement(
                "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'dir2id%' LIMIT 1");
            if (dbHandle.prepare(s2)) {
                if (dbHandle.step() && !dbHandle.getValue(0).isNull()) {
                    dirTable = static_cast<std::string>(dbHandle.getValue(0).textValue());
                }
                dbHandle.finalize();
            }
        }
        if (infoTable.empty()) {
            *outJson = weflow::AllocCString("{}");
            return 0;
        }
        std::string sql = "SELECT dir1, dir2, file_name FROM " + infoTable +
                          " WHERE lower(md5) = lower('" + weflow::EscapeSqlLiteral(md5) + "') LIMIT 1";
        WCDB::Statement stmt = weflow::MakeRawStatement(sql);
        int64_t dir1Id = 0, dir2Id = 0;
        std::string dir1Str, dir2Str, fileName;
        bool found = false;
        if (dbHandle.prepare(stmt)) {
            if (dbHandle.step()) {
                WCDB::Value v0 = dbHandle.getValue(0);
                WCDB::Value v1 = dbHandle.getValue(1);
                WCDB::Value v2 = dbHandle.getValue(2);
                if (v0.getType() == WCDB::Value::Type::Integer) dir1Id = v0.intValue();
                else if (!v0.isNull()) dir1Str = static_cast<std::string>(v0.textValue());
                if (v1.getType() == WCDB::Value::Type::Integer) dir2Id = v1.intValue();
                else if (!v1.isNull()) dir2Str = static_cast<std::string>(v1.textValue());
                if (!v2.isNull()) fileName = static_cast<std::string>(v2.textValue());
                found = !fileName.empty();
            }
            dbHandle.finalize();
        }
        if (!found) {
            *outJson = weflow::AllocCString("{}");
            return 0;
        }
        auto resolveDirId = [&](int64_t rowid) -> std::string {
            if (rowid <= 0 || dirTable.empty()) return "";
            std::string dsql = "SELECT username FROM " + dirTable + " WHERE rowid = " + std::to_string(rowid) + " LIMIT 1";
            WCDB::Statement ds = weflow::MakeRawStatement(dsql);
            std::string res;
            if (dbHandle.prepare(ds)) {
                if (dbHandle.step() && !dbHandle.getValue(0).isNull()) {
                    res = static_cast<std::string>(dbHandle.getValue(0).textValue());
                }
                dbHandle.finalize();
            }
            return res;
        };
        if (dir1Str.empty() && dir1Id > 0) dir1Str = resolveDirId(dir1Id);
        if (dir2Str.empty() && dir2Id > 0) dir2Str = resolveDirId(dir2Id);

        std::string rootDir = (accountDir && accountDir[0] != '\0') ? std::string(accountDir) : ctx->account_root_dir;
        std::filesystem::path fullPath = std::filesystem::path(rootDir) / "msg" / "attach" /
                                         dir1Str / dir2Str / "Img" / fileName;
        std::string hlDbPath = (std::filesystem::path(ctx->db_storage_dir) / "hardlink" / "hardlink.db").string();
        std::ostringstream oss;
        oss << "{\"hardlink_db_path\":\"" << weflow::EscapeJson(hlDbPath) << "\","
            << "\"dir1\":\"" << weflow::EscapeJson(dir1Str) << "\","
            << "\"dir2\":\"" << weflow::EscapeJson(dir2Str) << "\","
            << "\"file_name\":\"" << weflow::EscapeJson(fileName) << "\","
            << "\"full_path\":\"" << weflow::EscapeJson(fullPath.string()) << "\"}";
        *outJson = weflow::AllocCString(oss.str());
        return 0;
    } catch (const std::exception& e) {
        weflow::SetLastError("resolve_image_hardlink", -2, e.what());
        return -2;
    }
}

WCDB_API int32_t wcdb_resolve_video_hardlink_md5(
    int64_t handle, const char* md5, const char* dbPath, char** outJson) {
    if (!md5 || !outJson) return -1;
    *outJson = nullptr;
    auto ctx = weflow::GetAccount(handle);
    if (!ctx) return -1;

    try {
        std::lock_guard<std::recursive_mutex> lock(ctx->mutex);
        std::string target = (dbPath && dbPath[0] != '\0') ? std::string(dbPath) : "hardlink";
        auto hlDb = weflow::ResolveDbByKindOrPath(*ctx, target);
        if (!hlDb) {
            *outJson = weflow::AllocCString("{}");
            return 0;
        }
        WCDB::Handle dbHandle = hlDb->getHandle();
        std::string sql =
            "SELECT v.file_name, COALESCE(d1.username, CAST(v.dir1 AS TEXT)), COALESCE(d2.username, CAST(v.dir2 AS TEXT)) "
            "FROM video_hardlink_info_v4 v "
            "LEFT JOIN dir2id d1 ON v.dir1 = d1.rowid "
            "LEFT JOIN dir2id d2 ON v.dir2 = d2.rowid "
            "WHERE lower(v.md5) = lower('" + weflow::EscapeSqlLiteral(md5) + "') LIMIT 1";
        WCDB::Statement stmt = weflow::MakeRawStatement(sql);
        std::string fileName, dir1, dir2;
        if (dbHandle.prepare(stmt)) {
            if (dbHandle.step()) {
                if (!dbHandle.getValue(0).isNull()) fileName = static_cast<std::string>(dbHandle.getValue(0).textValue());
                if (!dbHandle.getValue(1).isNull()) dir1 = static_cast<std::string>(dbHandle.getValue(1).textValue());
                if (!dbHandle.getValue(2).isNull()) dir2 = static_cast<std::string>(dbHandle.getValue(2).textValue());
            }
            dbHandle.finalize();
        }
        if (fileName.empty()) {
            *outJson = weflow::AllocCString("{}");
            return 0;
        }
        std::string relPath = "msg/video/" + (dir1.empty() ? "" : (dir1 + "/")) +
                              (dir2.empty() ? "" : (dir2 + "/")) + fileName;
        std::ostringstream oss;
        oss << "{\"md5\":\"" << weflow::EscapeJson(md5) << "\","
            << "\"file_name\":\"" << weflow::EscapeJson(fileName) << "\","
            << "\"dir1\":\"" << weflow::EscapeJson(dir1) << "\","
            << "\"dir2\":\"" << weflow::EscapeJson(dir2) << "\","
            << "\"relative_path\":\"" << weflow::EscapeJson(relPath) << "\"}";
        *outJson = weflow::AllocCString(oss.str());
        return 0;
    } catch (const std::exception& e) {
        weflow::SetLastError("resolve_video_hardlink_md5", -2, e.what());
        return -2;
    }
}

// ============================================================================
// Voice Media
// ============================================================================

WCDB_API int32_t wcdb_get_voice_data(
    int64_t handle,
    const char* /*sessionId*/,
    int32_t /*createTime*/,
    int32_t localId,
    int64_t svrId,
    const char* /*candidatesJson*/,
    char** outHex) {
    if (!outHex) return -1;
    *outHex = nullptr;
    auto ctx = weflow::GetAccount(handle);
    if (!ctx) return -1;

    try {
        std::vector<uint8_t> bytes;
        int64_t dataSize = 0, ct = 0;
        if (!weflow::QueryVoiceRecord(*ctx, svrId, localId, bytes, dataSize, ct) || bytes.empty()) {
            return -2;
        }
        *outHex = weflow::AllocCString(weflow::BytesToHex(bytes.data(), bytes.size()));
        return 0;
    } catch (const std::exception& e) {
        weflow::SetLastError("get_voice_data", -2, e.what());
        return -2;
    }
}

WCDB_API int32_t wcdb_get_voice_raw_data(
    int64_t handle, const char* /*sessionId*/, int64_t serverId, int64_t localId, uint8_t** outBuf, int32_t* outLen) {
    if (!outBuf || !outLen) return -1;
    *outBuf = nullptr;
    *outLen = 0;
    auto ctx = weflow::GetAccount(handle);
    if (!ctx) return -1;

    try {
        std::vector<uint8_t> bytes;
        int64_t dataSize = 0, createTime = 0;
        if (!weflow::QueryVoiceRecord(*ctx, serverId, localId, bytes, dataSize, createTime) || bytes.empty()) {
            return -2;
        }
        uint8_t* buf = static_cast<uint8_t*>(std::malloc(bytes.size()));
        if (!buf) return -3;
        std::memcpy(buf, bytes.data(), bytes.size());
        *outBuf = buf;
        *outLen = static_cast<int32_t>(bytes.size());
        return 0;
    } catch (const std::exception& e) {
        weflow::SetLastError("get_voice_raw_data", -2, e.what());
        return -2;
    }
}

// ============================================================================
// Emoticons
// ============================================================================

WCDB_API int32_t wcdb_get_emoticon_info(int64_t handle, const char* md5, char** outJson) {
    if (!md5 || !outJson) return -1;
    *outJson = nullptr;
    auto ctx = weflow::GetAccount(handle);
    if (!ctx) return -1;

    try {
        auto emoDb = weflow::ResolveDbByKindOrPath(*ctx, "emoticon");
        if (!emoDb) {
            *outJson = weflow::AllocCString("{}");
            return 0;
        }
        WCDB::Handle dbHandle = emoDb->getHandle();
        for (const char* tbl : {"kNonStoreEmoticonTable", "CustomEmoticon"}) {
            std::string sql = std::string("SELECT md5, cdn_url, encrypt_url, aes_key, thumb_url, extern_url, extern_md5 "
                                          "FROM ") + tbl +
                              " WHERE lower(md5) = lower('" + weflow::EscapeSqlLiteral(md5) + "') LIMIT 1";
            WCDB::Statement stmt = weflow::MakeRawStatement(sql);
            if (dbHandle.prepare(stmt)) {
                if (dbHandle.step()) {
                    auto gs = [&dbHandle](int idx) -> std::string {
                        WCDB::Value v = dbHandle.getValue(idx);
                        return v.isNull() ? "" : static_cast<std::string>(v.textValue());
                    };
                    std::ostringstream oss;
                    oss << "{\"md5\":\"" << weflow::EscapeJson(gs(0)) << "\","
                        << "\"cdn_url\":\"" << weflow::EscapeJson(gs(1)) << "\","
                        << "\"encrypt_url\":\"" << weflow::EscapeJson(gs(2)) << "\","
                        << "\"aes_key\":\"" << weflow::EscapeJson(gs(3)) << "\","
                        << "\"thumb_url\":\"" << weflow::EscapeJson(gs(4)) << "\","
                        << "\"extern_url\":\"" << weflow::EscapeJson(gs(5)) << "\","
                        << "\"extern_md5\":\"" << weflow::EscapeJson(gs(6)) << "\"}";
                    dbHandle.finalize();
                    *outJson = weflow::AllocCString(oss.str());
                    return 0;
                }
                dbHandle.finalize();
            }
        }
        *outJson = weflow::AllocCString("{}");
        return 0;
    } catch (const std::exception& e) {
        weflow::SetLastError("get_emoticon_info", -2, e.what());
        return -2;
    }
}

WCDB_API int32_t wcdb_get_custom_emoticons(
    int64_t handle, int32_t typeFilter, int32_t limit, int32_t offset, char** outJson) {
    if (!outJson) return -1;
    *outJson = nullptr;
    auto ctx = weflow::GetAccount(handle);
    if (!ctx) return -1;

    try {
        auto emoDb = weflow::ResolveDbByKindOrPath(*ctx, "emoticon");
        if (!emoDb) {
            *outJson = weflow::AllocCString("[]");
            return 0;
        }
        int32_t lim = (limit > 0) ? limit : 200;
        int32_t off = (offset >= 0) ? offset : 0;
        WCDB::Handle dbHandle = emoDb->getHandle();
        std::ostringstream oss;
        oss << "[";
        bool first = true;
        for (const char* tbl : {"kNonStoreEmoticonTable", "CustomEmoticon"}) {
            std::ostringstream sql;
            sql << "SELECT md5, type, cdn_url, encrypt_url, aes_key, thumb_url, extern_url, package_id FROM " << tbl;
            if (typeFilter >= 0) sql << " WHERE type = " << typeFilter;
            sql << " LIMIT " << lim << " OFFSET " << off;
            WCDB::Statement stmt = weflow::MakeRawStatement(sql.str());
            if (dbHandle.prepare(stmt)) {
                while (dbHandle.step()) {
                    auto gs = [&dbHandle](int idx) -> std::string {
                        WCDB::Value v = dbHandle.getValue(idx);
                        return v.isNull() ? "" : static_cast<std::string>(v.textValue());
                    };
                    if (!first) oss << ",";
                    first = false;
                    oss << "{\"md5\":\"" << weflow::EscapeJson(gs(0)) << "\","
                        << "\"type\":" << dbHandle.getValue(1).intValue() << ","
                        << "\"cdn_url\":\"" << weflow::EscapeJson(gs(2)) << "\","
                        << "\"encrypt_url\":\"" << weflow::EscapeJson(gs(3)) << "\","
                        << "\"aes_key\":\"" << weflow::EscapeJson(gs(4)) << "\","
                        << "\"thumb_url\":\"" << weflow::EscapeJson(gs(5)) << "\","
                        << "\"extern_url\":\"" << weflow::EscapeJson(gs(6)) << "\","
                        << "\"package_id\":\"" << weflow::EscapeJson(gs(7)) << "\"}";
                }
                dbHandle.finalize();
                break;
            }
        }
        oss << "]";
        *outJson = weflow::AllocCString(oss.str());
        return 0;
    } catch (const std::exception& e) {
        weflow::SetLastError("get_custom_emoticons", -2, e.what());
        return -2;
    }
}

WCDB_API int32_t wcdb_get_emoticon_packages(int64_t handle, int32_t limit, int32_t offset, char** outJson) {
    if (!outJson) return -1;
    *outJson = nullptr;
    auto ctx = weflow::GetAccount(handle);
    if (!ctx) return -1;

    try {
        auto emoDb = weflow::ResolveDbByKindOrPath(*ctx, "emoticon");
        if (!emoDb) {
            *outJson = weflow::AllocCString("[]");
            return 0;
        }
        int32_t lim = (limit > 0) ? limit : 100;
        int32_t off = (offset >= 0) ? offset : 0;
        WCDB::Handle dbHandle = emoDb->getHandle();
        std::ostringstream sql;
        sql << "SELECT package_id, pack_name, icon_url FROM EmoticonPackage LIMIT " << lim << " OFFSET " << off;
        WCDB::Statement stmt = weflow::MakeRawStatement(sql.str());
        std::ostringstream oss;
        oss << "[";
        bool first = true;
        if (dbHandle.prepare(stmt)) {
            while (dbHandle.step()) {
                auto gs = [&dbHandle](int idx) -> std::string {
                    WCDB::Value v = dbHandle.getValue(idx);
                    return v.isNull() ? "" : static_cast<std::string>(v.textValue());
                };
                if (!first) oss << ",";
                first = false;
                oss << "{\"package_id\":\"" << weflow::EscapeJson(gs(0)) << "\","
                    << "\"pack_name\":\"" << weflow::EscapeJson(gs(1)) << "\","
                    << "\"icon_url\":\"" << weflow::EscapeJson(gs(2)) << "\"}";
            }
            dbHandle.finalize();
        }
        oss << "]";
        *outJson = weflow::AllocCString(oss.str());
        return 0;
    } catch (const std::exception& e) {
        weflow::SetLastError("get_emoticon_packages", -2, e.what());
        return -2;
    }
}

WCDB_API int32_t wcdb_add_custom_emoticon(int64_t handle, const char* emoticonJson, char** outJson) {
    if (!emoticonJson || !outJson) return -1;
    *outJson = nullptr;
    auto ctx = weflow::GetAccount(handle);
    if (!ctx) return -1;

    try {
        auto emoDb = weflow::ResolveDbByKindOrPath(*ctx, "emoticon");
        if (!emoDb) {
            *outJson = weflow::AllocCString("{\"success\":false,\"error\":\"emoticon_db_not_found\"}");
            return 0;
        }
        std::string j(emoticonJson);
        std::string md5 = weflow::ParseJsonStringField(j, "md5");
        std::string cdnUrl = weflow::ParseJsonStringField(j, "cdn_url");
        std::string aesKey = weflow::ParseJsonStringField(j, "aes_key");
        int64_t type = weflow::ParseJsonIntField(j, "type", 1);
        if (md5.empty()) {
            *outJson = weflow::AllocCString("{\"success\":false,\"error\":\"missing_md5\"}");
            return 0;
        }
        WCDB::Handle dbHandle = emoDb->getHandle();
        std::ostringstream sql;
        sql << "INSERT OR REPLACE INTO kNonStoreEmoticonTable (md5, type, cdn_url, aes_key) VALUES ('"
            << weflow::EscapeSqlLiteral(md5) << "', " << type << ", '"
            << weflow::EscapeSqlLiteral(cdnUrl) << "', '"
            << weflow::EscapeSqlLiteral(aesKey) << "')";
        bool ok = dbHandle.asHandleOperation()->execute(weflow::MakeRawStatement(sql.str()));
        *outJson = weflow::AllocCString(ok ? "{\"success\":true}" : "{\"success\":false,\"error\":\"insert_failed\"}");
        return 0;
    } catch (const std::exception& e) {
        weflow::SetLastError("add_custom_emoticon", -2, e.what());
        return -2;
    }
}

WCDB_API int32_t wcdb_delete_custom_emoticon(int64_t handle, const char* md5, char** outJson) {
    if (!md5 || !outJson) return -1;
    *outJson = nullptr;
    auto ctx = weflow::GetAccount(handle);
    if (!ctx) return -1;

    try {
        auto emoDb = weflow::ResolveDbByKindOrPath(*ctx, "emoticon");
        if (!emoDb) {
            *outJson = weflow::AllocCString("{\"success\":false,\"error\":\"emoticon_db_not_found\"}");
            return 0;
        }
        WCDB::Handle dbHandle = emoDb->getHandle();
        std::string sql = "DELETE FROM kNonStoreEmoticonTable WHERE lower(md5) = lower('" +
                          weflow::EscapeSqlLiteral(md5) + "')";
        bool ok = dbHandle.asHandleOperation()->execute(weflow::MakeRawStatement(sql));
        *outJson = weflow::AllocCString(ok ? "{\"success\":true}" : "{\"success\":false}");
        return 0;
    } catch (const std::exception& e) {
        weflow::SetLastError("delete_custom_emoticon", -2, e.what());
        return -2;
    }
}

WCDB_API int32_t wcdb_update_custom_emoticon(
    int64_t handle, const char* md5, const char* patchJson, char** outJson) {
    if (!md5 || !patchJson || !outJson) return -1;
    *outJson = nullptr;
    auto ctx = weflow::GetAccount(handle);
    if (!ctx) return -1;

    try {
        auto emoDb = weflow::ResolveDbByKindOrPath(*ctx, "emoticon");
        if (!emoDb) {
            *outJson = weflow::AllocCString("{\"success\":false,\"error\":\"emoticon_db_not_found\"}");
            return 0;
        }
        std::string j(patchJson);
        std::string cdnUrl = weflow::ParseJsonStringField(j, "cdn_url");
        WCDB::Handle dbHandle = emoDb->getHandle();
        std::string sql = "UPDATE kNonStoreEmoticonTable SET cdn_url = '" +
                          weflow::EscapeSqlLiteral(cdnUrl) + "' WHERE lower(md5) = lower('" +
                          weflow::EscapeSqlLiteral(md5) + "')";
        bool ok = dbHandle.asHandleOperation()->execute(weflow::MakeRawStatement(sql));
        *outJson = weflow::AllocCString(ok ? "{\"success\":true}" : "{\"success\":false}");
        return 0;
    } catch (const std::exception& e) {
        weflow::SetLastError("update_custom_emoticon", -2, e.what());
        return -2;
    }
}

// ============================================================================
// Emoticon Captions & Voice Data Batch
// ============================================================================

WCDB_API int32_t wcdb_get_emoticon_caption(
    int64_t handle, const char* dbPath, const char* md5, char** outCaption) {
    if (!outCaption) return -1;
    *outCaption = nullptr;
    if (!md5 || md5[0] == '\0') {
        *outCaption = weflow::AllocCString("");
        return 0;
    }
    auto ctx = weflow::GetAccount(handle);
    if (!ctx) return -1;

    try {
        std::string target = (dbPath && dbPath[0] != '\0') ? std::string(dbPath) : "emoticon";
        auto emoDb = weflow::ResolveDbByKindOrPath(*ctx, target);
        if (!emoDb) {
            *outCaption = weflow::AllocCString("");
            return 0;
        }
        WCDB::Handle dbHandle = emoDb->getHandle();
        std::string sql = "SELECT caption_ FROM kStoreEmoticonCaptionsTable WHERE lower(md5_) = lower('" +
                          weflow::EscapeSqlLiteral(md5) + "') LIMIT 1";
        WCDB::Statement stmt = weflow::MakeRawStatement(sql);
        std::string caption;
        if (dbHandle.prepare(stmt)) {
            if (dbHandle.step()) {
                WCDB::Value v = dbHandle.getValue(0);
                if (!v.isNull()) caption = static_cast<std::string>(v.textValue());
            }
            dbHandle.finalize();
        }
        *outCaption = weflow::AllocCString(caption);
        return 0;
    } catch (const std::exception& e) {
        weflow::SetLastError("get_emoticon_caption", -2, e.what());
        *outCaption = weflow::AllocCString("");
        return 0;
    }
}

WCDB_API int32_t wcdb_get_emoticon_caption_strict(
    int64_t handle, const char* md5, char** outCaption) {
    return wcdb_get_emoticon_caption(handle, nullptr, md5, outCaption);
}

WCDB_API int32_t wcdb_get_voice_data_batch(int64_t handle, const char* requestsJson, char** outJson) {
    if (!outJson) return -1;
    *outJson = nullptr;
    if (!requestsJson) {
        *outJson = weflow::AllocCString("[]");
        return 0;
    }
    auto ctx = weflow::GetAccount(handle);
    if (!ctx) return -1;

    try {
        auto reqs = weflow::ParseJsonObjectArray(requestsJson);
        std::ostringstream oss;
        oss << "[";
        for (size_t i = 0; i < reqs.size(); ++i) {
            if (i > 0) oss << ",";
            const auto& obj = reqs[i];
            int64_t localId = weflow::ParseJsonIntField(obj, "local_id", 0);
            std::string svrIdStr = weflow::ParseJsonStringField(obj, "svr_id");
            int64_t svrId = svrIdStr.empty() ? weflow::ParseJsonIntField(obj, "svr_id", 0) : std::strtoll(svrIdStr.c_str(), nullptr, 10);

            std::vector<uint8_t> bytes;
            int64_t dataSize = 0, createTime = 0;
            bool found = weflow::QueryVoiceRecord(*ctx, svrId, localId, bytes, dataSize, createTime);
            oss << "{\"index\":" << i;
            if (found && !bytes.empty()) {
                oss << ",\"hex\":\"" << weflow::ToHex(bytes) << "\"";
            }
            oss << "}";
        }
        oss << "]";
        *outJson = weflow::AllocCString(oss.str());
        return 0;
    } catch (const std::exception& e) {
        weflow::SetLastError("get_voice_data_batch", -2, e.what());
        return -2;
    }
}

// ============================================================================
// Moments / SNS (sns.db -> SnsTimeLine)
// ============================================================================

static int32_t ReadSnsTimeline(
    int64_t handle,
    int32_t limit,
    int32_t offset,
    const char* username,
    const char* keyword,
    int64_t startTime,
    int64_t endTime,
    char** outJson) {
    if (!outJson) return -1;
    *outJson = nullptr;
    auto ctx = weflow::GetAccount(handle);
    if (!ctx) return -1;

    try {
        auto snsDb = weflow::ResolveDbByKindOrPath(*ctx, "sns");
        if (!snsDb) {
            *outJson = weflow::AllocCString("[]");
            return 0;
        }

        auto db = snsDb->getHandle();
        std::ostringstream oss;
        oss << '[';
        bool first = true;
        weflow::ScanTimeline(db, {username, keyword, startTime, endTime},
                             limit > 0 ? limit : 20, std::max(0, offset), false,
            [&](const auto& id, const auto& name, const auto& xml, int64_t ts) {
                if (!first) oss << ',';
                first = false;
                oss << weflow::SerializeSnsPost(id, name, xml, ts);
            });
        oss << ']';
        *outJson = weflow::AllocCString(oss.str());
        return 0;
    } catch (const std::exception& e) {
        weflow::SetLastError("get_sns_timeline", -2, e.what());
        return -2;
    }
}

WCDB_API int32_t wcdb_get_sns_timeline(
    int64_t handle,
    int32_t limit,
    int32_t offset,
    const char* username,
    const char* keyword,
    int32_t startTime,
    int32_t endTime,
    char** outJson) {
    return ReadSnsTimeline(handle, limit, offset, username, keyword, startTime, endTime, outJson);
}

WCDB_API int32_t wcdb_get_sns_feed(
    int64_t handle,
    int32_t limit,
    int32_t offset,
    const char* usernamesJson,
    const char* keyword,
    int64_t startTime,
    int64_t endTime,
    char** outJson) {
    return ReadSnsTimeline(handle, limit, offset, usernamesJson, keyword, startTime, endTime, outJson);
}

WCDB_API int32_t wcdb_get_sns_count(
    int64_t handle,
    const char* usernamesJson,
    const char* keyword,
    int64_t startTime,
    int64_t endTime,
    int32_t* outCount) {
    if (!outCount) return -1;
    *outCount = 0;
    auto ctx = weflow::GetAccount(handle);
    if (!ctx) return -1;

    try {
        auto snsDb = weflow::ResolveDbByKindOrPath(*ctx, "sns");
        if (!snsDb) return 0;
        auto db = snsDb->getHandle();
        auto count = weflow::ScanTimeline(db, {usernamesJson, keyword, startTime, endTime}, 0, 0, true,
                                         [](const auto&, const auto&, const auto&, int64_t) {});
        *outCount = static_cast<int32_t>(std::min<int64_t>(INT32_MAX, count));
        return 0;
    } catch (const std::exception& e) {
        weflow::SetLastError("get_sns_count", -2, e.what());
        return -2;
    }
}

WCDB_API int32_t wcdb_search_sns(
    int64_t handle, const char* keyword, int32_t limit, int32_t offset, char** outJson) {
    return wcdb_get_sns_feed(handle, limit, offset, "[]", keyword, 0, 0, outJson);
}

WCDB_API int32_t wcdb_get_sns_Bounds(int64_t handle, char** outJson) {
    if (!outJson) return -1;
    *outJson = nullptr;
    auto ctx = weflow::GetAccount(handle);
    if (!ctx) return -1;

    try {
        auto snsDb = weflow::ResolveDbByKindOrPath(*ctx, "sns");
        int64_t minTid = 0, maxTid = 0, cnt = 0;
        if (snsDb) {
            WCDB::Handle dbHandle = snsDb->getHandle();
            WCDB::Statement stmt = weflow::MakeRawStatement("SELECT MIN(tid), MAX(tid), COUNT(*) FROM SnsTimeLine");
            if (dbHandle.prepare(stmt)) {
                if (dbHandle.step()) {
                    minTid = dbHandle.getValue(0).intValue();
                    maxTid = dbHandle.getValue(1).intValue();
                    cnt = dbHandle.getValue(2).intValue();
                }
                dbHandle.finalize();
            }
        }
        std::ostringstream oss;
        oss << "{\"min_tid\":" << minTid << ",\"max_tid\":" << maxTid << ",\"count\":" << cnt << "}";
        *outJson = weflow::AllocCString(oss.str());
        return 0;
    } catch (const std::exception& e) {
        weflow::SetLastError("get_sns_Bounds", -2, e.what());
        return -2;
    }
}

WCDB_API int32_t wcdb_get_sns_usernames(int64_t handle, char** outJson) {
    if (!outJson) return -1;
    *outJson = nullptr;
    auto ctx = weflow::GetAccount(handle);
    if (!ctx) return -1;

    try {
        auto snsDb = weflow::ResolveDbByKindOrPath(*ctx, "sns");
        if (!snsDb) {
            *outJson = weflow::AllocCString("[]");
            return 0;
        }
        WCDB::Handle dbHandle = snsDb->getHandle();
        std::string uCol = "user_name";
        {
            WCDB::Statement s = weflow::MakeRawStatement("PRAGMA table_info(SnsTimeLine)");
            if (dbHandle.prepare(s)) {
                while (dbHandle.step()) {
                    WCDB::Value v = dbHandle.getValue(1);
                    if (!v.isNull()) {
                        std::string c = weflow::ToLower(static_cast<std::string>(v.textValue()));
                        if (c == "username") uCol = "userName";
                    }
                }
                dbHandle.finalize();
            }
        }
        WCDB::Statement stmt = weflow::MakeRawStatement(
            "SELECT DISTINCT " + uCol + " FROM SnsTimeLine WHERE " + uCol + " IS NOT NULL AND " + uCol + " != ''");
        std::ostringstream oss;
        oss << "[";
        bool first = true;
        if (dbHandle.prepare(stmt)) {
            while (dbHandle.step()) {
                WCDB::Value v = dbHandle.getValue(0);
                if (!v.isNull()) {
                    if (!first) oss << ",";
                    first = false;
                    oss << "\"" << weflow::EscapeJson(static_cast<std::string>(v.textValue())) << "\"";
                }
            }
            dbHandle.finalize();
        }
        oss << "]";
        *outJson = weflow::AllocCString(oss.str());
        return 0;
    } catch (const std::exception& e) {
        weflow::SetLastError("get_sns_usernames", -2, e.what());
        return -2;
    }
}

WCDB_API int32_t wcdb_get_sns_export_stats(int64_t handle, const char* myWxid, char** outJson) {
    if (!outJson) return -1;
    *outJson = nullptr;
    auto ctx = weflow::GetAccount(handle);
    if (!ctx) return -1;

    try {
        auto snsDb = weflow::ResolveDbByKindOrPath(*ctx, "sns");
        if (!snsDb) {
            *outJson = weflow::AllocCString("{\"total_posts\":0,\"total_friends\":0,\"my_posts\":null}");
            return 0;
        }
        WCDB::Handle dbHandle = snsDb->getHandle();
        std::string uCol = "user_name";
        {
            WCDB::Statement s = weflow::MakeRawStatement("PRAGMA table_info(SnsTimeLine)");
            if (dbHandle.prepare(s)) {
                while (dbHandle.step()) {
                    WCDB::Value v = dbHandle.getValue(1);
                    if (!v.isNull()) {
                        std::string c = weflow::ToLower(static_cast<std::string>(v.textValue()));
                        if (c == "username") uCol = "userName";
                    }
                }
                dbHandle.finalize();
            }
        }
        int64_t totalPosts = 0;
        int64_t totalFriends = 0;
        WCDB::Statement s1 = weflow::MakeRawStatement("SELECT COUNT(*), COUNT(DISTINCT " + uCol + ") FROM SnsTimeLine WHERE " + uCol + " IS NOT NULL AND " + uCol + " != ''");
        if (dbHandle.prepare(s1)) {
            if (dbHandle.step()) {
                totalPosts = dbHandle.getValue(0).intValue();
                totalFriends = dbHandle.getValue(1).intValue();
            }
            dbHandle.finalize();
        }

        std::string targetWxid = (myWxid && myWxid[0] != '\0') ? std::string(myWxid) : ctx->my_wxid;
        std::ostringstream oss;
        oss << "{\"total_posts\":" << totalPosts
            << ",\"total_friends\":" << totalFriends;
        if (!targetWxid.empty()) {
            int64_t myPosts = 0;
            WCDB::Statement s2 = weflow::MakeRawStatement(
                "SELECT COUNT(*) FROM SnsTimeLine WHERE " + uCol + " = '" + weflow::EscapeSqlLiteral(targetWxid) + "'");
            if (dbHandle.prepare(s2)) {
                if (dbHandle.step()) myPosts = dbHandle.getValue(0).intValue();
                dbHandle.finalize();
            }
            oss << ",\"my_posts\":" << myPosts;
        } else {
            oss << ",\"my_posts\":null";
        }
        oss << "}";
        *outJson = weflow::AllocCString(oss.str());
        return 0;
    } catch (const std::exception& e) {
        weflow::SetLastError("get_sns_export_stats", -2, e.what());
        return -2;
    }
}

WCDB_API int32_t wcdb_get_sns_annual_stats(
    int64_t handle, int32_t begin, int32_t end, char** outJson) {
    if (!outJson) return -1;
    *outJson = nullptr;
    auto ctx = weflow::GetAccount(handle);
    if (!ctx) return -1;

    try {
        std::lock_guard<std::recursive_mutex> lock(ctx->mutex);
        auto snsDb = weflow::ResolveDbByKindOrPath(*ctx, "sns");
        if (!snsDb) {
            *outJson = weflow::AllocCString("{\"totalPosts\":0,\"typeCounts\":{},\"topLikers\":[],\"topLiked\":[]}");
            return 0;
        }
        WCDB::Handle dbHandle = snsDb->getHandle();
        std::string myWxid = ctx->my_wxid;
        int64_t totalPosts = 0, receivedLikes = 0, givenLikes = 0;
        std::map<int32_t, int64_t> typeCounts;
        std::map<std::string, int64_t> likerCounts;
        std::map<std::string, int64_t> likedCounts;

        weflow::ScanTimeline(dbHandle, {nullptr, nullptr, begin, end}, 0, 0, false,
            [&](const auto&, const std::string& author, const std::string& xml, int64_t) {
                if (myWxid.empty() || author.empty()) return;
                bool mine = author == myWxid;
                if (mine) {
                    ++totalPosts;
                    auto style = weflow::sns::Text(weflow::ExtractXmlTag(xml, "contentStyle"));
                    ++typeCounts[style.empty() ? 1 : std::atoi(style.c_str())];
                }
                // Most posts are by other contacts and contain no interaction by me.
                if (!mine && xml.find(myWxid) == xml.npos) return;
                weflow::sns::Interactions(xml, true, [&](const weflow::sns::Interaction& user) {
                    if (user.username.empty()) return;
                    if (mine && user.username != myWxid) {
                        ++receivedLikes;
                        ++likerCounts[user.username];
                    } else if (!mine && user.username == myWxid) {
                        ++givenLikes;
                        ++likedCounts[author];
                    }
                });
            });

        auto getTop10 = [](const std::map<std::string, int64_t>& m) {
            std::vector<std::pair<std::string, int64_t>> vec(m.begin(), m.end());
            std::sort(vec.begin(), vec.end(), [](const auto& a, const auto& b) {
                return a.second != b.second ? a.second > b.second : a.first < b.first;
            });
            if (vec.size() > 10) vec.resize(10);
            return vec;
        };
        auto topLikers = getTop10(likerCounts);
        auto topLiked = getTop10(likedCounts);

        std::ostringstream oss;
        oss << "{\"totalPosts\":" << totalPosts
            << ",\"receivedLikes\":" << receivedLikes << ",\"givenLikes\":" << givenLikes
            << ",\"typeCounts\":{";
        bool firstType = true;
        for (const auto& [t, cnt] : typeCounts) {
            if (!firstType) oss << ",";
            firstType = false;
            oss << "\"" << t << "\":" << cnt;
        }
        oss << "},\"topLikers\":[";
        for (size_t i = 0; i < topLikers.size(); ++i) {
            if (i > 0) oss << ",";
            oss << "{\"username\":\"" << weflow::EscapeJson(topLikers[i].first) << "\","
                << "\"count\":" << topLikers[i].second << "}";
        }
        oss << "],\"topLiked\":[";
        for (size_t i = 0; i < topLiked.size(); ++i) {
            if (i > 0) oss << ",";
            oss << "{\"username\":\"" << weflow::EscapeJson(topLiked[i].first) << "\","
                << "\"count\":" << topLiked[i].second << "}";
        }
        oss << "]}";
        *outJson = weflow::AllocCString(oss.str());
        return 0;
    } catch (const std::exception& e) {
        weflow::SetLastError("get_sns_annual_stats", -2, e.what());
        return -2;
    }
}

WCDB_API int32_t wcdb_get_sns_Notification(int64_t handle, int32_t /*limit*/, int32_t /*offset*/, char** outJson) {
    if (!outJson) return -1;
    *outJson = nullptr;
    auto ctx = weflow::GetAccount(handle);
    if (!ctx) return -1;
    *outJson = weflow::AllocCString("[]");
    return 0;
}

// ============================================================================
// AI Query Helpers & Stubs (wcdb_ai_*)
// ============================================================================

WCDB_API int32_t wcdb_ai_query_timeline(int64_t handle, const char* queryJson, char** outJson) {
    if (!queryJson || !outJson) return -1;
    std::string sid = weflow::ParseJsonStringField(queryJson, "session_id");
    return wcdb_get_session_timeline(handle, sid.c_str(), outJson);
}

WCDB_API int32_t wcdb_ai_query_topic_stats(int64_t handle, const char* queryJson, char** outJson) {
    if (!queryJson || !outJson) return -1;
    std::string sid = weflow::ParseJsonStringField(queryJson, "session_id");
    int64_t st = weflow::ParseJsonIntField(queryJson, "start_time", 0);
    int64_t et = weflow::ParseJsonIntField(queryJson, "end_time", 0);
    return wcdb_get_aggregate_stats(handle, sid.c_str(), st, et, outJson);
}

WCDB_API int32_t wcdb_ai_query_source_refs(int64_t handle, const char* /*queryJson*/, char** outJson) {
    if (!outJson) return -1;
    auto ctx = weflow::GetAccount(handle);
    if (!ctx) return -1;
    *outJson = weflow::AllocCString("[]");
    return 0;
}

WCDB_API int32_t wcdb_ai_get_recent_messages(int64_t handle, const char* sessionId, int32_t limit, char** outJson) {
    return wcdb_get_messages(handle, sessionId, limit, 0, outJson);
}

WCDB_API int32_t wcdb_ai_get_messages_before(
    int64_t handle, const char* sessionId, int64_t beforeSeqOrTime, int32_t limit, char** outJson) {
    return wcdb_get_messages_around_anchor(handle, sessionId, 0, beforeSeqOrTime, INT64_MAX, limit, 0, 0, outJson);
}

WCDB_API int32_t wcdb_ai_get_messages_after(
    int64_t handle, const char* sessionId, int64_t afterSeqOrTime, int32_t limit, char** outJson) {
    return wcdb_get_messages_around_anchor(handle, sessionId, 0, afterSeqOrTime, 0, 0, limit, 0, outJson);
}

WCDB_API int32_t wcdb_ai_get_message_context(
    int64_t handle, const char* sessionId, int64_t localId, int32_t radius, char** outJson) {
    return wcdb_get_messages_around_anchor(handle, sessionId, 0, 0, localId, radius, radius, 1, outJson);
}

// Observed in disassembly @ 0xa99e0..0xa99f0: 4-byte stubs returning -1 (`mov w0, #-1; ret`)
WCDB_API int32_t wcdb_ai_get_search_message_context(void) { return -1; }
WCDB_API int32_t wcdb_ai_get_conversation_between(void) { return -1; }
WCDB_API int32_t wcdb_ai_search_sessions(void) { return -1; }
WCDB_API int32_t wcdb_ai_get_session_messages(void) { return -1; }
WCDB_API int32_t wcdb_ai_get_session_summaries(void) { return -1; }

} // extern "C"
