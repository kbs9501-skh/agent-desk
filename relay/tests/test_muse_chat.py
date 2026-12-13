import os
import tempfile
import unittest

os.environ["SHARED_API_KEY"] = "test-shared-key-only-for-unit-test"
os.environ["SESSION_SECRET"] = "test-session-secret-only-for-unit-test"

import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import app as relay_app  # noqa: E402


class MuseChatRelayTest(unittest.TestCase):
    def setUp(self):
        self.tmp_dir = tempfile.TemporaryDirectory()
        relay_app.STATE_FILE = os.path.join(self.tmp_dir.name, "state.json")
        relay_app._SNAPSHOT_RESTORED = True
        with relay_app._RATE_LOCK:
            relay_app._RATE_BUCKETS.clear()
        self.client = relay_app.app.test_client()
        self.shared_key = os.environ["SHARED_API_KEY"]
        self.session_token = relay_app.issue_session_token("tester@example.com", "Tester")

    def tearDown(self):
        self.tmp_dir.cleanup()

    def test_health(self):
        res = self.client.get("/health")
        self.assertEqual(res.status_code, 200)
        self.assertTrue(res.get_json()["ok"])

    def test_openapi_spec(self):
        res = self.client.get("/openapi.json")
        self.assertEqual(res.status_code, 200)
        spec = res.get_json()
        self.assertEqual(spec["openapi"], "3.0.3")
        self.assertIn("/api/muse-chat/signal", spec["paths"])
        self.assertIn("/api/muse-chat/pending", spec["paths"])
        self.assertIn("/api/muse-chat/reply", spec["paths"])
        self.assertIn("/api/agent-chat/feed", spec["paths"])

    def test_full_queue_flow_with_session_and_shared_key(self):
        # 1. send with session Bearer token
        res = self.client.post(
            "/api/muse-chat/send",
            headers={"Authorization": f"Bearer {self.session_token}"},
            json={"message": "오늘 할 일 정리해줘", "source": "dashboard"},
        )
        self.assertEqual(res.status_code, 200)
        data = res.get_json()
        self.assertTrue(data["ok"])
        self.assertEqual(data["status"], "pending")
        item_id = data["id"]

        # 2. signal forbidden for session token (shared key only)
        res_forbid = self.client.get(
            "/api/muse-chat/signal",
            headers={"Authorization": f"Bearer {self.session_token}"},
        )
        self.assertEqual(res_forbid.status_code, 403)

        # 3. signal allowed with Bearer shared key fallback & X-API-Key
        res_sig = self.client.get(
            "/api/muse-chat/signal",
            headers={"Authorization": f"Bearer {self.shared_key}"},
        )
        self.assertEqual(res_sig.status_code, 200)
        sig = res_sig.get_json()
        self.assertTrue(sig["has_pending"])
        self.assertEqual(sig["pending_count"], 1)
        self.assertEqual(sig["latest_id"], item_id)

        # 4. pending via X-Office-Key
        res_pend = self.client.get(
            "/api/muse-chat/pending",
            headers={"X-Office-Key": self.shared_key},
        )
        self.assertEqual(res_pend.status_code, 200)
        self.assertEqual(res_pend.get_json()["count"], 1)

        # 5. reply via X-Bridge-Key
        res_rep = self.client.post(
            "/api/muse-chat/reply",
            headers={"X-Bridge-Key": self.shared_key},
            json={"id": item_id, "reply": "정리 완료했습니다!"},
        )
        self.assertEqual(res_rep.status_code, 200)
        self.assertEqual(res_rep.get_json()["status"], "done")

        # duplicate reply should not overwrite
        res_dup = self.client.post(
            "/api/muse-chat/reply",
            headers={"X-API-Key": self.shared_key},
            json={"id": item_id, "reply": "덮어쓰기 시도"},
        )
        self.assertEqual(res_dup.status_code, 200)
        self.assertTrue(res_dup.get_json().get("duplicate"))

        # 6. replies with session token
        res_list = self.client.get(
            "/api/muse-chat/replies",
            headers={"Authorization": f"Bearer {self.session_token}"},
        )
        self.assertEqual(res_list.status_code, 200)
        items = res_list.get_json()["items"]
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["reply"], "정리 완료했습니다!")

        # 7. ack with session token
        res_ack = self.client.post(
            "/api/muse-chat/ack",
            headers={"Authorization": f"Bearer {self.session_token}"},
            json={"id": item_id},
        )
        self.assertEqual(res_ack.status_code, 200)
        self.assertTrue(res_ack.get_json()["applied"])

        # 8. replies empty & signal false
        res_list2 = self.client.get(
            "/api/muse-chat/replies",
            headers={"Authorization": f"Bearer {self.session_token}"},
        )
        self.assertEqual(res_list2.get_json()["count"], 0)

        res_sig2 = self.client.get(f"/api/muse-chat/signal?key={self.shared_key}")
        self.assertFalse(res_sig2.get_json()["has_pending"])

        # 9. agent-chat feed returns chronological items (read-only)
        res_feed = self.client.get(
            "/api/agent-chat/feed",
            headers={"Authorization": f"Bearer {self.session_token}"},
        )
        self.assertEqual(res_feed.status_code, 200)
        feed = res_feed.get_json()["items"]
        self.assertEqual(len(feed), 1)
        self.assertEqual(feed[0]["id"], item_id)
        self.assertEqual(feed[0]["status"], "done")
        self.assertTrue(feed[0]["acked"])

    def test_length_limits(self):
        res_long_msg = self.client.post(
            "/api/muse-chat/send",
            headers={"X-API-Key": self.shared_key},
            json={"message": "a" * 4001},
        )
        self.assertEqual(res_long_msg.status_code, 400)

        res_ok = self.client.post(
            "/api/muse-chat/send",
            headers={"X-API-Key": self.shared_key},
            json={"message": "ok"},
        )
        item_id = res_ok.get_json()["id"]

        res_long_rep = self.client.post(
            "/api/muse-chat/reply",
            headers={"X-API-Key": self.shared_key},
            json={"id": item_id, "reply": "b" * 10001},
        )
        self.assertEqual(res_long_rep.status_code, 400)

    def test_prune_preserves_pending_and_unacked(self):
        # 1 pending + 1 unacked + 105 acked => pending & unacked must stay
        with relay_app._STATE_LOCK:
            items = [
                {"id": "keep_pending", "message": "p", "status": "pending", "acked": False},
                {"id": "keep_unacked", "message": "u", "status": "done", "reply": "r", "acked": False},
            ]
            for i in range(105):
                items.append(
                    {"id": f"old_{i}", "message": "m", "status": "done", "reply": "r", "acked": True}
                )
            relay_app._save_state_unlocked({"items": items})
            loaded = relay_app._load_state_unlocked()["items"]

        ids = [x["id"] for x in loaded]
        self.assertIn("keep_pending", ids)
        self.assertIn("keep_unacked", ids)
        self.assertEqual(len(loaded), 100)


if __name__ == "__main__":
    unittest.main()
