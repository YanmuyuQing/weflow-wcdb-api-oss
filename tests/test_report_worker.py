"""Optional smoke tests for the actual 6.3.1 worker and the pinned app patches.

Set WEFLOW_TEST_APP to a matching *source* application and WEFLOW_API_LIB
to the new library. Requires Node with koffi on NODE_PATH. No personal data
or application configuration is read by the worker.
"""

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from test_report_integration import Fixture, make_report

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import patch_weflow_reports as ui  # noqa: E402
from patch_weflow_sns_thumbnail_urls import read_packed_entry  # noqa: E402

RUN_WORKER = """
const { Worker } = require("node:worker_threads")
const path = require("node:path")
const [root, resourcesPath, year] = process.argv.slice(1)
const worker = new Worker(path.join(root,"annualReportWorker.js"), {
  workerData: {
    resourcesPath, userDataPath: path.join(root,"profile"),
    dbPath: root, myWxid: "me", year: Number(year), logEnabled: false,
    decryptKey: Buffer.from("fixture-".repeat(4)).toString("hex")
  }
})
worker.on("message", event => {
  if (!["annualReport:result","annualReport:error"].includes(event.type)) return
  if (!event.data?.success) throw Error(event.error || event.data?.error || "Worker failed")
  console.log(JSON.stringify(event.data.data))
  worker.terminate()
})
"""


class GuardTest(unittest.TestCase):
    def test_unknown_entries_are_rejected(self):
        for entry in ui.DIGESTS:
            with self.assertRaisesRegex(ValueError, "Unrecognized"):
                ui.patch(b"unknown", entry)


@unittest.skipUnless(os.getenv("WEFLOW_TEST_APP"), "Requires source app")
class WindowTest(unittest.TestCase):
    def test_native_windows_keep_close_handler_and_leave_overlays_alone(self):
        asar = Path(os.environ["WEFLOW_TEST_APP"]) / "Contents/Resources/app.asar"
        original = read_packed_entry(asar, ui.MAIN)[3]
        patched = ui.patch(original, ui.MAIN).decode()
        self.assertEqual(patched.count("...weflowWindowChrome("), 8)
        self.assertNotIn("setWindowButtonVisibility(!1)", patched)
        source = original.decode()
        for marker in ["width:344,height:114", "width:800,height:500", "i.on(`close`,e=>{if(v4||i!==P3)"]:
            start = source.index(marker)
            stop = source.index("})", start)
            self.assertIn(source[start:stop + 2], patched)

    def test_platform_gate_and_report_actions(self):
        asar = Path(os.environ["WEFLOW_TEST_APP"]) / "Contents/Resources/app.asar"
        shell = ui.patch(read_packed_entry(asar, ui.macos.SHELL)[3], ui.macos.SHELL).decode()
        self.assertIn('window.electronAPI?.process?.platform==="darwin"', shell)
        self.assertIn("if(r&&!weflowMac)return window.electronAPI.window.isMaximized()", shell)
        self.assertIn("r&&!weflowMac?(0,P.jsxs)(`div`,{className:`title-window-controls`", shell)
        for entry in [ui.VIEW, ui.macos.DUAL]:
            source = ui.patch(read_packed_entry(asar, entry)[3], entry).decode()
            self.assertEqual(source.count('"aria-label":"返回首页"'), 3)


@unittest.skipUnless(
    os.getenv("WEFLOW_TEST_APP") and os.getenv("WEFLOW_API_LIB"), "Requires source app and native build"
)
class WorkerTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        temp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(temp.cleanup)
        cls.root = Path(temp.name)
        cls.lib = Path(os.environ["WEFLOW_API_LIB"]).resolve()
        asar = Path(os.environ["WEFLOW_TEST_APP"]) / "Contents/Resources/app.asar"
        for entry in (*ui.DIGESTS, "dist-electron/wcdbWorker.js"):
            payload = read_packed_entry(asar, entry)[3]
            if entry in ui.DIGESTS:
                payload = ui.patch(payload, entry)
            if entry.endswith(".js"):
                kind = "module" if entry.startswith("dist/") else "commonjs"
                subprocess.run(["node", "--check", f"--input-type={kind}"], input=payload, check=True)
            if entry in (ui.WORKER, "dist-electron/wcdbWorker.js"):
                (cls.root / Path(entry).name).write_bytes(payload)
        db = Fixture(cls.lib, cls.root / "me/db_storage")
        try:
            make_report(db)
            db.create(
                "contact/contact.db",
                """CREATE TABLE contact(username TEXT,remark TEXT,
                nick_name TEXT,alias TEXT,big_head_url TEXT,small_head_url TEXT,local_type INTEGER);
                INSERT INTO contact VALUES ('a','小林','小林','a','','',1),
                    ('b','阿宁','阿宁','b','','',1),('me','自己','自己','me','','',1)""",
            )
        finally:
            db.close()

    def report(self, year):
        output = subprocess.check_output(
            ["node", "-e", RUN_WORKER, str(self.root), str(self.lib.parent), str(year)],
            cwd=self.root,
            timeout=45,
            text=True,
        )
        return json.loads(output.strip().splitlines()[-1])

    def test_worker_report(self):
        data = self.report(2024)
        self.assertEqual((data["totalMessages"], data["totalFriends"]), (10, 2))
        self.assertEqual([r["messageCount"] for r in data["monthlyTopFriends"]], [7, 1] + [0] * 9 + [1])
        self.assertEqual(data["peakDay"]["topFriend"], "小林")
        self.assertEqual(data["longestStreak"]["days"], 3)
        self.assertEqual(data["midnightKing"]["count"], 3)
        self.assertEqual(data["responseSpeed"]["fastestTime"], 35)
        self.assertEqual(data["socialInitiative"]["receivedChats"], 4)
        self.assertEqual(data["topPhrases"][0], {"phrase": "好的呀", "count": 3})
        sns = data["snsStats"]
        self.assertEqual((sns["totalPosts"], sns["receivedLikes"], sns["givenLikes"]), (2, 3, 1))
        self.assertEqual(sns["topLikers"][0]["displayName"], "小林")
        self.assertEqual(sns["topLiked"][0]["displayName"], "阿宁")

    def test_worker_history_and_inactive_year(self):
        history = self.report(0)
        self.assertEqual(history["totalMessages"], 13)
        self.assertEqual(history["snsStats"]["totalPosts"], 3)
        self.assertEqual(history["monthlyTopFriends"][0]["messageCount"], 7)
        empty = self.report(2020)
        self.assertEqual(empty["totalFriends"], 0)
        self.assertIsNone(empty["peakDay"])
        self.assertIsNone(empty["socialInitiative"])
        self.assertIsNone(empty["longestStreak"])


if __name__ == "__main__":
    unittest.main()
