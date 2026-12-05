#!/usr/bin/env python3
"""Create the one-time server runtime secret without exposing SecretString.

Run on an authorized operator workstation with an active AWS SSO profile.
Firebase fields are filtered from the existing backend secret in process
memory; only a new, dedicated runtime secret is published. A unique database
password is generated with Python's system CSPRNG. No secret value is passed
as a command argument, printed, or written to a persistent local file.
"""
import argparse
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
import tempfile
from urllib.parse import quote

REGION = "us-east-1"
ACCOUNT = "149290600858"
SOURCE_SECRET = "prod/beerpassport/backend-2026"
DESTINATION_SECRET = "prod/beerpassport/server"
EXPECTED_ARN = re.compile(
    rf"arn:aws:secretsmanager:{REGION}:{ACCOUNT}:secret:{re.escape(DESTINATION_SECRET)}-[A-Za-z0-9]{{6}}"
)
FIREBASE_KEYS = (
    "FIREBASE_TYPE",
    "FIREBASE_PROJECT_ID",
    "FIREBASE_PRIVATE_KEY_ID",
    "FIREBASE_PRIVATE_KEY",
    "FIREBASE_CLIENT_EMAIL",
    "FIREBASE_CLIENT_ID",
    "FIREBASE_AUTH_URI",
    "FIREBASE_TOKEN_URI",
    "FIREBASE_AUTH_PROVIDER_X509_CERT_URL",
    "FIREBASE_CLIENT_X509_CERT_URL",
    "FIREBASE_UNIVERSE_DOMAIN",
)


class SafeError(Exception):
    """An operator error safe to print without secret values."""


def run_aws(args, runner=None):
    invoke = runner or subprocess.run
    try:
        result = invoke(args, check=False, capture_output=True, text=True)
    except Exception:
        raise SafeError("AWS CLI could not be started") from None
    if result.returncode:
        # Never echo AWS stderr: it may include request or secret data.
        raise SafeError("AWS Secrets Manager operation failed; inspect access without logging secret values")
    return result.stdout.strip()


def firebase_fields(secret_text):
    try:
        source = json.loads(secret_text)
    except (TypeError, json.JSONDecodeError):
        raise SafeError("Source backend secret is not valid JSON") from None
    if not isinstance(source, dict) or any(key not in source for key in FIREBASE_KEYS):
        raise SafeError("Source backend secret is missing required Firebase service-account fields")
    selected = {key: source[key] for key in FIREBASE_KEYS}
    if any(not isinstance(value, str) or not value for value in selected.values()):
        raise SafeError("Source Firebase service-account fields are invalid")
    if any("\x00" in value for value in selected.values()):
        raise SafeError("Firebase service-account fields contain unsupported characters")
    private_key = selected["FIREBASE_PRIVATE_KEY"]
    if "\r" in private_key:
        private_key = private_key.replace("\r\n", "\n")
        if "\r" in private_key:
            raise SafeError("Firebase private key contains unsupported line endings")
    if "\n" in private_key:
        private_key = private_key.replace("\n", "\\n")
    selected["FIREBASE_PRIVATE_KEY"] = private_key
    if any("\r" in value or "\n" in value for key, value in selected.items() if key != "FIREBASE_PRIVATE_KEY"):
        raise SafeError("Firebase service-account fields must be single-line")
    if selected["FIREBASE_TYPE"] != "service_account" or "\\n" not in selected["FIREBASE_PRIVATE_KEY"]:
        raise SafeError("Source Firebase credential is not in the expected service-account format")
    return selected


def make_database_url(password):
    if not isinstance(password, str) or not password or any(char in password for char in "\r\n\x00"):
        raise SafeError("Database password is empty or contains unsupported characters")
    encoded = quote(password, safe="")
    return f"postgresql://beerpassport_server_runtime:{encoded}@beerpassport-postgres-1:5432/beerpassport"


def create_secret(profile, runner=None, temp_dir=None, password_factory=None):
    account = run_aws(
        ["aws", "--profile", profile, "sts", "get-caller-identity", "--query", "Account", "--output", "text"],
        runner,
    )
    if account != ACCOUNT:
        raise SafeError("AWS profile is not authenticated to the expected BeerPassport account")

    aws = ["aws", "--profile", profile, "secretsmanager"]
    source = run_aws(
        aws + ["get-secret-value", "--region", REGION, "--secret-id", SOURCE_SECRET, "--query", "SecretString", "--output", "text"],
        runner,
    )
    firebase = firebase_fields(source)

    password = (password_factory or (lambda: secrets.token_urlsafe(48)))()
    value = {"DATABASE_URL": make_database_url(password), **firebase}
    payload = json.dumps(value, separators=(",", ":"))

    fd, path = tempfile.mkstemp(prefix="beerpassport-server-secret-", dir=temp_dir)
    try:
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as output:
            output.write(payload)
            output.flush()
            os.fsync(output.fileno())
        arn = run_aws(
            aws
            + [
                "create-secret",
                "--region",
                REGION,
                "--name",
                DESTINATION_SECRET,
                "--description",
                "BeerPassport app server runtime database and Firebase credentials",
                "--kms-key-id",
                "alias/aws/secretsmanager",
                "--secret-string",
                "file://" + path,
                "--query",
                "ARN",
                "--output",
                "text",
            ],
            runner,
        )
    finally:
        try:
            os.unlink(path)
        except FileNotFoundError:
            pass

    if not EXPECTED_ARN.fullmatch(arn):
        raise SafeError("AWS returned an unexpected server secret ARN")
    return arn


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--profile", default="beerpassport-admin")
    args = parser.parse_args()
    if not re.fullmatch(r"[A-Za-z0-9_.-]{1,64}", args.profile):
        raise SafeError("AWS profile name is invalid")
    arn = create_secret(args.profile)
    print("Created dedicated runtime secret; configure the exact returned ARN on the host:")
    print(arn)


if __name__ == "__main__":
    try:
        main()
    except SafeError as exc:
        print("ERROR: " + str(exc), file=sys.stderr)
        sys.exit(1)
    except Exception:
        print("ERROR: server runtime secret bootstrap failed; inspect access without logging credentials", file=sys.stderr)
        sys.exit(1)
