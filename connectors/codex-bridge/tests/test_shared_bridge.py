"""Shared history ownership contracts; no real model, daemon or user data."""
import copy
import json
import sys
import subprocess
import tempfile
import threading
import uuid
from weakref import WeakValueDictionary
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from bridge.clients.codex.standalone import StandaloneBridge, Chat
from bridge.clients.codex.wsl_history import WslHistory
from bridge.features.sessions.side_chat import SideChat

ID='01901234-5678-7000-8000-000000000001'
class SharedBridgeTests(unittest.TestCase):
    def fixture(self, root):
        class Backend:
            shared=True
            process=SimpleNamespace(poll=lambda:None)
            def __init__(self): self.calls=[];self.status='idle';self.cwd=root;self.thread_id=ID
            def start(self): return self
            def request(self, method, params, timeout=30):
                self.calls.append((method,params))
                return {'thread':{'id':self.thread_id,'cwd':self.cwd,'status':{'type':self.status}},'model':'model','reasoningEffort':'high'}
            def write(self,value): self.calls.append(('write',value))
        backend=Backend();bridge=StandaloneBridge.__new__(StandaloneBridge)
        bridge.records={'threads':{ID:{'title':'原会话','cwd':root,'runtime':'history'}},'titleOverrides':{}}
        bridge.history=None;bridge.registry_lock=threading.RLock();bridge.lock=threading.RLock();bridge.uploads=None;bridge.catalog_reader=None;bridge.save=lambda:None;bridge.workspaces=[{'path':Path(root)}]
        bridge.history_observation_locks=WeakValueDictionary()
        chat=Chat(bridge,ID,backend.request('fixture',{}),backend);bridge.live={ID:chat};bridge.history_runtime=backend;bridge.runtime=SimpleNamespace(write=lambda _:self.fail('unrelated runtime received a reply'));bridge.closed=threading.Event()
        return bridge,chat,backend

    @staticmethod
    def _git(cwd, *args):
        subprocess.run(['git', '-C', str(cwd), *args], check=True,
                       stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)

    def managed_fixture(self, base, old_cwd=None):
        projects=base/'projects';managed=base/'managed';home=base/'codex-home'
        for path in (projects,managed,home): path.mkdir(parents=True,exist_ok=True)
        repo=projects/'repo';repo.mkdir()
        self._git(repo,'init','--quiet')
        self._git(repo,'config','user.email','fixture@example.invalid')
        self._git(repo,'config','user.name','Fixture')
        self._git(repo,'commit','--allow-empty','-m','fixture','--quiet')
        worktree=managed/'awp-worktree'
        self._git(repo,'worktree','add','--detach',str(worktree))
        source=Path(old_cwd) if old_cwd else projects
        b,c,r=self.fixture(str(source))
        workspace={'key':'project','name':'Project','path':projects}
        b.workspaces=[workspace]
        b.history=WslHistory(home,[workspace],managed)
        b.history.get=lambda _: {'cwd':str(source),'title':'原会话'}
        b.history_runtime=r
        b._history_backend=lambda:r
        return b,c,r,projects,managed,repo,worktree

    def test_native_name_notification_uses_thread_name_schema(self):
        with tempfile.TemporaryDirectory() as root:
            b,c,_=self.fixture(root)
            b._runtime_event({'method':'thread/name/updated','params':{'threadId':ID,'threadName':'桌面原生名称'}}, 'history')
            self.assertEqual(c.view()['title'], '桌面原生名称')

    def test_shared_resume_preserves_original_active_status(self):
        with tempfile.TemporaryDirectory() as root:
            b,c,r=self.fixture(root);r.status='active';c.refresh_shared_state()
            self.assertEqual(c.state['threadRuntimeStatus']['type'],'active')
            self.assertEqual(r.calls[-1],('thread/resume',{'threadId':ID,'excludeTurns':True}))

    def test_refresh_rechecks_uncertain_registry_after_native_resume(self):
        with tempfile.TemporaryDirectory() as root:
            bridge, chat, backend = self.fixture(root)
            original = backend.request
            def mark_uncertain(method, params, timeout=30):
                result = original(method, params, timeout)
                bridge.__dict__.setdefault('shared_worktree_uncertain', {})[ID] = True
                return result
            backend.request = mark_uncertain
            with self.assertRaisesRegex(PermissionError, '登记结果未确认'):
                chat.refresh_shared_state()
            self.assertEqual(chat.state['cwd'], root)

    def test_refresh_migrates_registered_history_to_same_repo_worktree(self):
        with tempfile.TemporaryDirectory() as temp:
            b,c,r,projects,_,repo,worktree=self.managed_fixture(Path(temp))
            r.cwd=str(worktree)
            c.refresh_shared_state()
            self.assertEqual(c.state['cwd'],str(worktree))
            self.assertEqual(b.records['threads'][ID]['cwd'],str(worktree))
            self.assertEqual(b._scoped_record(ID)['cwd'],str(worktree))
            self.assertEqual(b.records['threads'][ID]['runtime'],'history')

    def test_old_refresh_cannot_publish_after_new_owner_migrates_workspace(self):
        with tempfile.TemporaryDirectory() as temp:
            bridge, old, backend, projects, _, _, worktree = self.managed_fixture(Path(temp))
            backend.cwd = str(worktree)
            resume_returned = threading.Event()
            release = threading.Event()
            errors = []
            original = backend.request
            def delayed(method, params, timeout=30):
                result = original(method, params, timeout)
                if method == 'thread/resume' and threading.current_thread().name == 'old-refresh':
                    resume_returned.set()
                    if not release.wait(10):
                        raise TimeoutError('old refresh was not released')
                return result
            backend.request = delayed
            bridge._resume_history = lambda _backend, identifier: {'thread': {'id':identifier, 'cwd':str(worktree), 'turns':[]}}
            bridge._start_queue = lambda _: None
            old_refresh = threading.Thread(target=lambda:self._capture_error(old.refresh_shared_state, errors), name='old-refresh')
            with patch.object(Chat, 'refresh_native_goal', lambda _chat:None):
                old_refresh.start()
                try:
                    self.assertTrue(resume_returned.wait(5), 'old refresh did not reach the barrier')
                    old.closed = True
                    current = bridge.session(ID)
                    self.assertIsNot(current, old)
                    self.assertEqual(bridge.records['threads'][ID]['cwd'], str(worktree))
                    self.assertEqual(current.state['cwd'], str(worktree))
                finally:
                    release.set()
                    old_refresh.join(10)
            self.assertFalse(old_refresh.is_alive())
            self.assertEqual(len(errors), 1)
            self.assertEqual(type(errors[0]).__name__, 'StaleSharedChatError', str(errors[0]))
            self.assertIs(bridge.live[ID], current)
            self.assertEqual(bridge.records['threads'][ID]['cwd'], str(worktree))
            self.assertEqual(current.state['cwd'], str(worktree))
            self.assertEqual(old.state['cwd'], str(projects))

    def test_replaced_owner_rejects_send_queue_view_and_timeline(self):
        with tempfile.TemporaryDirectory() as root:
            bridge, old, backend = self.fixture(root)
            current = Chat(bridge, ID, backend.request('fixture', {}), backend,
                           entry=copy.deepcopy(bridge.records['threads'][ID]))
            bridge.live[ID] = current
            submission = str(uuid.uuid4())
            with self.assertRaises(PermissionError):
                old.send('synthetic message', submission, mode='send')

            old.submissions[submission] = {'status': 'queued', 'text': 'synthetic message',
                                           'mode': 'queue', 'workMode': 'default'}
            old.queue_event.set()
            old._queue_loop()
            self.assertFalse(any(method in ('turn/start', 'turn/steer', 'thread/queue/add')
                                 for method, _params in backend.calls))

            bridge._read_session_source = lambda _thread_id, include_queue=True: (old, [], None)
            with self.assertRaises(PermissionError):
                bridge.view(ID, metadata=True)
            with self.assertRaises(PermissionError):
                bridge._timeline_read_snapshot(ID, 'page')

    def test_shared_events_are_published_only_to_current_owner(self):
        with tempfile.TemporaryDirectory() as root:
            bridge, old, backend = self.fixture(root)
            current = Chat(bridge, ID, backend.request('fixture', {}), backend,
                           entry=copy.deepcopy(bridge.records['threads'][ID]))
            bridge.live[ID] = current
            bridge._runtime_event({'method': 'thread/name/updated',
                                   'params': {'threadId': ID, 'threadName': 'current owner'}}, 'history')
            self.assertEqual(current.state['title'], 'current owner')
            self.assertNotEqual(old.state['title'], 'current owner')

    def test_receipt_result_is_discarded_when_owner_changes_during_history_read(self):
        with tempfile.TemporaryDirectory() as root:
            bridge, old, backend = self.fixture(root)
            submission = str(uuid.uuid4())
            old.submissions[submission] = {'status': 'accepted'}
            bridge.history_socket = 'synthetic-socket'
            entered, release = threading.Event(), threading.Event()

            def confirmed_user_receipt(_thread_id, _submission_id):
                entered.set()
                if not release.wait(5):
                    raise TimeoutError('receipt barrier was not released')
                return True

            bridge.history = SimpleNamespace(confirmed_user_receipt=confirmed_user_receipt)
            bridge._record = lambda _thread_id: bridge.records['threads'][ID]
            errors = []
            worker = threading.Thread(target=lambda: self._capture_error(
                lambda: bridge.submission_receipt(ID, submission), errors))
            worker.start()
            self.assertTrue(entered.wait(5), 'receipt read did not reach its barrier')
            current = Chat(bridge, ID, backend.request('fixture', {}), backend,
                           entry=copy.deepcopy(bridge.records['threads'][ID]))
            bridge.live[ID] = current
            old.closed = True
            release.set()
            worker.join(10)
            self.assertFalse(worker.is_alive())
            self.assertEqual(len(errors), 1)
            self.assertEqual(type(errors[0]).__name__, 'StaleSharedChatError')

    def test_blocked_resume_for_one_owner_does_not_block_another_session(self):
        with tempfile.TemporaryDirectory() as root:
            bridge, first, backend = self.fixture(root)
            second_id = '01901234-5678-7000-8000-000000000002'
            second_entry = {'title': 'second', 'cwd': root, 'runtime': 'history'}
            bridge.records['threads'][second_id] = second_entry
            backend.thread_id = ID
            second_backend_result = backend.request
            first_entered, release_first = threading.Event(), threading.Event()

            def blocked_request(method, params, timeout=30):
                if method == 'thread/resume' and params.get('threadId') == ID:
                    first_entered.set()
                    if not release_first.wait(5):
                        raise TimeoutError('first owner barrier was not released')
                    result = second_backend_result(method, params, timeout)
                    result['thread']['id'] = ID
                    return result
                result = second_backend_result(method, params, timeout)
                if method == 'thread/resume':
                    result['thread']['id'] = params['threadId']
                return result

            backend.request = blocked_request
            second = Chat(bridge, second_id,
                          {'thread': {'id': second_id, 'cwd': root, 'status': {'type': 'idle'}}},
                          backend, entry=second_entry)
            bridge.live[second_id] = second
            errors = []
            worker = threading.Thread(target=lambda: self._capture_error(first.refresh_shared_state, errors))
            worker.start()
            try:
                self.assertTrue(first_entered.wait(5), 'first owner did not reach its resume barrier')
                second.refresh_shared_state()
            finally:
                release_first.set()
                worker.join(10)
            self.assertFalse(worker.is_alive())
            self.assertEqual(errors, [])
            self.assertTrue(any(method == 'thread/resume' and params.get('threadId') == second_id
                                for method, params in backend.calls))

    def test_reconnect_migrates_registered_history_before_chat_creation(self):
        with tempfile.TemporaryDirectory() as temp:
            b,c,r,projects,_,repo,worktree=self.managed_fixture(Path(temp))
            r.cwd=str(worktree)
            b.live={}
            b._resume_history=lambda _backend,identifier:{'thread':{'id':identifier,'cwd':str(worktree),'turns':[]}}
            b._start_queue=lambda _:None
            chat=b.session(ID)
            self.assertEqual(chat.state['cwd'],str(worktree))
            self.assertEqual(b.records['threads'][ID]['cwd'],str(worktree))
            self.assertEqual(b._scoped_record(ID)['cwd'],str(worktree))

    def test_refresh_rejects_unregistered_worktree_and_keeps_cached_cwd(self):
        with tempfile.TemporaryDirectory() as temp:
            b,c,r,projects,managed,repo,worktree=self.managed_fixture(Path(temp))
            fake=managed/'fake';fake.mkdir()
            r.cwd=str(fake)
            with self.assertRaises(PermissionError):c.refresh_shared_state()
            self.assertEqual(c.state['cwd'],str(projects))
            self.assertEqual(b.records['threads'][ID]['cwd'],str(projects))

    def test_refresh_rejects_cross_repo_and_cross_thread_results(self):
        with tempfile.TemporaryDirectory() as temp:
            b,c,r,projects,managed,repo,worktree=self.managed_fixture(Path(temp),Path(temp)/'projects'/'repo')
            other=projects/'other';other.mkdir()
            self._git(other,'init','--quiet')
            self._git(other,'config','user.email','fixture@example.invalid')
            self._git(other,'config','user.name','Fixture')
            self._git(other,'commit','--allow-empty','-m','fixture','--quiet')
            other_worktree=managed/'other-worktree'
            self._git(other,'worktree','add','--detach',str(other_worktree))
            r.cwd=str(other_worktree)
            with self.assertRaises(PermissionError):c.refresh_shared_state()
            self.assertEqual(c.state['cwd'],str(repo))
            self.assertEqual(b.records['threads'][ID]['cwd'],str(repo))
            r.cwd=str(worktree);r.thread_id='01901234-5678-7000-8000-000000000099'
            with self.assertRaises(PermissionError):c.refresh_shared_state()
            self.assertEqual(c.state['cwd'],str(repo))
            self.assertEqual(b.records['threads'][ID]['cwd'],str(repo))

    def test_refresh_revalidates_worktree_identity_during_concurrent_replacement(self):
        with tempfile.TemporaryDirectory() as temp:
            b,c,r,projects,managed,repo,worktree=self.managed_fixture(Path(temp))
            r.cwd=str(worktree)
            history=b.history;original=history.managed_identity
            entered=threading.Event();release=threading.Event();errors=[];identity_calls=[]
            def blocked_identity(path):
                identity=original(path)
                if Path(path)==worktree:
                    identity_calls.append(path)
                if Path(path)==worktree and len(identity_calls)==2:
                    entered.set()
                    if not release.wait(5):raise TimeoutError('test replacement was not released')
                return identity
            history.managed_identity=blocked_identity
            worker=threading.Thread(target=lambda:self._capture_error(c.refresh_shared_state,errors))
            worker.start()
            self.assertTrue(entered.wait(5),'refresh did not reach its identity check')
            moved=managed/'moved-worktree'
            worktree.rename(moved)
            worktree.mkdir()
            (worktree/'.git').write_text((moved/'.git').read_text())
            release.set();worker.join(10)
            self.assertFalse(worker.is_alive(),'refresh did not finish')
            self.assertEqual(len(errors),1)
            self.assertIsInstance(errors[0],PermissionError)
            self.assertEqual(c.state['cwd'],str(projects))
            self.assertEqual(b.records['threads'][ID]['cwd'],str(projects))

    def test_refresh_save_error_reads_back_registry_and_blocks_uncertain_path_use(self):
        with tempfile.TemporaryDirectory() as temp:
            b,c,r,projects,_,repo,worktree=self.managed_fixture(Path(temp))
            path=Path(temp)/'registry.json';b.path=path
            path.write_text(json.dumps(b.records))
            r.cwd=str(worktree)
            b.save=lambda: (_ for _ in ()).throw(OSError('fixture write failed'))
            with self.assertRaises(OSError):c.refresh_shared_state()
            self.assertEqual(c.state['cwd'],str(projects))
            self.assertEqual(b.records['threads'][ID]['cwd'],str(projects))
            self.assertEqual(b._record(ID)['cwd'],str(projects))

            def write_then_fail():
                path.write_text(json.dumps(b.records))
                raise OSError('fixture fsync result unknown')
            b.save=write_then_fail
            with self.assertRaisesRegex(PermissionError,'重载后重新验证'):
                c.refresh_shared_state()
            self.assertEqual(json.loads(path.read_text())['threads'][ID]['cwd'],str(worktree))
            self.assertEqual(c.state['cwd'],str(worktree))
            self.assertEqual(b.records['threads'][ID]['cwd'],str(worktree))
            with self.assertRaisesRegex(PermissionError,'登记结果未确认'):
                b._record(ID)

    @staticmethod
    def _capture_error(callback, errors):
        try:callback()
        except Exception as error:errors.append(error)

    def test_auto_queues_real_active_and_sends_real_idle(self):
        with tempfile.TemporaryDirectory() as root:
            b,c,r=self.fixture(root);b._adopt_record=lambda _:None;b.session=lambda _:c;c.send=lambda *_args,**kw:{'mode':kw['mode']}
            r.status='active';self.assertEqual(b.send(ID,'消息','submission',mode='auto')['mode'],'queue')
            r.status='idle';self.assertEqual(b.send(ID,'消息','submission',mode='auto')['mode'],'send')
            self.assertEqual(b.send(ID,'计划消息','plan-submission',mode='queue',work_mode='plan')['mode'],'send')

    def test_foreign_requests_are_not_exposed_or_answered(self):
        with tempfile.TemporaryDirectory() as root:
            b,c,r=self.fixture(root)
            b._runtime_event({'id':1,'method':'item/commandExecution/requestApproval','params':{'threadId':ID,'turnId':'desktop-turn'}},'history')
            b._runtime_event({'id':2,'method':'item/tool/call','params':{'threadId':'other-thread','turnId':'other-turn'}},'history')
            self.assertEqual(c.state['requests'],[]);self.assertFalse(any(m=='write'for m,_ in r.calls))

    def test_own_request_race_waits_for_the_confirmed_turn_id(self):
        with tempfile.TemporaryDirectory() as root:
            b,c,r=self.fixture(root);c.submissions={'s':{'status':'unknown'}}
            c._event({'id':3,'method':'item/commandExecution/requestApproval','params':{'threadId':ID,'turnId':'web-turn'}})
            self.assertEqual(c.state['requests'],[])
            c.submissions['s'].update(status='accepted',turnId='web-turn');c._sync_shared_requests()
            self.assertEqual([x['id']for x in c.state['requests']],[3])
            c._event({'method':'serverRequest/resolved','params':{'threadId':ID,'requestId':3}})
            self.assertEqual(c.state['requests'],[])

    def test_foreign_turn_start_cannot_claim_an_unknown_web_submission(self):
        with tempfile.TemporaryDirectory() as root:
            b,c,r=self.fixture(root);c.submissions={'s':{'status':'unknown','mode':'send'}}
            c._event({'method':'turn/started','params':{'threadId':ID,'turn':{'id':'desktop-turn','status':'inProgress'}}})
            self.assertNotIn('turnId',c.submissions['s'])

    def test_shared_disconnect_does_not_stop_the_independent_backend(self):
        with tempfile.TemporaryDirectory() as root:
            b,c,r=self.fixture(root);other=SimpleNamespace(backend=b.runtime,_event=lambda _:self.fail('web chat was disconnected'));b.live['other']=other
            b._runtime_event({'method':'bridge/disconnected'},'history')
            self.assertFalse(b.closed.is_set());self.assertFalse(c.ready);self.assertIn('不会自动重发',c.error)

    def test_shared_turn_does_not_override_native_permissions(self):
        with tempfile.TemporaryDirectory() as root:
            b,c,r=self.fixture(root)
            c.runtime.request('turn/start',{'threadId':ID,'approvalPolicy':'never','sandboxPolicy':{'type':'dangerFullAccess'},'runtimeWorkspaceRoots':['/'],'input':[]})
            self.assertEqual(r.calls[-1][1],{'threadId':ID,'input':[]})

    def test_dispatch_rechecks_busy_state_before_starting(self):
        with tempfile.TemporaryDirectory() as root:
            b,c,r=self.fixture(root);r.status='active';row={'mode':'queue','status':'queued'};c.submissions={'s':row}
            with patch.object(SideChat,'_dispatch',side_effect=AssertionError('must not start a concurrent turn')):
                self.assertEqual(c._dispatch('s',row),{'id':'s','status':'queued'})
            row['mode']='send'
            with self.assertRaisesRegex(ValueError,'正在运行任务'):c._dispatch('s',row)

    def test_shared_join_reads_metadata_and_keeps_scoped_local_history(self):
        with tempfile.TemporaryDirectory() as root:
            b,c,r=self.fixture(root)
            saved=SimpleNamespace(condition=threading.RLock(),state={'turns':[{'turnId':'original','items':[]}]})
            calls=[]
            b.history=SimpleNamespace(session=lambda identifier,full: (calls.append(full),saved)[1])
            result=b._resume_history(r,ID)
            self.assertEqual(r.calls[-1],('thread/resume',{'threadId':ID,'excludeTurns':True}))
            self.assertEqual(result['thread']['turns'][0]['turnId'],'original')
            self.assertEqual(calls,[False])

    def test_offline_history_retains_durable_image_and_request_identity(self):
        from bridge.features.sessions.timeline import Timeline
        with tempfile.TemporaryDirectory() as root:
            b,c,r=self.fixture(root)
            b.records['threads'][ID]['submissions']={'s':{'turnId':'t','status':'accepted','mode':'send','text':'图片消息','clientRequestId':'web-request','attachments':[{'id':'upload','name':'image.png','image':True}]}}
            saved=SimpleNamespace(condition=threading.RLock(),submissions={},timeline=Timeline(),sequence=1,view=lambda **_options:{'id':ID,'sequence':1,'title':'原会话','turns':[{'id':'t','status':'completed','messages':[{'id':'u','role':'user','kind':'userMessage','text':'图片消息'}]}]})
            b.session=lambda *_args,**_kw:saved;b._annotate_upload_attachments=lambda *_:None
            result=b.timeline_read(ID)
            user=next(row for row in result['rows']if row['role']=='user')
            self.assertEqual(user['attachments'][0]['uploadId'],'upload')
            self.assertEqual(user['requestId'],'web-request')

    def test_offline_history_fallback_receipt_keeps_generation(self):
        from bridge.features.sessions.timeline import Timeline
        with tempfile.TemporaryDirectory() as root:
            b,c,r=self.fixture(root);checked=[]
            b.records['threads'][ID]['submissions']={'s':{'turnId':'t','status':'accepted','mode':'send','clientRequestId':'web-request'}}
            b.history=SimpleNamespace(confirmed_user_receipt=lambda *args: (checked.append(args), True)[1])
            saved=SimpleNamespace(condition=threading.RLock(),submissions={},timeline=Timeline(),sequence=1,view=lambda **_options:{'id':ID,'sequence':1,'title':'原会话','turns':[{'id':'t','status':'completed','messages':[{'id':'u','role':'user','kind':'userMessage','text':'历史消息','connectionGeneration':'opaque-generation-1'}]}]})
            b.session=lambda *_args,**_kw:saved;b._annotate_upload_attachments=lambda *_:None
            result=b.timeline_read(ID)
            user=next(row for row in result['rows'] if row['role']=='user')
            self.assertTrue(user['deliveryConfirmed'])
            self.assertEqual(user['requestId'],'web-request')
            self.assertEqual(user['connectionGeneration'],'opaque-generation-1')
            self.assertEqual(checked,[(ID,'s')])

    def test_read_only_shared_observer_never_creates_a_durable_web_record(self):
        with tempfile.TemporaryDirectory() as root:
            b,c,r=self.fixture(root)
            b.records['threads'].clear()
            b.history=SimpleNamespace(get=lambda _: {'cwd':root,'title':'原会话'})
            b._history_backend=lambda:r
            b._resume_history=lambda *_:{'thread':{'id':ID,'cwd':root,'turns':[],'status':{'type':'active'}},'model':'model'}
            b.live={};b._start_queue=lambda _:None
            observed=b._observe_history(ID);observed.persist()
            self.assertEqual(b.records['threads'],{})
            self.assertEqual(observed.state['threadRuntimeStatus']['type'],'active')
            self.assertIs(b._observe_history(ID),observed)

    def test_registered_shared_history_observes_native_state_on_read(self):
        with tempfile.TemporaryDirectory() as root:
            b,c,r=self.fixture(root);b.live={};b.history=object();b.history_socket='/configured/socket'
            b._observe_history=lambda identifier:c
            self.assertIs(b.session(ID,attach=False),c)

    def test_rename_of_a_read_only_observer_keeps_its_title_without_adopting(self):
        with tempfile.TemporaryDirectory() as root:
            b,c,r=self.fixture(root);b.records['threads'].clear();b._scoped_record=lambda _: {'runtime':'history', 'cwd':root}
            native={'name':'原会话','cwd':root}
            original=r.request
            def request(method,params,timeout=30):
                if method=='thread/name/set': native['name']=params['name']
                return original(method,params,timeout)
            r.request=request
            b.history=SimpleNamespace(get=lambda _:native,workspace=lambda _: {'name':'test','key':'test'},rollout_path=lambda _:None)
            b._history_backend=lambda: r
            b.view=lambda identifier:c.state
            b.rename(ID,'新名称')
            self.assertIn(('thread/name/set', {'threadId': ID, 'name': '新名称'}), r.calls)
            self.assertNotIn(ID, b.records['titleOverrides'])
            self.assertEqual(b.records['threads'],{})
            self.assertEqual(c.state['title'],'新名称')

    def test_shared_disconnect_is_scoped_by_backend(self):
        with tempfile.TemporaryDirectory() as root:
            b,c,r=self.fixture(root);events=[];b.live['web']=SimpleNamespace(backend=b.runtime,_event=events.append)
            b._runtime_event({'method':'turn/completed','params':{'threadId':'web','turn':{'id':'foreign','status':'completed'}}},'history')
            self.assertEqual(events,[])

if __name__=='__main__':unittest.main()
