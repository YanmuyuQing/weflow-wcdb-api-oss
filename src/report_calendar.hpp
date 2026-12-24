#pragma once

#include "internal.hpp"
#include <stdexcept>

namespace weflow::report {

// Use local calendar days, not 24-hour elapsed intervals. One hour may be
// skipped or repeated, and some time zones have half-hour or quarter-hour offsets.
inline std::tm LocalTime(int64_t timestamp) {
    std::time_t t = static_cast<std::time_t>(timestamp);
    std::tm local{};
#ifdef _WIN32
    if (localtime_s(&local, &t) != 0)
#else
    if (!localtime_r(&t, &local))
#endif
        throw std::runtime_error("Invalid report timestamp");
    return local;
}

struct Calendar {
    int64_t minute = -1;
    int dayIndex = -1;
    int weekday = 0;
    int hour = 0;
    std::string day;
    std::string yearMonth;
    std::string month;

    void update(int64_t timestamp) {
        if (minute == timestamp / 60) return;
        minute = timestamp / 60;
        std::tm tm = LocalTime(timestamp);
        hour = tm.tm_hour;
        weekday = tm.tm_wday;
        int y = tm.tm_year + 1900;
        int prev = y - 1;
        int index = 365 * prev + prev / 4 - prev / 100 + prev / 400 + tm.tm_yday;
        if (dayIndex == index) return;
        dayIndex = index;
        char buf[32];
        std::snprintf(buf, sizeof(buf), "%04d-%02d-%02d", y, tm.tm_mon + 1, tm.tm_mday);
        day = buf;
        yearMonth = day.substr(0, 7);
        month = std::to_string(tm.tm_mon + 1);
    }
};

inline std::string TimeFilter(int32_t begin, int32_t end) {
    std::string filter = " WHERE create_time >= " + std::to_string(std::max(1, begin));
    // Millisecond values and invalid dates must not become fictional calendar years.
    filter += " AND create_time <= " + std::to_string(end > 0 ? int64_t(end) : 253402214399LL);
    return filter;
}

inline void Prepare(WCDB::Handle& handle, const std::string& sql) {
    if (!handle.prepare(MakeRawStatement(sql))) throw std::runtime_error("Cannot prepare report query");
}

// A failed read must be distinguishable from a valid empty result in the worker.
inline bool Next(WCDB::Handle& handle) {
    if (!handle.rawStep()) {
        handle.finalize();
        throw std::runtime_error("Report query failed");
    }
    return !handle.done();
}

} // namespace weflow::report
