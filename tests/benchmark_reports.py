"""Compare the same native operations on synthetic data, excluding setup time."""

import argparse
import json
import statistics
import tempfile
import time
from pathlib import Path

from test_report_integration import A, B, Fixture, table


def populate(db, sessions, rows):
    db.create("session/session.db", "CREATE TABLE SessionTable(username TEXT,sort_timestamp INTEGER)")
    schema = ["CREATE TABLE Name2Id(user_name TEXT); INSERT INTO Name2Id VALUES('me');"]
    for i, sid in enumerate(sessions):
        t = table(sid)
        schema.append(f"""INSERT INTO Name2Id VALUES('{sid}');
            CREATE TABLE {t}(local_id INTEGER PRIMARY KEY, create_time INTEGER, sort_seq INTEGER,
                local_type INTEGER, real_sender_id INTEGER, status INTEGER, message_content, compress_content);
            WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x < {rows})
            INSERT INTO {t} SELECT x, {A}+x*179+{i}, x, CASE WHEN x%5=0 THEN 3 ELSE 1 END,
                CASE WHEN x%2=1 THEN {i + 2} ELSE 1 END, 2, 'hello '||(x%101),NULL FROM n;
            CREATE INDEX time_{t} ON {t}(create_time);""")
    db.create("message/message_0.db", "".join(schema))
    db.create(
        "sns/sns.db",
        f"""CREATE TABLE SnsTimeLine(tid INTEGER PRIMARY KEY,user_name TEXT,content TEXT);
        WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<3000)
        INSERT INTO SnsTimeLine SELECT x,'me','<TimelineObject><username>me</username><createTime>'||({A}+x)
        ||'</createTime><contentDesc>match</contentDesc><LikeUserList><LikeUser><username>a</username>'
        ||'<nickname>A</nickname></LikeUser></LikeUserList></TimelineObject>' FROM n""",
    )


def count_authors(db, grouped):
    if grouped:
        info = db.query("exec_query", b"sns", b"", b"PRAGMA table_info(SnsTimeLine)")
        assert any(row["name"] == "user_name" for row in info)
        counts = db.query(
            "exec_query",
            b"sns",
            b"",
            b"SELECT user_name AS author, COUNT(*) AS posts FROM SnsTimeLine GROUP BY user_name",
        )
        return {item["author"]: item["posts"] for item in counts}
    offset, counts = 0, {}
    while True:
        posts = db.query("sns_timeline", 500, offset, b"", b"", 0, 0)
        for post in posts:
            key = post["username"]
            counts[key] = counts.get(key, 0) + 1
        if len(posts) < 500:
            return counts
        offset += len(posts)


def run(lib, repeats):
    with tempfile.TemporaryDirectory() as temp:
        db = Fixture(lib.resolve(), Path(temp))
        try:
            names = ["user" + str(i) for i in range(40)]
            ids = json.dumps(names).encode()
            populate(db, names, 3000)
            db.open()
            ops = {
                "years": ("available_years", ids),
                "report": ("annual_report_stats", ids, A, B),
                "extras": ("annual_report_extras", ids, A, B, A, A + 86399),
                "aggregate": ("aggregate_stats", ids, A, B),
                "sns_page": ("sns_timeline", 50, 0, b'["me"]', b"", 0, A + 2500),
                "sns_search": ("sns_timeline", 50, 50, b'["me"]', b"match", 0, 0),
                "sns_year": ("sns_annual_stats", A, B),
                "count_via_pages": (False,),
                "count_via_group": (True,),
            }
            times = {k: [] for k in ops}
            for _ in range(repeats + 1):
                for name, args in ops.items():
                    start = time.perf_counter()
                    result = count_authors(db, *args) if name.startswith("count_via_") else db.query(*args)
                    times[name].append((time.perf_counter() - start) * 1000)
                    if name in ("report", "aggregate"):
                        assert result["total"] == 120000
                    elif name.startswith("count_via_"):
                        assert result == {"me": 3000}
                    elif name == "years":
                        assert result == [2024]
                    elif name == "extras":
                        assert sum(map(sum, result["heatmap"])) == 120000
                    elif name == "sns_year":
                        assert result["totalPosts"] == 3000
                    else:
                        assert len(result) == 50
            times["report_with_extras"] = [a + b for a, b in zip(times["report"], times["extras"])]
            print(json.dumps({k: round(statistics.median(v[1:]), 2) for k, v in times.items()}))
        finally:
            db.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("library", type=Path)
    parser.add_argument("--repeats", type=int, default=5)
    args = parser.parse_args()
    run(args.library, args.repeats)
