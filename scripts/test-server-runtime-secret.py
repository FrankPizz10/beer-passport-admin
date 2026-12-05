#!/usr/bin/env python3
"""Offline tests; no AWS, Docker, credentials, or production access."""
import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location(
    "server_runtime_secret", Path(__file__).with_name("server-runtime-secret.py")
)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class ServerRuntimeSecretTests(unittest.TestCase):
    def setUp(self):
        self.arn = "arn:aws:secretsmanager:us-east-1:149290600858:secret:prod/beerpassport/server-AbC123"
        self.value = {
            "DATABASE_URL": "postgresql://beerpassport_server_runtime:p%40ss@beerpassport-postgres-1:5432/beerpassport",
            **{key: "value" for key in module.FIREBASE_KEYS},
        }
        self.value["FIREBASE_TYPE"] = "service_account"
        self.value["FIREBASE_PRIVATE_KEY"] = "-----BEGIN PRIVATE KEY-----\\nabc\\n-----END PRIVATE KEY-----\\n"

    def test_valid_secret_becomes_only_the_documented_env(self):
        content = module.env_text(self.value)
        self.assertEqual(set(line.split("=", 1)[0] for line in content.splitlines()), module.REQUIRED_KEYS)
        self.assertIn("DATABASE_URL=postgresql://beerpassport_server_runtime:p%40ss@beerpassport-postgres-1:5432/beerpassport", content)
        self.assertIn("FIREBASE_PRIVATE_KEY=-----BEGIN PRIVATE KEY-----\\nabc", content)
        self.assertNotIn("DATABASE_URL_COLLECTION_ADMIN_WRITE", content)

    def test_rejects_wrong_database_identity_and_target(self):
        cases = (
            {"DATABASE_URL": self.value["DATABASE_URL"].replace("beerpassport_server_runtime", "postgres")},
            {"DATABASE_URL": self.value["DATABASE_URL"].replace("beerpassport-postgres-1", "other-host")},
            {"DATABASE_URL": self.value["DATABASE_URL"].replace(":5432/", ":5433/")},
            {"DATABASE_URL": self.value["DATABASE_URL"].replace("/beerpassport", "/other")},
        )
        for change in cases:
            with self.subTest(change=change), self.assertRaises(module.SafeError):
                module.validate_secret({**self.value, **change})

    def test_rejects_extra_writer_credentials_and_malformed_firebase_values(self):
        for value in (
            {**self.value, "DATABASE_URL_COLLECTION_ADMIN_WRITE": "must-not-be-copied"},
            {**self.value, "FIREBASE_PRIVATE_KEY": "multi\nline"},
            {**self.value, "FIREBASE_TYPE": "user"},
            {key: value for key, value in self.value.items() if key != "FIREBASE_CLIENT_ID"},
        ):
            with self.subTest(value=tuple(value)), self.assertRaises(module.SafeError):
                module.validate_secret(value)

    def test_config_requires_exact_secret_arn_and_shape(self):
        self.assertEqual(module.validate_config(json.dumps({"secret_arn": self.arn})), self.arn)
        for config in (
            {"secret_arn": self.arn.replace("server-", "admin-viewer-")},
            {"secret_arn": self.arn, "extra": "x"},
            {"secret_arn": self.arn.replace("149290600858", "000000000000")},
        ):
            with self.subTest(config=config), self.assertRaises(module.SafeError):
                module.validate_config(json.dumps(config))

    def test_invalid_response_never_writes(self):
        with patch.object(module, "private_read", return_value=json.dumps({"secret_arn": self.arn})), patch.object(
            module, "request", return_value={"ARN": self.arn, "SecretString": "{}"}
        ), patch.object(module, "atomic_write") as write:
            with self.assertRaises(module.SafeError):
                module.sync()
            write.assert_not_called()

    def test_unexpected_arn_never_writes(self):
        with patch.object(module, "private_read", return_value=json.dumps({"secret_arn": self.arn})), patch.object(
            module, "request", return_value={"ARN": self.arn + "wrong", "SecretString": json.dumps(self.value)}
        ), patch.object(module, "atomic_write") as write:
            with self.assertRaises(module.SafeError):
                module.sync()
            write.assert_not_called()

    def test_sync_writes_private_file_without_printing_secret(self):
        with tempfile.TemporaryDirectory() as directory:
            env = Path(directory) / "server.env"
            with patch.object(module, "ENV", env), patch.object(
                module, "private_read", return_value=json.dumps({"secret_arn": self.arn})
            ), patch.object(
                module,
                "request",
                return_value={"ARN": self.arn, "SecretString": json.dumps(self.value)},
            ), patch("sys.stdout", new_callable=io.StringIO) as output:
                module.sync()
            self.assertEqual(env.stat().st_mode & 0o777, 0o600)
            self.assertEqual(env.read_text(), module.env_text(self.value))
            self.assertNotIn("p%40ss", output.getvalue())
            self.assertNotIn(self.value["FIREBASE_PRIVATE_KEY"], output.getvalue())

    def test_request_uses_session_credentials_and_sigv4_headers(self):
        credentials = "[default]\naws_access_key_id=AKIAEXAMPLE\naws_secret_access_key=secret\naws_session_token=token\n"
        response = io.BytesIO(b'{"ARN":"ok"}')
        with patch.object(module, "private_read", return_value=credentials), patch.object(
            module.urllib.request, "urlopen", return_value=response
        ) as urlopen:
            result = module.request("GetSecretValue", {"SecretId": self.arn})
        self.assertEqual(result, {"ARN": "ok"})
        request = urlopen.call_args.args[0]
        self.assertEqual(request.headers["X-amz-security-token"], "token")
        self.assertEqual(request.headers["X-amz-target"], "secretsmanager.GetSecretValue")
        self.assertIn("Signature=", request.headers["Authorization"])

    def test_request_redacts_http_error_details(self):
        credentials = "[default]\naws_access_key_id=AKIAEXAMPLE\naws_secret_access_key=secret\naws_session_token=token\n"
        with patch.object(module, "private_read", return_value=credentials), patch.object(
            module.urllib.request, "urlopen", side_effect=RuntimeError("sensitive SecretString response")
        ):
            with self.assertRaises(module.SafeError) as caught:
                module.request("GetSecretValue", {"SecretId": self.arn})
        self.assertNotIn("sensitive SecretString response", str(caught.exception))

    def test_password_provision_uses_interactive_input_without_echo_or_argv(self):
        password = "generated-secret-password"
        fake_psql = (
            "import sys; sys.stdin.readline(); "
            "sys.stdout.write('Enter new password: '); sys.stdout.flush(); sys.stdin.readline(); "
            "sys.stdout.write('Enter it again: '); sys.stdout.flush(); sys.stdin.readline(); "
            "sys.stdout.write('beerpassport=#'); sys.stdout.flush(); sys.stdin.readline()"
        )
        seen_args = []

        def popen(args, **kwargs):
            seen_args.extend(args)
            return subprocess.Popen([sys.executable, "-u", "-c", fake_psql], **kwargs)

        output = []
        real_read_until = module._read_until

        def read_and_record(*args, **kwargs):
            result = real_read_until(*args, **kwargs)
            output.append(result)
            return result

        with patch.object(module, "_read_until", side_effect=read_and_record):
            module.set_role_password(password, popen_factory=popen)
        self.assertNotIn(password, seen_args)
        self.assertNotIn(password.encode(), b"".join(output))


if __name__ == "__main__":
    unittest.main()
