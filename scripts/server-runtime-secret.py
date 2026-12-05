#!/usr/bin/env python3
"""Synchronize the dedicated BeerPassport server secret without logging it.

The host reads exactly one Secrets Manager secret using the SSM Agent's
temporary role credentials, validates its database target and Firebase fields,
then atomically writes the root-only Docker env file. Its one-time provision
action can set the dedicated database role password from that same secret via
psql's interactive password prompt; it never creates or changes a secret.
"""
import argparse
import configparser
import datetime
import fcntl
import hashlib
import hmac
import json
import os
from pathlib import Path
import pty
import re
import select
import stat
import subprocess
import sys
import tempfile
import termios
import time
from urllib.parse import unquote, urlsplit
import urllib.request

REGION = "us-east-1"
ACCOUNT = "149290600858"
SECRET_NAME = "prod/beerpassport/server"
DIRECTORY = Path("/etc/beerpassport/secrets")
CONFIG = DIRECTORY / "server-runtime-secret.json"
ENV = DIRECTORY / "server.env"
LOCK = DIRECTORY / "server-runtime-secret.lock"
CREDENTIALS = Path("/root/.aws/credentials")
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
REQUIRED_KEYS = frozenset(("DATABASE_URL", *FIREBASE_KEYS))


class SafeError(Exception):
    """An operational error safe to print without secret values."""


def private_read(path):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o077:
            raise SafeError("Expected a root-owned private regular file")
        with os.fdopen(fd, "r", encoding="utf-8") as source:
            fd = -1
            return source.read()
    finally:
        if fd != -1:
            os.close(fd)


def expected_secret_arn(value):
    pattern = rf"arn:aws:secretsmanager:{REGION}:{ACCOUNT}:secret:{re.escape(SECRET_NAME)}-[A-Za-z0-9]{{6}}"
    return isinstance(value, str) and re.fullmatch(pattern, value) is not None


def validate_config(text):
    try:
        config = json.loads(text)
    except (TypeError, json.JSONDecodeError):
        raise SafeError("Server runtime secret configuration is invalid") from None
    if not isinstance(config, dict) or set(config) != {"secret_arn"}:
        raise SafeError("Server runtime secret configuration is invalid")
    arn = config["secret_arn"]
    if not expected_secret_arn(arn):
        raise SafeError("Server runtime secret ARN is invalid")
    return arn


def validate_secret(value):
    if not isinstance(value, dict) or set(value) != REQUIRED_KEYS:
        raise SafeError("Server runtime secret must contain only the documented database and Firebase keys")
    if any(not isinstance(value[key], str) or not value[key] for key in REQUIRED_KEYS):
        raise SafeError("Server runtime secret contains an empty or invalid field")
    if any(any(char in value[key] for char in "\r\n\x00") for key in REQUIRED_KEYS):
        raise SafeError("Server runtime secret values must be single-line")
    if value["FIREBASE_TYPE"] != "service_account":
        raise SafeError("Firebase runtime credential must be a service account")
    if "\\n" not in value["FIREBASE_PRIVATE_KEY"]:
        raise SafeError("Firebase private key must use escaped newline sequences")

    try:
        url = urlsplit(value["DATABASE_URL"])
        port = url.port
    except ValueError:
        raise SafeError("DATABASE_URL is invalid") from None
    if (
        url.scheme not in ("postgres", "postgresql")
        or url.hostname != "beerpassport-postgres-1"
        or port != 5432
        or url.path != "/beerpassport"
        or unquote(url.username or "") != "beerpassport_server_runtime"
        or not url.password
    ):
        raise SafeError("DATABASE_URL must target the dedicated runtime role and production database")
    return value


def request(action, payload):
    credentials = configparser.ConfigParser()
    credentials.read_string(private_read(CREDENTIALS))
    try:
        access = credentials["default"]["aws_access_key_id"]
        secret = credentials["default"]["aws_secret_access_key"]
        token = credentials["default"]["aws_session_token"]
    except KeyError:
        raise SafeError("SSM Agent temporary AWS credentials are unavailable") from None

    service = "secretsmanager"
    host = f"{service}.{REGION}.amazonaws.com"
    body = json.dumps(payload, separators=(",", ":")).encode()
    now = datetime.datetime.now(datetime.timezone.utc)
    date, timestamp = now.strftime("%Y%m%d"), now.strftime("%Y%m%dT%H%M%SZ")
    headers = {
        "content-type": "application/x-amz-json-1.1",
        "host": host,
        "x-amz-date": timestamp,
        "x-amz-security-token": token,
        "x-amz-target": "secretsmanager." + action,
    }
    names = ";".join(sorted(headers))
    canonical = "\n".join(
        [
            "POST",
            "/",
            "",
            "".join(key + ":" + headers[key] + "\n" for key in sorted(headers)),
            names,
            hashlib.sha256(body).hexdigest(),
        ]
    )
    scope = f"{date}/{REGION}/{service}/aws4_request"
    signing = ("AWS4" + secret).encode()
    for item in (date, REGION, service, "aws4_request"):
        signing = hmac.new(signing, item.encode(), hashlib.sha256).digest()
    to_sign = "\n".join(
        ["AWS4-HMAC-SHA256", timestamp, scope, hashlib.sha256(canonical.encode()).hexdigest()]
    )
    signature = hmac.new(signing, to_sign.encode(), hashlib.sha256).hexdigest()
    headers["Authorization"] = (
        f"AWS4-HMAC-SHA256 Credential={access}/{scope}, "
        f"SignedHeaders={names}, Signature={signature}"
    )
    req = urllib.request.Request(f"https://{host}/", data=body, headers=headers, method="POST")
    # Do not print errors or response bodies: either may contain SecretString.
    try:
        with urllib.request.urlopen(req, timeout=30) as response:
            return json.loads(response.read())
    except Exception:
        raise SafeError("Secrets Manager request failed") from None


def atomic_write(path, content):
    fd, name = tempfile.mkstemp(prefix=".server-runtime-secret-", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as output:
            os.fchmod(output.fileno(), 0o600)
            output.write(content)
            output.flush()
            os.fsync(output.fileno())
        os.replace(name, path)
        directory_fd = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(directory_fd)
        finally:
            os.close(directory_fd)
    finally:
        if os.path.exists(name):
            os.unlink(name)


def env_text(value):
    validate_secret(value)
    return "".join(f"{key}={value[key]}\n" for key in ("DATABASE_URL", *FIREBASE_KEYS))


def load_secret():
    arn = validate_config(private_read(CONFIG))
    result = request("GetSecretValue", {"SecretId": arn, "VersionStage": "AWSCURRENT"})
    if result.get("ARN") != arn or not isinstance(result.get("SecretString"), str):
        raise SafeError("Secrets Manager returned an unexpected secret")
    try:
        value = json.loads(result["SecretString"])
    except json.JSONDecodeError:
        raise SafeError("Server runtime secret is not valid JSON") from None
    validate_secret(value)
    return value


def _read_until(master_fd, process, marker, timeout=30):
    collected = bytearray()
    deadline = time.monotonic() + timeout
    while marker not in bytes(collected).lower():
        remaining = deadline - time.monotonic()
        if remaining <= 0 or process.poll() is not None:
            raise SafeError("PostgreSQL password prompt did not complete")
        ready, _, _ = select.select([master_fd], [], [], min(remaining, 1.0))
        if not ready:
            continue
        try:
            chunk = os.read(master_fd, 4096)
        except OSError:
            chunk = b""
        if not chunk:
            raise SafeError("PostgreSQL password session ended unexpectedly")
        collected.extend(chunk)
    if b"error:" in bytes(collected).lower():
        raise SafeError("PostgreSQL rejected the password change; output withheld")
    return bytes(collected)


def set_role_password(password, command=None, popen_factory=None):
    """Use psql's interactive \password command over a private pseudo-terminal.

    The password is written only to the psql terminal input after psql has
    disabled terminal echo. It is never part of argv, SQL, SSM parameters, or
    captured output.
    """
    if not isinstance(password, str) or not password or any(char in password for char in "\r\n\x00"):
        raise SafeError("Runtime database password is invalid")
    args = command or [
        "docker", "exec", "--interactive", "--tty", "beerpassport-postgres-1",
        "psql", "-X", "-q", "-U", "postgres", "-d", "beerpassport",
    ]
    popen = popen_factory or subprocess.Popen
    master_fd = slave_fd = None
    process = None
    try:
        master_fd, slave_fd = pty.openpty()
        settings = termios.tcgetattr(slave_fd)
        settings[3] &= ~termios.ECHO
        termios.tcsetattr(slave_fd, termios.TCSANOW, settings)
        env = dict(os.environ)
        env["TERM"] = "dumb"
        process = popen(args, stdin=slave_fd, stdout=slave_fd, stderr=slave_fd, close_fds=True, env=env)
        os.close(slave_fd)
        slave_fd = None
        os.write(master_fd, b"\\password beerpassport_server_runtime\n")
        _read_until(master_fd, process, b"enter new password")
        os.write(master_fd, password.encode("utf-8") + b"\n")
        _read_until(master_fd, process, b"enter it again")
        os.write(master_fd, password.encode("utf-8") + b"\n")
        result = _read_until(master_fd, process, b"=#")
        if b"error:" in result.lower():
            raise SafeError("PostgreSQL rejected the password change; output withheld")
        os.write(master_fd, b"\\q\n")
        try:
            return_code = process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            raise SafeError("PostgreSQL password session did not close") from None
        if return_code != 0:
            raise SafeError("PostgreSQL password session failed; output withheld")
    except SafeError:
        raise
    except Exception:
        raise SafeError("PostgreSQL password session failed; output withheld") from None
    finally:
        if process is not None and process.poll() is None:
            process.terminate()
            try:
                process.wait(timeout=3)
            except Exception:
                process.kill()
        if slave_fd is not None:
            os.close(slave_fd)
        if master_fd is not None:
            os.close(master_fd)


def _write_env(content):

    if ENV.exists() or ENV.is_symlink():
        info = os.lstat(ENV)
        if not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o077:
            raise SafeError("Existing server.env is not a root-owned private regular file")
    atomic_write(ENV, content)


def sync():
    value = load_secret()
    _write_env(env_text(value))
    print("PASS: dedicated server runtime secret synchronized to root-only host env")


def provision():
    value = load_secret()
    database_url = urlsplit(value["DATABASE_URL"])
    password = unquote(database_url.password or "")
    set_role_password(password)
    _write_env(env_text(value))
    print("PASS: dedicated server DB password provisioned and root-only host env synchronized")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("sync", "provision"))
    args = parser.parse_args()
    if os.geteuid() != 0:
        raise SafeError("Must run as root")
    if not DIRECTORY.is_dir() or DIRECTORY.is_symlink():
        raise SafeError("Expected the production secrets directory")
    directory_info = os.stat(DIRECTORY, follow_symlinks=False)
    if directory_info.st_uid != 0 or directory_info.st_mode & 0o077:
        raise SafeError("Production secrets directory must be root-owned and private")
    with open(LOCK, "a", encoding="utf-8") as lock:
        os.chmod(LOCK, 0o600)
        fcntl.flock(lock, fcntl.LOCK_EX)
        if args.action == "provision":
            provision()
        else:
            sync()


if __name__ == "__main__":
    try:
        main()
    except SafeError as exc:
        print("ERROR: " + str(exc), file=sys.stderr)
        sys.exit(1)
    except Exception:
        print("ERROR: server runtime secret synchronization failed; inspect access/configuration without logging credentials", file=sys.stderr)
        sys.exit(1)
