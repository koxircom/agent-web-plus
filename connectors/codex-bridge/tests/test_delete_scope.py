import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from bridge.features.sessions.delete_scope import preflight_descendants
import test_standalone_delete as standalone_tests
ID = standalone_tests.ID

CHILD = "01901234-5678-7000-8000-000000000002"
OTHER = "01901234-5678-7000-8000-000000000003"

class ScopeTests(unittest.TestCase):
    def fixture(self):
        store = SimpleNamespace(deletion_descendants=Mock(return_value={"agents":[{"id":CHILD}], "limited":False}),
            deletion_metadata=lambda root, child: {"id":child,"cwd":"/workspace/work"})
        calls=[]
        def request(method,params):
            calls.append((method,params))
            if method=="thread/read":
                return {"thread":{"id":CHILD,"cwd":"/workspace/work","status":{"type":"notLoaded"}}}
            return {"data":[],"nextCursor":None}
        return store,request,calls

    def test_complete_idle_subtree_passes_read_only(self):
        store,request,calls=self.fixture()
        authorize=Mock();local=Mock()
        self.assertEqual(preflight_descendants(store,ID,request,authorize,local),(CHILD,))
        self.assertEqual([v[0] for v in calls],["thread/read","thread/queue/list"])
        self.assertEqual(authorize.call_count,2)
        self.assertEqual(local.call_count,2)

    def test_limited_unknown_malformed_and_duplicate_fail_before_rpc(self):
        for payload in ({},None,{"agents":[],"limited":True},{"agents":[]},
            {"agents":[{"id":CHILD},{"id":CHILD}],"limited":False},
            {"agents":[{"id":ID}],"limited":False},
            {"agents":[{"id":"bad"}],"limited":False}):
            store,request,calls=self.fixture();store.deletion_descendants.return_value=payload
            with self.assertRaises((ValueError,TypeError)):
                preflight_descendants(store,ID,request,lambda _:None,lambda _:None)
            self.assertEqual(calls,[])

    def test_permission_denial_precedes_native_read(self):
        store,request,calls=self.fixture()
        def deny(_): raise PermissionError("outside allowed root")
        with self.assertRaises(PermissionError):
            preflight_descendants(store,ID,request,deny,lambda _:None)
        self.assertEqual(calls,[])

    def test_active_unknown_identity_and_directory_fail(self):
        for patch in ({"status":{"type":"active"}},{"status":{}},{"id":OTHER},{"cwd":"/outside"}):
            store,request,calls=self.fixture()
            def altered(method,params):
                response=request(method,params)
                if method=="thread/read": response["thread"].update(patch)
                return response
            with self.assertRaises((ValueError,PermissionError)):
                preflight_descendants(store,ID,altered,lambda _:None,lambda _:None)
            self.assertNotIn("thread/queue/list",[c[0] for c in calls])

    def test_queue_pending_paginated_malformed_and_timeout_fail(self):
        for payload in ({"data":[{}]},{"data":[],"nextCursor":"more"},{},None,"timeout"):
            store,request,calls=self.fixture()
            def altered(method,params):
                if method=="thread/queue/list":
                    if payload=="timeout": raise TimeoutError("read-only timeout")
                    return payload
                return request(method,params)
            with self.assertRaises((ValueError,TimeoutError)):
                preflight_descendants(store,ID,altered,lambda _:None,lambda _:None)

    def test_membership_change_rejects(self):
        store,request,calls=self.fixture()
        store.deletion_descendants.side_effect=[{"agents":[{"id":CHILD}],"limited":False},
                                    {"agents":[{"id":CHILD},{"id":OTHER}],"limited":False}]
        with self.assertRaisesRegex(ValueError,"changed"):
            preflight_descendants(store,ID,request,lambda _:None,lambda _:None)

    def test_local_queue_changes_while_reading_fail(self):
        store,request,calls=self.fixture()
        local=Mock(side_effect=[None,ValueError("unknown submission")])
        with self.assertRaisesRegex(ValueError,"unknown submission"):
            preflight_descendants(store,ID,request,lambda _:None,local)

class IntegrationTests(unittest.TestCase):
    def test_standalone_limited_subtree_blocks_actual_dispatch(self):
        fixture=standalone_tests.DeleteTests()
        b,backend=fixture.fixture("/home/koxir/CODEX")
        b.web_history.deletion_descendants=lambda _: {"agents":[],"limited":True}
        with self.assertRaisesRegex(ValueError,"incomplete"):
            b.delete_thread(ID)
        self.assertNotIn("thread/delete",[m for m,_ in backend.calls])
        self.assertIn(ID,b.records["threads"])

    def test_standalone_descendant_outside_acl_blocks_dispatch(self):
        b,backend=standalone_tests.DeleteTests().fixture("/home/koxir/CODEX")
        b.web_history.deletion_descendants=lambda _: {"agents":[{"id":CHILD}],"limited":False}
        b.web_history.deletion_metadata=lambda root,x: {"id":x,"cwd":"/outside"}
        with self.assertRaises((ValueError,PermissionError)):
            b.delete_thread(ID)
        self.assertNotIn("thread/delete",[m for m,_ in backend.calls])


class NativeEdgeTests(unittest.TestCase):
    def store(self, edges=None):
        import sqlite3
        from bridge.features.sessions.store import SessionStore
        conn=sqlite3.connect(":memory:")
        self.addCleanup(conn.close)
        if edges is not None:
            conn.execute("CREATE TABLE thread_spawn_edges(parent_thread_id TEXT, child_thread_id TEXT)")
            conn.executemany("INSERT INTO thread_spawn_edges VALUES (?,?)",edges)
            conn.commit()
        store=SessionStore.__new__(SessionStore)
        store._connect=lambda:conn
        store.get=lambda _: {"id":ID}
        return store

    def test_edges_not_display_source_are_authoritative(self):
        store=self.store([(ID,CHILD),(CHILD,OTHER)])
        self.assertEqual(store.deletion_descendants(ID),
                         {"agents":[{"id":CHILD},{"id":OTHER}],"limited":False})

    def test_missing_schema_does_not_mean_empty(self):
        with self.assertRaisesRegex(ValueError,"schema"):
            self.store().deletion_descendants(ID)

    def test_cycle_rejected(self):
        with self.assertRaisesRegex(ValueError,"cycle"):
            self.store([(ID,CHILD),(CHILD,ID)]).deletion_descendants(ID)

    def test_129_children_is_explicitly_limited(self):
        import uuid
        edges=[(ID,str(uuid.uuid4())) for _ in range(129)]
        self.assertTrue(self.store(edges).deletion_descendants(ID)["limited"])

    def test_empty_authoritative_graph_passes(self):
        self.assertEqual(self.store([]).deletion_descendants(ID),{"agents":[],"limited":False})


class WindowsAdmissionTests(unittest.TestCase):
    def test_windows_limited_closure_prevents_native_delete(self):
        import test_windows_delete as fixtures
        from unittest.mock import patch
        fixture=fixtures.WindowsDeleteTests()
        fixture.setUp()
        try:
            fixture.bridge.store.deletion_descendants.return_value={"agents":[],"limited":True}
            calls=[]
            def request(method,params):
                calls.append(method)
                if method=="thread/read":
                    return {"thread":{"id":fixture.thread,"cwd":str(fixture.root),"status":{"type":"idle"}}}
                return {"data":[],"nextCursor":None}
            with patch("bridge.features.sessions.create._runtime_operation",
                       side_effect=lambda exe,home,cwd,op,**kw:op(request)):
                with self.assertRaisesRegex(ValueError,"incomplete"):
                    fixture.bridge.message_action(fixture.thread,{"action":"delete"})
            self.assertNotIn("thread/delete",calls)
        finally:
            fixture.tearDown()
