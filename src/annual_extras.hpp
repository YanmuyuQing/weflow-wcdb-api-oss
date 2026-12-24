#pragma once

#include "report_calendar.hpp"
#include "report_text.hpp"
#include <tuple>

namespace weflow::report {

struct Event {
    int64_t timestamp;
    int64_t sequence;
    bool sent;
    bool operator<(const Event& other) const {
        return std::tie(timestamp, sequence) < std::tie(other.timestamp, other.sequence);
    }
};

struct Conversation {
    int64_t initiated = 0;
    int64_t received = 0;
    int64_t replies = 0;
    int64_t responseSeconds = 0;
    int64_t fastest = 0;
    int64_t midnight = 0;
    int64_t peak = 0;
};

class AnnualExtras {
    int64_t heatmap[7][24]{};
    std::map<std::string, Conversation> contacts;
    std::unordered_map<std::string, int64_t> phrases;
    std::string streakContact, streakStart, streakEnd;
    int streakDays = 0;

public:
    void readTable(WCDB::Handle& db, const std::string& table, const std::string& isSent,
                   int32_t begin, int32_t end, std::vector<Event>& events) {
        // Older shards may lack compress_content or sort_seq. Keep their
        // timing data even when no message body column is available.
        Prepare(db, "SELECT * FROM " + table + " LIMIT 0");
        std::unordered_set<std::string> columns;
        for (int i = 0; i < db.getNumberOfColumns(); ++i)
            columns.insert(ToLower(static_cast<std::string>(db.getColumnName(i))));
        db.finalize();
        auto optional = [&](const std::string& name) { return columns.count(name) ? name : "NULL"; };
        std::string seq = columns.count("sort_seq") ? "sort_seq" : optional("local_id");
        std::string sql = "SELECT create_time, " + seq + ", " + isSent + ", local_type, " +
            optional("message_content") + ", " + optional("compress_content") + " FROM " + table +
            TimeFilter(begin, end);
        Prepare(db, sql);
        while (Next(db)) {
            bool sent = db.getValue(2).intValue() != 0;
            events.push_back({db.getValue(0).intValue(), db.getValue(1).intValue(), sent});
            if (!sent) continue;
            int64_t type = db.getValue(3).intValue();
            if (type != 1 && type != 244813135921LL) continue;
            std::string text = ReadText(db.getValue(5));
            if (text.empty()) text = ReadText(db.getValue(4));
            text = Trim(std::move(text));
            if (IsShortPhrase(text)) ++phrases[text];
        }
        db.finalize();
    }

    void addContact(const std::string& sid, std::vector<Event>& events, int32_t peakBegin, int32_t peakEnd) {
        if (events.empty()) return;
        // The same contact can span overlapping shards with different Name2Id
        // mappings. Merge only timing and direction, never message bodies.
        if (!std::is_sorted(events.begin(), events.end())) std::stable_sort(events.begin(), events.end());
        auto& c = contacts[sid];
        Calendar cal;
        int lastDay = -1, days = 0;
        std::string start;
        const Event* previous = nullptr;
        for (const auto& event : events) {
            int64_t ts = event.timestamp;
            cal.update(ts);
            ++heatmap[(cal.weekday + 6) % 7][cal.hour];
            if (cal.hour < 6) ++c.midnight;
            if (peakBegin > 0 && ts >= peakBegin && ts <= peakEnd) ++c.peak;

            if (lastDay != cal.dayIndex) {
                if (lastDay + 1 != cal.dayIndex) {
                    start = cal.day;
                    days = 0;
                }
                lastDay = cal.dayIndex;
                if (++days > streakDays) {
                    streakDays = days;
                    streakContact = sid;
                    streakStart = start;
                    streakEnd = cal.day;
                }
            }

            // Match AnnualReportWorker: a silence longer than an hour starts
            // a conversation. Responses measure the user's first reply.
            if (!previous || ts - previous->timestamp > 3600) {
                if (event.sent) ++c.initiated;
                else ++c.received;
            } else if (event.sent && !previous->sent && ts > previous->timestamp) {
                int64_t delta = ts - previous->timestamp;
                ++c.replies;
                c.responseSeconds += delta;
                if (!c.fastest || delta < c.fastest) c.fastest = delta;
            }
            previous = &event;
        }
    }

    std::string json() const {
        std::ostringstream out;
        out << "{\"heatmap\":[";
        for (int d = 0; d < 7; ++d) {
            if (d) out << ',';
            out << '[';
            for (int h = 0; h < 24; ++h) {
                if (h) out << ',';
                out << heatmap[d][h];
            }
            out << ']';
        }
        out << ']';
        auto field = [&](const char* name, auto include, auto write) {
            out << ",\"" << name << "\":{";
            bool first = true;
            for (const auto& [id, c] : contacts) {
                if (!include(c)) continue;
                if (!first) out << ',';
                first = false;
                out << '"' << EscapeJson(id) << "\":";
                write(c);
            }
            out << '}';
        };
        field("midnight", [](const Conversation& c) { return c.midnight > 0; },
              [&](const Conversation& c) { out << c.midnight; });
        field("peakDay", [](const Conversation& c) { return c.peak > 0; },
              [&](const Conversation& c) { out << c.peak; });
        field("conversation", [](const Conversation&) { return true; }, [&](const Conversation& c) {
            out << "{\"initiated\":" << c.initiated << ",\"received\":" << c.received << '}';
        });
        field("response", [](const Conversation& c) { return c.replies > 0; }, [&](const Conversation& c) {
            out << "{\"count\":" << c.replies << ",\"avg\":" << std::setprecision(15)
                << static_cast<double>(c.responseSeconds) / c.replies << ",\"fastest\":" << c.fastest << '}';
        });
        out << ",\"streak\":{\"sessionId\":\"" << EscapeJson(streakContact)
            << "\",\"days\":" << streakDays << ",\"startDate\":\"" << streakStart
            << "\",\"endDate\":\"" << streakEnd << "\"},\"topPhrases\":[";
        std::vector<std::pair<std::string_view, int64_t>> top;
        for (const auto& [phrase, count] : phrases) if (count >= 2) top.emplace_back(phrase, count);
        auto size = std::min<size_t>(32, top.size());
        std::partial_sort(top.begin(), top.begin() + size, top.end(), [](const auto& a, const auto& b) {
            return a.second != b.second ? a.second > b.second : a.first < b.first;
        });
        for (size_t i = 0; i < size; ++i) {
            if (i) out << ',';
            out << "{\"phrase\":\"" << EscapeJson(std::string(top[i].first))
                << "\",\"count\":" << top[i].second << '}';
        }
        out << "]}";
        return out.str();
    }
};

} // namespace weflow::report
