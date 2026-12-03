#!/usr/bin/env python3
"""Validate and synchronize the dedicated viewer secret without logging credentials.

No database passwords, role attributes, or grants are changed by this program.
Normal operation requires GetSecretValue on one exact secret ARN. Bootstrap
requires separately approved, temporary CreateSecret access and publishes the
already authenticated local credential. The API continues to use its env file.
"""
import argparse
import configparser
import datetime
import hashlib
import hmac
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import tempfile
import urllib.parse
import urllib.request
import uuid
import fcntl

NAME = 'prod/beerpassport/admin-viewer'
REGION = 'us-east-1'
ACCOUNT = '149290600858'
ROLE = 'beerpassport_admin_viewer'
DATABASE = 'beerpassport'
HOST = 'beerpassport-postgres-1'
DIRECTORY = Path('/etc/beerpassport/secrets')
CONFIG = DIRECTORY / 'viewer-secret.json'
ENV = DIRECTORY / 'admin-api.env'
PASSWORD_FILES = (DIRECTORY / 'admin-viewer-db-password', DIRECTORY / 'admin-viewer-password')


class SafeError(Exception):
    """Only messages explicitly safe for operational logs belong here."""


def private_read(path):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode) or st.st_uid != 0 or st.st_mode & 0o077:
            raise SafeError('Expected a root-owned private regular file')
        with os.fdopen(fd, 'r') as handle:
            fd = -1
            return handle.read()
    finally:
        if fd != -1:
            os.close(fd)


def request(action, payload):
    credentials = configparser.ConfigParser()
    credentials.read_string(private_read(Path('/root/.aws/credentials')))
    access = credentials['default']['aws_access_key_id']
    secret = credentials['default']['aws_secret_access_key']
    token = credentials['default']['aws_session_token']
    service = 'secretsmanager'
    host = f'{service}.{REGION}.amazonaws.com'
    body = json.dumps(payload, separators=(',', ':')).encode()
    now = datetime.datetime.now(datetime.timezone.utc)
    date, timestamp = now.strftime('%Y%m%d'), now.strftime('%Y%m%dT%H%M%SZ')
    headers = {'content-type': 'application/x-amz-json-1.1', 'host': host,
               'x-amz-date': timestamp, 'x-amz-security-token': token,
               'x-amz-target': 'secretsmanager.' + action}
    names = ';'.join(sorted(headers))
    canonical = '\n'.join(['POST', '/', '', ''.join(k + ':' + headers[k] + '\n' for k in sorted(headers)), names, hashlib.sha256(body).hexdigest()])
    scope = f'{date}/{REGION}/{service}/aws4_request'
    signing = ('AWS4' + secret).encode()
    for item in (date, REGION, service, 'aws4_request'):
        signing = hmac.new(signing, item.encode(), hashlib.sha256).digest()
    to_sign = '\n'.join(['AWS4-HMAC-SHA256', timestamp, scope, hashlib.sha256(canonical.encode()).hexdigest()])
    signature = hmac.new(signing, to_sign.encode(), hashlib.sha256).hexdigest()
    headers['Authorization'] = f'AWS4-HMAC-SHA256 Credential={access}/{scope}, SignedHeaders={names}, Signature={signature}'
    req = urllib.request.Request(f'https://{host}/', data=body, headers=headers, method='POST')
    # Never print HTTP errors, payloads, or response bodies: these can contain secrets.
    with urllib.request.urlopen(req, timeout=30) as response:
        return json.loads(response.read())


def validate(value):
    expected = {'username': ROLE, 'host': HOST, 'port': 5432, 'dbname': DATABASE}
    if not isinstance(value, dict) or any(value.get(k) != v for k, v in expected.items()):
        raise SafeError('Secret has an unexpected database target or role')
    password = value.get('password')
    if not isinstance(password, str) or not password or any(c in password for c in '\r\n\x00'):
        raise SafeError('Secret password has an unsupported format')
    return value


def database_url(value):
    validate(value)
    return f'postgresql://{ROLE}:{urllib.parse.quote(value["password"], safe="")}@{HOST}:5432/{DATABASE}'


def url_value(text):
    lines = [line.split('=', 1)[1] for line in text.splitlines() if line.startswith('DATABASE_URL=')]
    if len(lines) != 1:
        raise SafeError('Expected exactly one DATABASE_URL in host env')
    url = urllib.parse.urlsplit(lines[0].strip().strip('\"').strip("'"))
    if url.scheme not in ('postgres', 'postgresql') or url.username != ROLE or url.hostname != HOST or url.port not in (None, 5432) or url.path != '/' + DATABASE:
        raise SafeError('Host env must target the dedicated viewer and expected database')
    return url


def replace_url(text, value):
    old = url_value(text)
    # Retain Prisma query options such as schema and connection pool settings.
    new = database_url(value) + ('?' + old.query if old.query else '')
    return ''.join('DATABASE_URL=' + new + '\n' if line.startswith('DATABASE_URL=') else line
                   for line in text.splitlines(keepends=True))


def verify(value):
    validate(value)
    verification = Path(__file__).with_name('verify-viewer-secret.sql').read_text()
    # SQL only prints metadata/PASS. Password travels on stdin, never argv.
    proc = subprocess.run(['docker', 'exec', '-i', HOST, 'sh', '-c',
        'IFS= read -r PGPASSWORD; export PGPASSWORD; exec psql -X -w -h 127.0.0.1 -U beerpassport_admin_viewer -d beerpassport -v ON_ERROR_STOP=1 -f -'],
        input=value['password'] + '\n' + verification, text=True, capture_output=True, timeout=90)
    if proc.returncode:
        raise SafeError('Viewer authentication or read-only verification failed; local files untouched')


def atomic_write(path, content):
    fd, name = tempfile.mkstemp(prefix='.viewer-secret-', dir=path.parent)
    try:
        with os.fdopen(fd, 'w') as handle:
            os.fchmod(handle.fileno(), 0o600)
            handle.write(content)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(name, path)
        directory_fd = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(directory_fd)
        finally:
            os.close(directory_fd)
    finally:
        if os.path.exists(name):
            os.unlink(name)


def sync():
    arn = json.loads(private_read(CONFIG))['secret_arn']
    if not re.fullmatch(r'arn:aws:secretsmanager:us-east-1:149290600858:secret:prod/beerpassport/admin-viewer-[A-Za-z0-9]{6}', arn):
        raise SafeError('Unexpected viewer secret ARN')
    result = request('GetSecretValue', {'SecretId': arn, 'VersionStage': 'AWSCURRENT'})
    if result.get('ARN') != arn:
        raise SafeError('Secrets Manager returned a different secret')
    value = validate(json.loads(result['SecretString']))
    verify(value)
    originals = {path: private_read(path) for path in (ENV, *PASSWORD_FILES)}
    updates = {ENV: replace_url(originals[ENV], value), **{p: value['password'] + '\n' for p in PASSWORD_FILES}}
    changed = []
    try:
        for path, content in updates.items():
            if originals[path] != content:
                changed.append(path)
                atomic_write(path, content)
    except Exception:
        # Restore completed writes if any subsequent write fails. A power loss
        # may interrupt this; rerun sync before any deployment in that case.
        for path in reversed(changed):
            atomic_write(path, originals[path])
        raise SafeError('Local synchronization failed; previous files restored') from None
    print('PASS: AWSCURRENT authenticated; viewer restrictions verified; root-only local credential files synchronized')


def bootstrap():
    url = url_value(private_read(ENV))
    password = private_read(PASSWORD_FILES[0]).rstrip('\r\n')
    if urllib.parse.unquote(url.password or '') != password:
        raise SafeError('Canonical viewer file and host env disagree')
    value = validate({'username': ROLE, 'password': password, 'host': HOST, 'port': 5432, 'dbname': DATABASE})
    verify(value)
    result = request('CreateSecret', {'Name': NAME, 'ClientRequestToken': str(uuid.uuid4()),
        'Description': 'BeerPassport dedicated read-only PostgreSQL viewer credential',
        'SecretString': json.dumps(value)})
    # ARN and version ID are safe metadata; never emit SecretString.
    print(json.dumps({'secret_arn': result['ARN'], 'version_id': result['VersionId']}))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['bootstrap', 'sync'])
    args = parser.parse_args()
    if os.geteuid() != 0:
        raise SafeError('Must run as root')
    DIRECTORY.mkdir(mode=0o700, parents=True, exist_ok=True)
    with open(DIRECTORY / 'viewer-secret.lock', 'a') as lock:
        os.chmod(lock.name, 0o600)
        fcntl.flock(lock, fcntl.LOCK_EX)
        (bootstrap if args.action == 'bootstrap' else sync)()


if __name__ == '__main__':
    try:
        main()
    except SafeError as exc:
        print('ERROR: ' + str(exc), file=sys.stderr)
        sys.exit(1)
    except Exception:
        print('ERROR: viewer secret operation failed; inspect access/configuration without logging credentials', file=sys.stderr)
        sys.exit(1)
