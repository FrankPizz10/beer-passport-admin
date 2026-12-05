#!/usr/bin/env python3
"""Offline tests for one-time server secret bootstrap."""
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location(
    "bootstrap_server_runtime_secret", Path(__file__).with_name("bootstrap-server-runtime-secret.py")
)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


def firebase_secret():
    value = {key: "firebase-value" for key in module.FIREBASE_KEYS}
    value["FIREBASE_TYPE"] = "service_account"
    value["FIREBASE_PRIVATE_KEY"] = "-----BEGIN PRIVATE KEY-----\\nabc\\n-----END PRIVATE KEY-----\\n"
    value["DATABASE_URL_COLLECTION_ADMIN_WRITE"] = "must-never-be-copied"
    return value


class BootstrapSecretTests(unittest.TestCase):
    def test_filters_source_secret_and_creates_only_dedicated_secret(self):
        source = json.dumps(firebase_secret())
        calls = []

        def runner(args, **kwargs):
            calls.append((args, kwargs))
            if "get-caller-identity" in args:
                return type("Result", (), {"returncode": 0, "stdout": "149290600858\n", "stderr": ""})()
            if "get-secret-value" in args:
                return type("Result", (), {"returncode": 0, "stdout": source, "stderr": ""})()
            secret_path = args[args.index("--secret-string") + 1].removeprefix("file://")
            saved = Path(secret_path).read_text()
            self.assertEqual(set(json.loads(saved)), {"DATABASE_URL", *module.FIREBASE_KEYS})
            self.assertNotIn("must-never-be-copied", saved)
            self.assertEqual(Path(secret_path).stat().st_mode & 0o777, 0o600)
            self.assertNotIn("test-p%40ss", " ".join(args))
            return type("Result", (), {"returncode": 0, "stdout": "arn:aws:secretsmanager:us-east-1:149290600858:secret:prod/beerpassport/server-AbC123\n", "stderr": ""})()

        with tempfile.TemporaryDirectory() as directory:
            arn = module.create_secret(
                "beerpassport-admin",
                runner=runner,
                temp_dir=directory,
                password_factory=lambda: "test-p@ss",
            )
            self.assertEqual(list(Path(directory).iterdir()), [])
        self.assertTrue(module.EXPECTED_ARN.fullmatch(arn))
        self.assertIn("get-caller-identity", calls[0][0])
        create_args = calls[2][0]
        self.assertIn("create-secret", create_args)
        self.assertIn("--query", create_args)
        self.assertEqual(create_args[create_args.index("--query") + 1], "ARN")
        self.assertEqual(calls[1][1]["capture_output"], True)
        self.assertEqual(calls[2][1]["capture_output"], True)

    def test_refuses_existing_secret_failure_without_echoing_aws_error(self):
        source = json.dumps(firebase_secret())

        def runner(args, **kwargs):
            if "get-caller-identity" in args:
                return type("Result", (), {"returncode": 0, "stdout": "149290600858", "stderr": ""})()
            if "get-secret-value" in args:
                return type("Result", (), {"returncode": 0, "stdout": source, "stderr": ""})()
            return type("Result", (), {"returncode": 254, "stdout": "", "stderr": "sensitive AWS response"})()

        with tempfile.TemporaryDirectory() as directory:
            with self.assertRaises(module.SafeError) as caught:
                module.create_secret("beerpassport-admin", runner=runner, temp_dir=directory, password_factory=lambda: "pass")
            self.assertEqual(list(Path(directory).iterdir()), [])
        self.assertNotIn("sensitive AWS response", str(caught.exception))

    def test_wrong_account_fails_before_any_secrets_manager_call(self):
        calls = []

        def runner(args, **kwargs):
            calls.append(args)
            return type("Result", (), {"returncode": 0, "stdout": "000000000000", "stderr": ""})()

        with self.assertRaises(module.SafeError) as caught:
            module.create_secret("wrong-account", runner=runner)
        self.assertIn("expected BeerPassport account", str(caught.exception))
        self.assertEqual(len(calls), 1)
        self.assertIn("sts", calls[0])
        self.assertIn("get-caller-identity", calls[0])
        self.assertNotIn("secretsmanager", calls[0])
        self.assertNotIn("get-secret-value", calls[0])
        self.assertNotIn("create-secret", calls[0])

    def test_validates_firebase_source_and_password(self):
        for source in (
            json.dumps({"FIREBASE_TYPE": "service_account"}),
            json.dumps({**firebase_secret(), "FIREBASE_CLIENT_EMAIL": "multi\nline"}),
        ):
            with self.subTest(source=source[:30]), self.assertRaises(module.SafeError):
                module.firebase_fields(source)
        with self.assertRaises(module.SafeError):
            module.make_database_url("bad\npassword")
        self.assertIn("test%3A%40%2F", module.make_database_url("test:@/"))

    def test_normalizes_pem_newlines_and_preserves_escaped_newlines(self):
        already_escaped = module.firebase_fields(json.dumps(firebase_secret()))
        self.assertIn("\\n", already_escaped["FIREBASE_PRIVATE_KEY"])
        source = firebase_secret()
        source["FIREBASE_PRIVATE_KEY"] = "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n"
        normalized = module.firebase_fields(json.dumps(source))
        self.assertEqual(
            normalized["FIREBASE_PRIVATE_KEY"],
            "-----BEGIN PRIVATE KEY-----\\nabc\\n-----END PRIVATE KEY-----\\n",
        )
        source["FIREBASE_PRIVATE_KEY"] += "\x00"
        with self.assertRaises(module.SafeError):
            module.firebase_fields(json.dumps(source))

    def test_generated_password_is_only_in_transient_secret_file(self):
        source = json.dumps(firebase_secret())
        calls = []

        def runner(args, **kwargs):
            calls.append(args)
            if "get-caller-identity" in args:
                return type("Result", (), {"returncode": 0, "stdout": "149290600858", "stderr": ""})()
            if "get-secret-value" in args:
                return type("Result", (), {"returncode": 0, "stdout": source, "stderr": ""})()
            secret_path = args[args.index("--secret-string") + 1].removeprefix("file://")
            self.assertIn("generated-password", Path(secret_path).read_text())
            return type("Result", (), {"returncode": 0, "stdout": "arn:aws:secretsmanager:us-east-1:149290600858:secret:prod/beerpassport/server-AbC123", "stderr": ""})()

        with tempfile.TemporaryDirectory() as directory:
            module.create_secret("beerpassport-admin", runner=runner, temp_dir=directory, password_factory=lambda: "generated-password")
            self.assertEqual(list(Path(directory).iterdir()), [])
        self.assertNotIn("generated-password", " ".join(arg for call in calls for arg in call))



if __name__ == "__main__":
    unittest.main()
