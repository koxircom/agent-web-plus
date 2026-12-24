import unittest
from standalone_main import gateway_address

class GatewayBindPolicyTests(unittest.TestCase):
    def test_default_is_loopback(self):
        self.assertEqual(gateway_address({'port': 19098}), ('127.0.0.1', 19098))

    def test_non_loopback_requires_password_and_complete_credentials(self):
        for auth in ({}, {'mode': 'none'}, {'mode': 'password', 'username': 'test'}):
            with self.subTest(auth=auth), self.assertRaises(ValueError):
                gateway_address({'port': 19098, 'listenHost': '192.168.160.2', 'auth': auth})

    def test_password_protected_network_listener_and_invalid_host(self):
        auth = {'mode': 'password', 'username': 'fixture', 'salt': 'a', 'hash': 'b', 'iterations': 1}
        self.assertEqual(gateway_address({'port': 19098, 'listenHost': '192.168.160.2', 'auth': auth}), ('192.168.160.2', 19098))
        for host in ('example.com', '::1', '0.0.0.0', '8.8.8.8'):
            with self.subTest(host=host), self.assertRaises(ValueError):
                gateway_address({'port': 19098, 'listenHost': host, 'auth': auth})
