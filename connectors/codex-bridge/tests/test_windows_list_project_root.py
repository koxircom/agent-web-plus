import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import UUID

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from bridge.clients.codex.windows_desktop import WindowsDesktopBridge


def synthetic_catalog(base):
    root = base / "team-a" / "Atlas"
    child = root / "src"
    other = base / "team-b" / "Atlas"
    child.mkdir(parents=True, exist_ok=True)
    other.mkdir(parents=True, exist_ok=True)
    workspaces = [{"key": key, "name": folder.name, "path": folder}
                  for key, folder in (("a", root), ("b", other))]
    rows = [{"id": str(UUID(int=i)), "cwd": str(cwd), "name": name, "updated_at": 1700000000 + i}
            for i, (cwd, name) in enumerate(((root, "root"), (child, "child"), (other, "other")), 1)]
    store = Mock()
    store.list.return_value = rows
    # Exercise the actual list method with only a synthetic store and directories.
    listed = WindowsDesktopBridge.list(SimpleNamespace(store=store, workspaces=workspaces))
    return rows, listed


class WindowsListProjectRootTest(unittest.TestCase):
    def test_root_and_child_share_only_their_configured_root(self):
        with tempfile.TemporaryDirectory() as tmp:
            rows, listed = synthetic_catalog(Path(tmp).resolve())
            self.assertEqual([r["projectRoot"] for r in listed],
                             [rows[0]["cwd"], rows[0]["cwd"], rows[2]["cwd"]])
            self.assertEqual([r["projectName"] for r in listed], ["Atlas"] * 3)
            self.assertEqual([r["project"] for r in listed], ["a", "a", "b"])
            self.assertEqual([(r["id"], r["cwd"]) for r in listed],
                             [(r["id"], r["cwd"]) for r in rows])


if __name__ == "__main__":
    unittest.main()
