"""Native settings updates are projected from the shared owner's event stream."""
import copy
import tempfile
import unittest

import test_shared_bridge as fixtures

ID = fixtures.ID


def notification(root, *, effort='medium', model='model'):
    return {'method': 'thread/settings/updated', 'params': {'threadId': ID, 'threadSettings': {
        'cwd': root, 'model': model, 'modelProvider': 'openai', 'effort': effort,
        'approvalPolicy': 'never', 'approvalsReviewer': 'user', 'sandboxPolicy': {'type': 'readOnly'},
        'collaborationMode': {'mode': 'default', 'settings': {
            'model': model, 'reasoning_effort': effort, 'developer_instructions': None}}}}}


class NativeSettingsNotificationTests(unittest.TestCase):
    def fixture(self, root):
        bridge, chat, backend = fixtures.SharedBridgeTests().fixture(root)
        chat.state['latestModel'] = 'model'
        chat.state['latestReasoningEffort'] = 'high'
        chat.state['latestCollaborationMode'] = {'mode': 'default', 'settings': {
            'model': 'model', 'reasoning_effort': 'high', 'developer_instructions': None}}
        return bridge, chat, backend

    def test_external_owner_event_updates_shared_view_without_new_rpc(self):
        with tempfile.TemporaryDirectory() as root:
            bridge, chat, backend = self.fixture(root)
            calls = len(backend.calls)
            bridge._runtime_event(notification(root), 'history')
            self.assertEqual(chat.view()['effort'], 'medium')
            self.assertEqual(chat.state['latestCollaborationMode']['settings']['reasoning_effort'], 'medium')
            self.assertEqual(len(backend.calls), calls)

    def test_collaboration_settings_take_precedence_without_changing_running_turn(self):
        with tempfile.TemporaryDirectory() as root:
            bridge, chat, backend = self.fixture(root)
            chat.state['turns'] = [{'id': 'turn', 'turnId': 'turn', 'status': 'inProgress',
                                    'model': 'old-model', 'effort': 'high', 'items': []}]
            event = notification(root, effort='medium', model='new-model')
            settings = event['params']['threadSettings']
            settings['model'], settings['effort'] = 'fallback-model', 'low'
            settings['modelProvider'] = 'fixture-provider'
            settings['collaborationMode']['mode'] = 'plan'
            settings['collaborationMode']['settings']['developer_instructions'] = 'fixture instructions'
            bridge._runtime_event(event, 'history')
            view = chat.view()
            self.assertEqual((view['model'], view['effort'], view['provider']), ('new-model', 'medium', 'fixture-provider'))
            self.assertEqual(chat.state['turns'][0]['effort'], 'high')
            self.assertEqual(chat.state['latestCollaborationMode']['mode'], 'plan')
            self.assertEqual(chat.state['latestCollaborationMode']['settings']['developer_instructions'], 'fixture instructions')

    def test_other_thread_and_missing_settings_do_not_change_view(self):
        with tempfile.TemporaryDirectory() as root:
            bridge, chat, backend = self.fixture(root)
            original = copy.deepcopy(chat.state)
            foreign = notification(root)
            foreign['params']['threadId'] = 'another-thread'
            bridge._runtime_event(foreign, 'history')
            bridge._runtime_event({'method': 'thread/settings/updated', 'params': {'threadId': ID}}, 'history')
            self.assertEqual(chat.state, original)
            self.assertEqual(chat.view()['effort'], 'high')

    def test_explicit_null_effort_does_not_keep_stale_high(self):
        with tempfile.TemporaryDirectory() as root:
            bridge, chat, backend = self.fixture(root)
            bridge._runtime_event(notification(root, effort=None), 'history')
            self.assertIsNone(chat.view()['effort'])
            self.assertIsNone(chat.state['latestReasoningEffort'])


if __name__ == '__main__':
    unittest.main()
