import importlib.util
import json
import tempfile
import unittest
from pathlib import Path
spec = importlib.util.spec_from_file_location('publication', Path(__file__).with_name('check-publication.py'))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

class PublicationGateTest(unittest.TestCase):
    def test_reports_credential_field_without_value(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp); p = root/'demo/mock'; p.mkdir(parents=True)
            (p/'config.json').write_text(json.dumps({'providers': {'example': {'apiKey': 'not-a-real-but-nonempty-value'}}}))
            result = module.inspect(root)
            self.assertEqual(result['status'], 'failed')
            self.assertNotIn('not-a-real-but-nonempty-value', json.dumps(result))
            self.assertIn('credential-field-in-demo-fixture', str(result))
    def test_rejects_personal_paths_and_live_private_endpoints(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp); (root/'unsafe.js').write_text('const a="/home/private_operator/work"; fetch("http://10.22.33.44:8080");')
            categories = {r['category'] for r in module.inspect(root)['findings']}
            self.assertEqual(categories, {'personal-home-path', 'private-network-endpoint'})
    def test_allows_reserved_examples_and_legacy_compatibility_keys(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp); (root/'safe.js').write_text('const path="/home/demo/.pi/agent"; const url="https://example.invalid"; const key="pi-web:settings-navigation";')
            self.assertEqual(module.inspect(root)['status'], 'passed')
    def test_emscripten_virtual_home_is_not_a_private_host_path(self):
        for artifact in (False, True):
            safe = b'var env={USER:"web_user",HOME:"/home/web_user"};'
            self.assertEqual(module.inspect_entry('public/engine.js', safe, artifact=artifact), [])
            unsafe = safe + b'var path="/home/private_operator/contracts";'
            findings = module.inspect_entry('public/engine.js', unsafe, artifact=artifact)
            self.assertEqual([r['category'] for r in findings], ['personal-home-path'])
    def test_excludes_untracked_build_and_dependencies_but_blocks_runtime_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp); (root/'.next').mkdir(); (root/'.next/ignored.js').write_text('sk-'+'z'*24)
            (root/'tsconfig.tsbuildinfo').write_text('/home/private_operator/cache')
            (root/'auth.json').write_text('{}')
            self.assertEqual(module.inspect(root)['findings'], [{'path':'auth.json','category':'runtime-or-secret-file'}])

    def test_blocks_real_feishu_webhook_and_config_file_while_allowing_placeholders(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            real_hook = 'https://open.feishu.cn/' + 'open-apis/bot/v2/hook/' + '9f8e7d6c-5b4a-3210-fedc-ba9876543210'
            (root/'leak.ts').write_text(f'const u = "{real_hook}";')
            (root/'ask-user-feishu-notify.json').write_text('{"enabled":true}')
            findings = module.inspect(root)['findings']
            self.assertIn({'path': 'ask-user-feishu-notify.json', 'category': 'runtime-or-secret-file'}, findings)
            self.assertIn({'path': 'leak.ts', 'category': 'feishu-webhook-secret', 'line': 1}, findings)
            safe_hook = 'https://open.feishu.cn/' + 'open-apis/bot/v2/hook/' + 'testV117Placeholder99'
            self.assertEqual(module.inspect_entry('e2e/sample.mjs', safe_hook.encode('utf-8'), artifact=True), [])

    def test_minified_typeof_guard_is_not_credential_literal(self):
        safe = b'const x={baseUrl:d,apiKey:"string"==typeof a.apiKey?a.apiKey.trim():""};'
        self.assertEqual(module.inspect_entry('.next/server/chunks/1.js', safe, artifact=True), [])
        unsafe = b'const x={baseUrl:d,apiKey:"live-secret-999"};'
        findings = module.inspect_entry('.next/server/chunks/1.js', unsafe, artifact=True)
        self.assertEqual([r['category'] for r in findings], ['credential-literal'])

if __name__ == '__main__':
    unittest.main()
