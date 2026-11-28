"""Bounded native inline-image history projection and session-scoped reads."""
import base64
import hashlib
import io
import json
import os
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from bridge.api.httpd import GatewayServer
from bridge.app.service import Bridge
import bridge.app.service as service_module
from bridge.features.sessions.model import (
    INLINE_IMAGE_ID,
    MAX_INLINE_IMAGE_BASE64_CHARS,
    MAX_INLINE_ROLLOUT_LINE_BYTES,
    inline_image_attachment,
    inline_image_from_rollout,
    inline_image_from_state,
    normalize_item,
)
from bridge.features.sessions.store import SessionStore
from bridge.features.sessions.timeline import Timeline


THREAD_A = "00000000-0000-0000-0000-000000000001"
THREAD_B = "00000000-0000-0000-0000-000000000002"
TEST_TMP_ROOT = Path(os.environ.get("AWP_TEST_TMP_ROOT", "/home/koxir/Work/tmp"))
PNG_BYTES = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j7pEAAAAASUVORK5CYII="
)
PNG_URL = "data:image/png;base64," + base64.b64encode(PNG_BYTES).decode("ascii")
PNG_ID = hashlib.sha256(PNG_BYTES).hexdigest()


def user_state(parts):
    return {"turns": [{"turnId": "turn-1", "items": [{
        "id": "user-1", "type": "userMessage", "content": parts,
    }]}]}


class InlineImageBridge:
    standalone = True
    clients = None
    host_errors = []
    inline_image_preview = Bridge.inline_image_preview

    def __init__(self, states):
        self.states = states
        self.lock = threading.RLock()
        self.history_reads = []

        def history(thread_id, turn_limit=None):
            self.history_reads.append((thread_id, turn_limit))
            return self.states.get(thread_id, {"turns": []})

        self.store = SimpleNamespace(history=history)

    def for_host(self, host="local"):
        return self

    def session(self, thread_id, attach=False):
        return SimpleNamespace(
            id=thread_id,
            condition=threading.RLock(),
            state=self.states.get(thread_id, {"turns": []}),
            history_limit=20,
        )


class SyntheticSessionStore(SessionStore):
    def __init__(self, home, rollouts):
        super().__init__(home)
        self.rollouts = rollouts

    def get(self, thread_id):
        path = self.rollouts.get(thread_id)
        if path is None:
            raise KeyError("synthetic thread missing")
        return {"id": thread_id, "rollout_path": str(path)}


class InlineImageHistoryTests(unittest.TestCase):
    def test_live_image_and_saved_input_image_project_to_hashes(self):
        live = normalize_item({"id": "live", "type": "userMessage", "content": [
            {"type": "text", "text": "synthetic"},
            {"type": "image", "image_url": PNG_URL, "detail": "original"},
            {"type": "image", "image_url": PNG_URL, "detail": "original"},
        ]})
        saved = normalize_item({"id": "saved", "type": "userMessage", "content": [
            {"type": "input_text", "text": "synthetic"},
            {"type": "input_image", "image_url": PNG_URL, "detail": "original"},
        ]})
        self.assertEqual([item["inlineId"] for item in live["attachments"]], [PNG_ID, PNG_ID])
        self.assertEqual(live["attachments"][0]["type"], "image")
        self.assertEqual(live["attachments"][0]["mime"], "image/png")
        self.assertEqual(saved["attachments"], [{"type": "image", "inlineId": PNG_ID, "mime": "image/png"}])
        self.assertNotIn("image_url", json.dumps(live, ensure_ascii=False))
        self.assertNotIn(PNG_URL, json.dumps(saved, ensure_ascii=False))

    def test_timeline_and_content_versions_never_retain_the_data_url(self):
        row = normalize_item({"id": "user-1", "type": "userMessage", "content": [
            {"type": "text", "text": "synthetic"},
            {"type": "input_image", "image_url": PNG_URL},
        ]})
        timeline = Timeline()
        timeline.update({"sequence": 1, "id": THREAD_A, "title": "fixture", "turns": [{
            "id": "turn-1", "status": "completed", "messages": [row],
        }]})
        page = timeline.page(limit=20)
        encoded_page = json.dumps(page, ensure_ascii=False)
        self.assertEqual(page["rows"][0]["attachments"], [{
            "type": "image", "inlineId": PNG_ID, "mime": "image/png",
        }])
        self.assertNotIn(PNG_URL, encoded_page)
        self.assertNotIn(PNG_URL.encode(), timeline.content_versions[next(iter(timeline.content_versions))][1])

    def test_timeline_sanitizes_raw_image_blocks_as_defense_in_depth(self):
        timeline = Timeline()
        timeline.update({"sequence": 1, "turns": [{"id": "turn-1", "messages": [{
            "id": "user-1", "role": "user", "kind": "userMessage", "text": "synthetic",
            "attachments": [{"type": "image", "image_url": PNG_URL}],
        }]}]})
        self.assertEqual(timeline.rows[0]["attachments"], [{
            "type": "image", "inlineId": PNG_ID, "mime": "image/png",
        }])
        self.assertNotIn(PNG_URL.encode(), timeline.content_versions[timeline.rows[0]["key"]][1])

    def test_accepts_only_matching_magic_for_whitelisted_raster_types(self):
        samples = [
            ("image/png", PNG_BYTES),
            ("image/jpeg", b"\xff\xd8\xff" + b"synthetic JPEG bytes"),
            ("image/gif", b"GIF89a" + b"synthetic GIF bytes"),
            ("image/webp", b"RIFF" + (20).to_bytes(4, "little") + b"WEBPsynthetic"),
        ]
        for mime, data in samples:
            with self.subTest(mime=mime):
                data_url = f"data:{mime};base64," + base64.b64encode(data).decode("ascii")
                projected = inline_image_attachment({"type": "image", "image_url": data_url})
                self.assertEqual(projected, {
                    "type": "image", "inlineId": hashlib.sha256(data).hexdigest(), "mime": mime,
                })

    def test_rollout_stream_matches_multiple_images_and_skips_oversized_records(self):
        jpeg = b"\xff\xd8\xffsynthetic JPEG bytes"
        jpeg_url = "data:image/jpeg;base64," + base64.b64encode(jpeg).decode("ascii")
        record = {"type": "response_item", "payload": {"type": "message", "role": "user", "content": [
            {"type": "input_text", "text": "synthetic"},
            {"type": "input_image", "image_url": PNG_URL},
            {"type": "input_image", "image_url": jpeg_url},
        ]}}
        line = json.dumps(record, separators=(",", ":")).encode() + b"\n"
        jpeg_id = hashlib.sha256(jpeg).hexdigest()
        self.assertEqual(MAX_INLINE_ROLLOUT_LINE_BYTES, 64 * 1024 * 1024)
        self.assertEqual(inline_image_from_rollout(io.BytesIO(b"[]\n5\n" + line), jpeg_id), (jpeg, "image/jpeg"))
        self.assertIsNone(inline_image_from_rollout(
            io.BytesIO(line), jpeg_id, max_line_bytes=len(line) - 1))

    def test_cold_history_stream_finds_images_beyond_loaded_tail_and_stays_thread_scoped(self):
        TEST_TMP_ROOT.mkdir(parents=True, exist_ok=True)
        temp_dir = tempfile.TemporaryDirectory(dir=TEST_TMP_ROOT)
        self.addCleanup(temp_dir.cleanup)
        home = Path(temp_dir.name) / "codex-home"
        sessions = home / "sessions"
        sessions.mkdir(parents=True)
        old_user = {"type": "response_item", "payload": {"type": "message", "role": "user", "content": [
            {"type": "input_text", "text": "synthetic old user"},
            {"type": "input_image", "image_url": PNG_URL},
        ]}}
        new_user = {"type": "response_item", "payload": {"type": "message", "role": "user", "content": [
            {"type": "input_text", "text": "synthetic loaded tail"},
        ]}}
        path_a = sessions / "thread-a.jsonl"
        path_b = sessions / "thread-b.jsonl"
        path_a.write_text("\n".join(json.dumps(row) for row in (old_user, new_user)) + "\n")
        path_b.write_text(json.dumps(new_user) + "\n")
        bridge = InlineImageBridge({THREAD_A: {"turns": []}, THREAD_B: {"turns": []}})
        bridge.store = SyntheticSessionStore(home, {THREAD_A: path_a, THREAD_B: path_b})
        result = bridge.inline_image_preview(THREAD_A, PNG_ID)
        self.assertEqual(result["data"], PNG_BYTES)
        with self.assertRaises(KeyError):
            bridge.inline_image_preview(THREAD_B, PNG_ID)

    def test_cold_history_rejects_paths_outside_authorized_home(self):
        TEST_TMP_ROOT.mkdir(parents=True, exist_ok=True)
        temp_dir = tempfile.TemporaryDirectory(dir=TEST_TMP_ROOT)
        self.addCleanup(temp_dir.cleanup)
        root = Path(temp_dir.name)
        home = root / "codex-home"
        (home / "sessions").mkdir(parents=True)
        outside = root / "outside.jsonl"
        outside.write_text(json.dumps({"type": "response_item", "payload": {
            "type": "message", "role": "user", "content": [{"type": "input_image", "image_url": PNG_URL}],
        }}) + "\n")
        bridge = InlineImageBridge({THREAD_A: {"turns": []}})
        bridge.store = SyntheticSessionStore(home, {THREAD_A: outside})
        with self.assertRaises(KeyError):
            bridge.inline_image_preview(THREAD_A, PNG_ID)

    def test_cold_history_allows_append_when_matched_record_stays_identical(self):
        TEST_TMP_ROOT.mkdir(parents=True, exist_ok=True)
        temp_dir = tempfile.TemporaryDirectory(dir=TEST_TMP_ROOT)
        self.addCleanup(temp_dir.cleanup)
        home = Path(temp_dir.name) / "codex-home"
        sessions = home / "sessions"
        sessions.mkdir(parents=True)
        path = sessions / "thread.jsonl"
        path.write_text(json.dumps({"type": "response_item", "payload": {
            "type": "message", "role": "user", "content": [{"type": "input_image", "image_url": PNG_URL}],
        }}) + "\n")
        bridge = InlineImageBridge({THREAD_A: {"turns": []}})
        bridge.store = SyntheticSessionStore(home, {THREAD_A: path})

        original = service_module.inline_image_from_rollout

        def append_after_scan(stream, expected_id, **options):
            result = original(stream, expected_id, **options)
            with path.open("ab") as output:
                output.write(json.dumps({"type": "response_item", "payload": {
                    "type": "message", "role": "user", "content": [
                        {"type": "input_text", "text": "new synthetic turn"},
                    ],
                }}).encode() + b"\n")
            return result

        with patch("bridge.app.service.inline_image_from_rollout", side_effect=append_after_scan):
            result = bridge.inline_image_preview(THREAD_A, PNG_ID)
        self.assertEqual(result["data"], PNG_BYTES)

    def test_cold_history_rejects_changed_target_record_even_when_file_grows(self):
        TEST_TMP_ROOT.mkdir(parents=True, exist_ok=True)
        temp_dir = tempfile.TemporaryDirectory(dir=TEST_TMP_ROOT)
        self.addCleanup(temp_dir.cleanup)
        home = Path(temp_dir.name) / "codex-home"
        sessions = home / "sessions"
        sessions.mkdir(parents=True)
        path = sessions / "thread.jsonl"
        path.write_text(json.dumps({"type": "response_item", "payload": {
            "type": "message", "role": "user", "content": [{"type": "input_image", "image_url": PNG_URL}],
        }}) + "\n")
        bridge = InlineImageBridge({THREAD_A: {"turns": []}})
        bridge.store = SyntheticSessionStore(home, {THREAD_A: path})
        original = service_module.inline_image_from_rollout

        def rewrite_target_after_scan(stream, expected_id, **options):
            result = original(stream, expected_id, **options)
            old = path.read_bytes()
            encoded = base64.b64encode(PNG_BYTES).decode("ascii")
            changed = encoded[:-5] + ("A" if encoded[-5] != "A" else "B") + encoded[-4:]
            replacement = ("data:image/png;base64," + changed).encode("ascii")
            rewritten = old.replace(PNG_URL.encode("ascii"), replacement)
            with path.open("wb") as output:
                output.write(rewritten + json.dumps({"type": "response_item", "payload": {
                    "type": "message", "role": "user", "content": [
                        {"type": "input_text", "text": "new synthetic turn"},
                    ],
                }}).encode() + b"\n")
            return result

        with patch("bridge.app.service.inline_image_from_rollout", side_effect=rewrite_target_after_scan):
            with self.assertRaises(KeyError):
                bridge.inline_image_preview(THREAD_A, PNG_ID)

    def test_rejects_remote_file_svg_malformed_oversized_and_mime_mismatch(self):
        unsupported = [
            {"type": "image", "image_url": "https://example.invalid/image.png"},
            {"type": "image", "image_url": "file:///private/image.png"},
            {"type": "input_image", "image_url": "data:image/svg+xml;base64,PHN2Zz4="},
            {"type": "input_image", "image_url": "data:image/png;base64,AAAA="},
            {"type": "input_image", "image_url": "data:image/jpeg;base64," + base64.b64encode(PNG_BYTES).decode("ascii")},
            {"type": "input_image", "image_url": "data:image/png;base64," + "A" * (MAX_INLINE_IMAGE_BASE64_CHARS + 4)},
        ]
        for block in unsupported:
            with self.subTest(kind=block["type"], has_url=block.get("image_url", "").startswith("data:")):
                projected = inline_image_attachment(block)
                self.assertEqual(projected, {"type": "image"})
        malformed_row = normalize_item({"id": "user-1", "type": "userMessage", "content": [
            {"type": "text", "text": "still visible"}, unsupported[0],
        ]})
        self.assertEqual(malformed_row["text"], "still visible")
        self.assertEqual(malformed_row["attachments"], [{"type": "image"}])
        state = user_state([{"type": "input_image", "image_url": "https://example.invalid/x"}])
        self.assertIsNone(inline_image_from_state(state, PNG_ID))
        self.assertFalse(INLINE_IMAGE_ID.fullmatch("g" * 64))

    def test_only_matching_thread_user_content_can_be_fetched(self):
        states = {
            THREAD_A: user_state([{"type": "input_text", "text": "synthetic"},
                                  {"type": "input_image", "image_url": PNG_URL}]),
            THREAD_B: user_state([{"type": "input_text", "text": "synthetic"}]),
        }
        bridge = InlineImageBridge(states)
        result = bridge.inline_image_preview(THREAD_A, PNG_ID)
        self.assertEqual(result, {"data": PNG_BYTES, "mime": "image/png", "sha256": PNG_ID})
        with self.assertRaises(KeyError):
            bridge.inline_image_preview(THREAD_B, PNG_ID)
        with self.assertRaises(ValueError):
            bridge.inline_image_preview(THREAD_A, "not-a-sha256")

    def test_http_get_serves_verified_image_bytes_and_enforces_thread_scope(self):
        TEST_TMP_ROOT.mkdir(parents=True, exist_ok=True)
        temp_dir = tempfile.TemporaryDirectory(dir=TEST_TMP_ROOT)
        self.addCleanup(temp_dir.cleanup)
        data_dir = Path(temp_dir.name)
        web_dir = data_dir / "web"
        web_dir.mkdir()
        bridge = InlineImageBridge({
            THREAD_A: user_state([{"type": "input_image", "image_url": PNG_URL}]),
            THREAD_B: user_state([]),
        })
        server = GatewayServer(
            ("127.0.0.1", 0), bridge,
            {"auth": {"mode": "none"}, "origins": ["http://127.0.0.1:0"], "port": 0, "localAccess": True},
            web_dir, data_dir=str(data_dir), api_only=True,
        )
        server.origins.add(f"http://127.0.0.1:{server.server_address[1]}")
        server.hosts.add(f"127.0.0.1:{server.server_address[1]}")
        token, auth_session = server.auth.login("", "", "127.0.0.1")
        server.timeout = 0.1
        worker = threading.Thread(target=server.serve_forever, daemon=True)
        worker.start()
        self.addCleanup(server.server_close)
        self.addCleanup(lambda: worker.join(timeout=2))
        self.addCleanup(server.shutdown)

        def get(path):
            origin = f"http://127.0.0.1:{server.server_address[1]}"
            request = urllib.request.Request(f"{origin}{path}", headers={
                "Origin": origin,
                "Cookie": f"{server.auth.cookie_name}={token}",
                "X-CSRF-Token": auth_session["csrf"],
            })
            try:
                return urllib.request.urlopen(request)
            except urllib.error.HTTPError as error:
                return error

        response = get(f"/api/sessions/{THREAD_A}/inline-images/{PNG_ID}")
        self.assertEqual(response.status, 200)
        self.assertEqual(response.headers.get_content_type(), "image/png")
        self.assertEqual(response.headers.get("Cache-Control"), "private, no-store")
        self.assertEqual(response.headers.get("X-Content-Type-Options"), "nosniff")
        self.assertEqual(response.read(), PNG_BYTES)
        response.close()

        blocked = get(f"/api/sessions/{THREAD_B}/inline-images/{PNG_ID}")
        self.assertEqual(blocked.code, 404)
        self.assertNotIn(PNG_URL.encode(), blocked.read())
        blocked.close()

        malformed = get(f"/api/sessions/{THREAD_A}/inline-images/{'g' * 64}")
        self.assertEqual(malformed.code, 404)
        malformed.close()


if __name__ == "__main__":
    unittest.main()
