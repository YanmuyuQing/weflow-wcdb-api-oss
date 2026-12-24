"""Exercise the exported C API on temporary WCDB databases. No app profile is used."""

import ctypes as c
import ctypes.util
import hashlib
import json
import os
import tempfile
import unittest
from datetime import datetime
from pathlib import Path


def timestamp(local):
    return int(datetime.fromisoformat(local).timestamp())


def literal(value):
    if isinstance(value, bytes):
        return "X'" + value.hex() + "'"
    return "'" + value.replace("'", "''") + "'"


def compressed(text):
    zstd = c.CDLL(ctypes.util.find_library("zstd") or "/opt/homebrew/lib/libzstd.dylib")
    data = text.encode()
    buf = c.create_string_buffer(zstd.ZSTD_compressBound(len(data)))
    length = zstd.ZSTD_compress(buf, len(buf), data, len(data), 1)
    assert length > 0
    return buf.raw[:length]


def table(name):
    return "Msg_" + hashlib.md5(name.encode()).hexdigest()


class Fixture:
    """Use the SQLite API of WCDB to create a disposable, synthetic account."""

    def __init__(self, lib, root):
        self.root = root
        self.api = c.CDLL(str(lib))
        self.sql = c.CDLL(str(lib.parent / "libWCDB.dylib"))
        self.key = b"fixture-" * 4
        self.handle = c.c_int64()
        self.check(self.api.wcdb_init())

    @staticmethod
    def check(rc):
        if rc != 0:
            raise RuntimeError(f"WCDB returned {rc}")

    def create(self, name, schema):
        path = self.root / name
        path.parent.mkdir(exist_ok=True, parents=True)
        db = c.c_void_p()
        self.check(self.sql.sqlite3_open(bytes(path), c.byref(db)))
        try:
            self.check(self.sql.sqlite3_key(db, self.key, len(self.key)))
            error = c.c_char_p()
            query = ("PRAGMA cipher_page_size=4096; BEGIN;" + schema + "; COMMIT;").encode()
            if self.sql.sqlite3_exec(db, query, None, None, c.byref(error)):
                raise RuntimeError(error.value)
        finally:
            self.check(self.sql.sqlite3_close(db))

    def open(self, me=b"me"):
        self.check(
            self.api.wcdb_open_account(
                bytes(self.root / "session/session.db"), self.key.hex().encode(), c.byref(self.handle)
            )
        )
        self.check(self.api.wcdb_set_my_wxid(self.handle, me))

    def close(self):
        if self.handle.value:
            self.check(self.api.wcdb_close_account(self.handle))
        self.check(self.api.wcdb_shutdown())

    def query(self, operation, *args):
        out = c.c_char_p()
        name = "wcdb_exec_query" if operation == "exec_query" else "wcdb_get_" + operation
        self.check(getattr(self.api, name)(self.handle, *args, c.byref(out)))
        try:
            return json.loads(out.value)
        finally:
            self.api.wcdb_free_string(out)

    def shard(self, index, people, messages):
        schema = "CREATE TABLE Name2Id(user_name TEXT);" + "".join(
            f"INSERT INTO Name2Id VALUES({literal(name)});" for name in people
        )
        for name, rows in messages.items():
            target = table(name)
            schema += f"""CREATE TABLE {target}(
                local_id INTEGER PRIMARY KEY, create_time INTEGER, sort_seq INTEGER,
                local_type INTEGER, real_sender_id INTEGER, status INTEGER,
                message_content, compress_content);
                CREATE INDEX time_{target} ON {target}(create_time);"""
            for seq, (when, sender, content, kind) in enumerate(rows):
                ts = timestamp(when)
                encoded = literal(content) if isinstance(content, bytes) else "NULL"
                body = literal(content) if isinstance(content, str) else "''"
                # Wrong status intentionally. Name2Id must be resolved separately per shard.
                schema += (
                    f"INSERT INTO {target} VALUES(NULL,{ts},{ts * 100 + seq},{kind},"
                    f"{people.index(sender) + 1},{3 if sender == 'me' else 2},{body},{encoded});"
                )
        self.create(f"message/message_{index}.db", schema)


A = timestamp("2024-01-01")
B = timestamp("2025-01-01") - 1
IDS = b'["a","b","inactive"]'


def make_report(db):
    db.create(
        "session/session.db",
        """CREATE TABLE SessionTable(username TEXT, sort_timestamp INTEGER);
        INSERT INTO SessionTable VALUES ('a',4),('b',3),('inactive',2),('room@chatroom',1)""",
    )
    db.shard(
        0,
        ["a", "b", "me"],
        {
            "a": [
                ("2022-11-30", "a", "old", 1),
                ("2024-01-01", "a", "incoming", 1),
                ("2024-01-01T05:59:59", "me", "  好的呀 ", 1),
                ("2024-01-02T12:00:00", "a", "incoming", 1),
                ("2024-01-03T17:00:00", "me", "http://link", 1),
            ],
            "b": [
                ("2024-01-07T06:00:00", "b", "other", 1),
                ("2024-12-31T23:59:59", "b", "other", 1),
                ("2025-01-01", "me", "next", 1),
            ],
            "inactive": [("2023-04-01", "me", "old", 1)],
            "room@chatroom": [("2021-04-01", "me", "group", 1)],
        },
    )
    db.shard(
        1,
        ["me", "a"],
        {
            "a": [
                ("2024-01-01T00:00:10", "me", compressed("好的呀"), 1),
                ("2024-01-02T12:01:00", "me", "好的呀", 244813135921),
                ("2024-01-03T17:00:00", "me", "http://link", 1),
                ("2024-02-29T20:01:05", "me", "照片", 3),
            ]
        },
    )
    records = [
        (
            "me",
            A,
            (
                '<LikeUserList count="4"><LikeUser><username>a</username><nickname>梨 &amp; 桃</nickname></LikeUser>'
                "<LikeUser><username>a</username><nickname>旧名</nickname></LikeUser>"
                "<LikeUser><username>b</username><nickname>梨 &amp; 桃</nickname></LikeUser>"
                "<LikeUser><username>me</username><nickname>自己</nickname></LikeUser></LikeUserList>"
                "<CommentUserList><CommentUser><username>c</username><nickname>丙</nickname>"
                "<content>hi</content><cmtid>3</cmtid></CommentUser></CommentUserList>"
            ),
        ),
        (
            "me",
            A,
            "<likeUserList><User><username>a</username><nickname><![CDATA[A & B]]></nickname></User></likeUserList>",
        ),
        (
            "b",
            B,
            "<like_user_list><user_comment><UserName>me</UserName><nickName>自己</nickName></user_comment></like_user_list>",
        ),
        ("b", A - 1, "<likeList><likeUser><username>me</username></likeUser></likeList>"),
        ("me", B + 1, "<LikeUserList><LikeUser><username>a</username></LikeUser></LikeUserList>"),
    ]
    schema = "CREATE TABLE SnsTimeLine(tid INTEGER PRIMARY KEY, userName TEXT, content);"
    for tid, (user, ts, payload) in enumerate(records, 1):
        xml = (
            f"<TimelineObject><username>{user}</username><createTime>{ts}</createTime>"
            f"<contentDesc>post {tid}</contentDesc><contentStyle>1</contentStyle></TimelineObject>{payload}"
        )
        data = compressed(xml) if tid in (1, 3) else xml
        schema += f"INSERT INTO SnsTimeLine VALUES({tid},'{user}',{literal(data)});"
    db.create("sns/sns.db", schema)


@unittest.skipUnless(os.getenv("WEFLOW_API_LIB"), "Set WEFLOW_API_LIB to built macOS libwcdb_api.dylib")
class ReportTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(cls.temp.cleanup)
        cls.db = Fixture(Path(os.environ["WEFLOW_API_LIB"]).resolve(), Path(cls.temp.name))
        cls.addClassCleanup(cls.db.close)
        make_report(cls.db)
        cls.db.open()

    def extras(self, start=A, end=B):
        return self.db.query("annual_report_extras", IDS, start, end, A, A + 86399)

    def test_selected_years_are_not_a_contiguous_range(self):
        self.assertEqual(self.db.query("available_years", b'["a"]'), [2024, 2022])
        self.assertEqual(self.db.query("available_years", b'["none"]'), [])
        self.assertEqual(self.db.query("available_years", b'  [ "a", "a" ]  '), [2024, 2022])
        self.assertEqual(self.db.query("available_years", b"a"), [2024, 2022])

    def test_activity_and_month_contract(self):
        result = self.db.query("annual_report_stats", IDS, A, B)
        self.assertEqual(result["total"], 10)
        self.assertEqual(result["sent"], 6)
        self.assertEqual(set(result["sessions"]), {"a", "b"})
        self.assertEqual(result["sessions"]["a"]["monthly"], {"1": 7, "2": 1})
        self.assertEqual(result["sessions"]["b"]["monthly"], {"1": 1, "12": 1})
        self.assertEqual(result["daily"]["2024-01-01"], 3)
        self.assertEqual(self.db.query("annual_report_stats", b'["a","a"]', A, B)["total"], 8)

    def test_general_stats_preserve_calendar_months_and_morning(self):
        result = self.db.query("aggregate_stats", IDS, A, B)
        self.assertEqual(result["hourly"].get("0"), 2)
        self.assertEqual(result["weekday"].get("1"), 3)
        self.assertEqual(result["monthly"], {"2024-01": 8, "2024-02": 1, "2024-12": 1})
        self.assertEqual(result["sentDaily"]["2024-01-01"], 2)
        self.assertEqual(sum(result["sentDaily"].values()), result["sent"])

    def test_extra_peak_and_monday_first_heatmap(self):
        e = self.extras()
        self.assertEqual(e["heatmap"][0][0], 2)
        self.assertEqual(e["heatmap"][6][6], 1)
        self.assertEqual(sum(map(sum, e["heatmap"])), 10)
        self.assertEqual(e["midnight"], {"a": 3})
        self.assertEqual(e["peakDay"], {"a": 3})

    def test_replies_cross_shards_and_conversation_gap(self):
        e = self.extras()
        self.assertEqual(e["conversation"]["a"], {"initiated": 3, "received": 2})
        self.assertEqual(e["response"]["a"], {"count": 2, "avg": 35, "fastest": 10})
        self.assertNotIn("b", e["response"])

    def test_streak_and_short_phrases(self):
        e = self.extras()
        self.assertEqual(
            e["streak"], {"sessionId": "a", "days": 3, "startDate": "2024-01-01", "endDate": "2024-01-03"}
        )
        self.assertEqual(e["topPhrases"], [{"phrase": "好的呀", "count": 3}])

    def test_empty_window(self):
        e = self.extras(A + 1, A + 2)
        for k in ("response", "conversation", "midnight", "peakDay"):
            self.assertEqual(e[k], {})
        self.assertEqual(e["topPhrases"], [])
        self.assertEqual(e["streak"]["days"], 0)

    def test_moments_interaction_schema_and_paging(self):
        posts = self.db.query("sns_timeline", 10, 0, b'["me"]', b"", A, B)
        self.assertEqual([p["id"] for p in posts], ["2", "1"])
        self.assertEqual(posts[0]["likes"], ["A & B"])
        self.assertEqual(posts[1]["likes"], ["梨 & 桃", "梨 & 桃", "自己"])
        self.assertEqual([u["username"] for u in posts[1]["likeUsers"]], ["a", "b", "me"])
        self.assertEqual(posts[1]["comments"][0]["nickname"], "丙")
        self.assertFalse(posts[1]["nickname"])
        self.assertEqual(self.db.query("sns_timeline", 1, 1, b'["me"]', b"", A, B), posts[1:])

    def test_moments_count_matches_filtered_timeline(self):
        for search, expected in [(b"", 2), (b"post 1", 1), (b"not here", 0)]:
            n = c.c_int32()
            self.db.check(
                self.db.api.wcdb_get_sns_count(
                    self.db.handle, b'["me"]', search, c.c_int64(A), c.c_int64(B), c.byref(n)
                )
            )
            self.assertEqual(n.value, expected)

    def test_grouped_count_query(self):
        info = self.db.query("exec_query", b"sns", b"", b"PRAGMA table_info(SnsTimeLine)")
        self.assertIn("username", [row["name"].lower() for row in info])
        counts = self.db.query(
            "exec_query",
            b"sns",
            b"",
            b"SELECT username AS author, COUNT(*) AS posts FROM SnsTimeLine GROUP BY username",
        )
        self.assertEqual({r["author"]: r["posts"] for r in counts}, {"me": 3, "b": 2})

    def test_all_time_and_empty_selection(self):
        stats = self.db.query("annual_report_stats", IDS, 0, 0)
        self.assertEqual(stats["total"], 13)
        self.assertEqual(stats["sessions"]["b"]["monthly"], {"1": 2, "12": 1})
        self.assertEqual(self.db.query("annual_report_stats", b"[]", 0, 0)["sessions"], {})
        self.assertEqual(self.db.query("aggregate_stats", b"[]", 0, 0)["total"], 14)

    def test_moments_both_directions(self):
        e = self.db.query("sns_annual_stats", A, B)
        self.assertEqual(e["totalPosts"], 2)
        self.assertEqual(e["receivedLikes"], 3)
        self.assertEqual(e["givenLikes"], 1)
        self.assertEqual(e["topLikers"], [{"username": "a", "count": 2}, {"username": "b", "count": 1}])
        self.assertEqual(e["topLiked"], [{"username": "b", "count": 1}])


@unittest.skipUnless(os.getenv("WEFLOW_API_LIB"), "Set WEFLOW_API_LIB to built macOS libwcdb_api.dylib")
class BoundaryTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(cls.temp.cleanup)
        cls.db = Fixture(Path(os.environ["WEFLOW_API_LIB"]).resolve(), Path(cls.temp.name))
        cls.addClassCleanup(cls.db.close)
        cls.db.create(
            "session/session.db",
            """CREATE TABLE SessionTable(username TEXT,sort_timestamp INTEGER);
            INSERT INTO SessionTable VALUES('dst',1),('legacy',2)""",
        )
        cls.db.shard(
            0,
            ["me", "dst"],
            {
                "dst": [
                    (day, "dst", "day", 1)
                    for day in (
                        "2024-03-09T23:59:59",
                        "2024-03-10T01:59:59",
                        "2024-03-10T03:00:00",
                        "2024-03-10T23:59:59",
                        "2024-03-11",
                        "2024-11-02T18:00:00",
                        "2024-11-03T23:59:59",
                        "2024-11-04T08:00:00",
                    )
                ]
            },
        )
        # No sort_seq or compress_content. Exactly one hour is still one conversation.
        old = table("legacy")
        other = table("broken")
        cls.db.create(
            "message/message_1.db",
            f"""
            CREATE TABLE Name2Id(user_name TEXT);
            INSERT INTO Name2Id VALUES('me'),('legacy'),('broken');
            CREATE TABLE {old}(local_id INTEGER PRIMARY KEY,create_time INTEGER,
                local_type INTEGER,real_sender_id INTEGER,status INTEGER,message_content);
            INSERT INTO {old} VALUES(1,{A},1,2,3,'in'),(2,{A + 3600},1,1,2,'🪴'),
                (3,{A + 7201},1,1,2,'🪴'),(4,{A + 7202},1,1,2,'字'),
                (5,{A + 7203},1,1,2,'字'),(6,0,1,1,2,'invalid'),(7,{A * 1000},1,1,2,'invalid');
            CREATE TABLE {other}(create_time INTEGER,local_type INTEGER,real_sender_id INTEGER,
                status INTEGER,message_content TEXT,compress_content BLOB);
            INSERT INTO {other} VALUES({A},1,1,2,'plain',X'28B52FFD'),
              ({A + 1},1,1,2,'plain',NULL),({A + 2},1,1,2,'',X'80FE'),
              ({A + 3},1,1,2,'',X'80FE');
        """,
        )
        xml = """<TimelineObject><createTime>1</createTime>
            <nickName>发布者</nickName><contentDesc><![CDATA[<likeList><user>
            <username>fake</username></user></likeList>]]></contentDesc></TimelineObject>
            <!-- <likeList><user><username>fake</username></user></likeList> -->
            <Like_User_List><User_Comment id="12"><UserName><![CDATA[real]]></UserName>
            <NickName><![CDATA[真实 & 昵称]]></NickName></User_Comment></Like_User_List>
            <comment_list><user_comment><username>reply</username><nickname>同名</nickname>
            <content>text &amp; text</content><ref_comment_id>4</ref_comment_id>
            </user_comment></comment_list>"""
        cls.db.create(
            "sns/sns.db",
            f"""
            CREATE TABLE SnsTimeLine(tid INTEGER PRIMARY KEY, user_name TEXT,create_time INTEGER,content);
            INSERT INTO SnsTimeLine VALUES
                (91,'me',{A * 1000 + 900},{literal(xml)}),
                (92,'me',NULL,'<createTime>{B}</createTime><contentDesc>second</contentDesc>'),
                (93,'me',{B + 1},'<createTime>{B}</createTime><contentDesc>third</contentDesc>'),
                (94,'me',2208988800,'<contentDesc>future</contentDesc>'),
                (95,'me',{A - 1},X'28B52FFD')
        """,
        )
        cls.db.open()

    def test_calendar_days_include_short_and_long_dst_days(self):
        for first, peak, end in [
            ("2024-03-09", "2024-03-10", "2024-03-12"),
            ("2024-11-02", "2024-11-03", "2024-11-05"),
        ]:
            low, high = timestamp(first), timestamp(end) - 1
            stats = self.db.query(
                "annual_report_extras", b'["dst"]', low, high, timestamp(peak), high - 86400
            )
            self.assertEqual(stats["streak"]["days"], 3)
            self.assertEqual(stats["streak"]["startDate"], first)
            self.assertEqual(stats["peakDay"], {"dst": 3 if peak.endswith("10") else 1})

    def test_legacy_table_and_exact_hour(self):
        summary = self.db.query("annual_report_stats", b"legacy", 0, 0)
        self.assertEqual(summary["total"], 5)
        stats = self.db.query("annual_report_extras", b"legacy", 0, 0, 0, 0)
        self.assertEqual(stats["response"]["legacy"]["avg"], 3600)
        self.assertEqual(stats["conversation"]["legacy"], {"initiated": 1, "received": 1})
        self.assertEqual(stats["topPhrases"], [{"phrase": "🪴", "count": 2}])

    def test_broken_compressed_value_does_not_discard_plain_text(self):
        stats = self.db.query("annual_report_extras", b"broken", A, B, 0, 0)
        self.assertEqual(stats["topPhrases"], [{"phrase": "plain", "count": 2}])

    def test_timestamp_column_and_interaction_boundaries(self):
        rows = self.db.query("sns_timeline", 10, 0, b'  ["me"] ', b"", A, B)
        self.assertEqual([r["id"] for r in rows], ["92", "91"])
        self.assertEqual(rows[1]["createTime"], A)
        self.assertEqual(rows[1]["username"], "me")
        self.assertEqual(rows[1]["nickname"], "发布者")
        self.assertEqual(rows[1]["likes"], ["真实 & 昵称"])
        self.assertEqual(rows[1]["comments"][0]["refCommentId"], "4")
        self.assertEqual(rows[1]["comments"][0]["content"], "text & text")
        self.assertEqual(
            self.db.query("sns_annual_stats", A, B)["topLikers"], [{"username": "real", "count": 1}]
        )
        n = c.c_int32()
        self.db.check(
            self.db.api.wcdb_get_sns_count(self.db.handle, b"me", b"", c.c_int64(A), c.c_int64(B), c.byref(n))
        )
        self.assertEqual(n.value, 2)

    def test_feed_uses_full_timestamp_width(self):
        rows = self.db.query("sns_feed", 10, 0, b"me", b"", c.c_int64(2208988800), c.c_int64(2208988801))
        self.assertEqual([r["id"] for r in rows], ["94"])
        self.assertEqual(self.db.query("sns_timeline", 10, 0, b"me", b"", 0, 0)[0]["rawXml"], "")


if __name__ == "__main__":
    unittest.main()
