import tempfile,threading,unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from bridge.clients.codex.standalone import StandaloneBridge
from bridge.clients.codex.shared_runtime import SharedRuntime
from bridge.clients.codex.runtime_update import RuntimeUpdate

class CliVersionTest(unittest.TestCase):
    def bridge(self, path):
        b=StandaloneBridge.__new__(StandaloneBridge)
        b.executable=str(path);b.cli_version_lock=threading.Lock();b.cli_version_cache=None
        return b
    def test_exact_executor_cached_and_bounded(self):
        with tempfile.TemporaryDirectory() as d:
            executable=Path(d)/'codex';executable.write_text('fixture')
            b=self.bridge(executable)
            with patch('bridge.clients.codex.standalone.subprocess.run',return_value=SimpleNamespace(stdout='codex-cli 0.162.1\n')) as run:
                self.assertEqual(b.cli_version()['codexCliInstalledVersion'],'0.162.1')
                self.assertIsNone(b.cli_version()['codexCliRunningVersion'])
                self.assertEqual(run.call_count,1)
                self.assertEqual(run.call_args.args[0],[str(executable),'--version'])
                self.assertEqual(run.call_args.kwargs['timeout'],3)
    def test_invalid_output_is_unknown_never_pi_version(self):
        with tempfile.TemporaryDirectory() as d:
            executable=Path(d)/'codex';executable.write_text('fixture')
            with patch('bridge.clients.codex.standalone.subprocess.run',return_value=SimpleNamespace(stdout='pi 1.3.0')):
                self.assertIsNone(self.bridge(executable).cli_version()['codexCliVersion'])

    def test_external_running_self_report_is_live_scoped_and_never_installed(self):
        with tempfile.TemporaryDirectory() as d:
            executable=Path(d)/'codex';executable.write_text('fixture')
            b=self.bridge(executable); b.history_home=Path('/synthetic/codex-home')
            b.history_socket='/proc/1/root/tmp/synthetic-socket'
            b.runtime_updates=RuntimeUpdate(executable,b.history_home,b.history_socket)
            runtime=SharedRuntime(b.history_socket,lambda _:None,home=b.history_home)
            b.history_runtime=runtime
            runtime._active=SimpleNamespace(alive=True,reported_version='0.171.0')
            with patch.object(b.runtime_updates, 'command') as command:
                observed=b.cli_version()
                self.assertIsNone(observed['codexCliInstalledVersion'])
                self.assertEqual(observed['codexCliRunningVersion'],'0.171.0')
                self.assertEqual(observed['codexCliRunningVersionSource'],'server-initialize')
                runtime._active.alive=False
                disconnected=b.cli_version()  # cache must not retain a dead connection's report
                self.assertIsNone(disconnected['codexCliRunningVersion'])
                self.assertNotIn('codexCliRunningVersionSource',disconnected)
                runtime._active.alive=True;runtime.socket_path='/proc/1/root/tmp/other'
                self.assertIsNone(b.cli_version()['codexCliRunningVersion'])
                runtime.socket_path=b.history_socket;runtime.home=Path('/other')
                self.assertIsNone(b.cli_version()['codexCliRunningVersion'])
                command.assert_not_called()
