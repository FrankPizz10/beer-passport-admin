#!/usr/bin/env python3
"""Offline tests: no AWS, Docker, credentials, or production access."""
import importlib.util
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('viewer_secret', Path(__file__).with_name('viewer-secret.py'))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class ViewerSecretTests(unittest.TestCase):
    def setUp(self):
        self.value = dict(username=module.ROLE, host=module.HOST, port=5432, dbname=module.DATABASE, password='test:@/ +?%')
        self.env = '# preserved\nDATABASE_URL=postgresql://beerpassport_admin_viewer:old@beerpassport-postgres-1:5432/beerpassport?schema=public&connection_limit=4\nUNRELATED=keep=this\n'

    def test_encoding_and_query_options(self):
        result = module.replace_url(self.env, self.value)
        self.assertIn('test%3A%40%2F%20%2B%3F%25', result)
        self.assertIn('?schema=public&connection_limit=4', result)
        self.assertTrue(result.startswith('# preserved\n'))
        self.assertTrue(result.endswith('UNRELATED=keep=this\n'))

    def test_reject_wrong_identity_and_multiline(self):
        for changes in ({'username': 'postgres'}, {'host': 'other'}, {'dbname': 'other'}, {'port': 9999}, {'password': 'a\nb'}):
            with self.assertRaises(module.SafeError):
                module.validate({**self.value, **changes})

    def test_reject_duplicate_or_owner_env(self):
        for text in (self.env + 'DATABASE_URL=other\n', self.env.replace(module.ROLE, 'postgres')):
            with self.assertRaises(module.SafeError):
                module.replace_url(text, self.value)

    def test_invalid_secret_never_writes(self):
        with patch.object(module, 'private_read', return_value='{"secret_arn":"wrong"}'), patch.object(module, 'atomic_write') as write:
            with self.assertRaises(module.SafeError):
                module.sync()
            write.assert_not_called()

    def test_bad_auth_never_writes(self):
        arn = 'arn:aws:secretsmanager:us-east-1:149290600858:secret:prod/beerpassport/admin-viewer-ABC123'
        import json
        with patch.object(module, 'private_read', return_value=json.dumps({'secret_arn': arn})), patch.object(module, 'request', return_value={'ARN': arn, 'SecretString': json.dumps(self.value)}), patch.object(module, 'verify', side_effect=module.SafeError('rejected')), patch.object(module, 'atomic_write') as write:
            with self.assertRaises(module.SafeError):
                module.sync()
            write.assert_not_called()

    def test_failed_update_restores_original_files(self):
        import json
        arn = 'arn:aws:secretsmanager:us-east-1:149290600858:secret:prod/beerpassport/admin-viewer-ABC123'
        originals = {module.CONFIG: json.dumps({'secret_arn': arn}), module.ENV: self.env, **{p: 'old\n' for p in module.PASSWORD_FILES}}
        writes = []
        def write(path, content):
            writes.append((path, content))
            if len(writes) == 2:
                raise OSError('injected disk failure')
        with patch.object(module, 'private_read', side_effect=lambda p: originals[p]), patch.object(module, 'request', return_value={'ARN': arn, 'SecretString': json.dumps(self.value)}), patch.object(module, 'verify'), patch.object(module, 'atomic_write', side_effect=write):
            with self.assertRaises(module.SafeError):
                module.sync()
        self.assertEqual(writes[-1], (module.ENV, self.env))
        self.assertEqual(writes[-2], (module.PASSWORD_FILES[0], 'old\n'))

    def test_atomic_private_file(self):
        with tempfile.TemporaryDirectory() as directory:
            p = Path(directory) / 'credential'
            module.atomic_write(p, 'test\n')
            self.assertEqual(p.read_text(), 'test\n')
            self.assertEqual(p.stat().st_mode & 0o777, 0o600)


if __name__ == '__main__':
    unittest.main()
