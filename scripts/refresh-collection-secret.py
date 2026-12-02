#!/usr/bin/env python3
"""Refresh only the collection writer URL from Secrets Manager; retain all other env entries."""
import configparser
import datetime
import hashlib
import hmac
import importlib.util
import json
import os
import re
import stat
import tempfile
import urllib.parse
import urllib.request

path = "/etc/beerpassport/secrets/admin-api.env"
info = os.lstat(path)
if not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or stat.S_IMODE(info.st_mode) != 0o600:
    raise SystemExit("admin env must be a regular root-owned mode 600 file")
config = configparser.ConfigParser()
config.read("/root/.aws/credentials")
section = config["default"]
access, secret = section["aws_access_key_id"], section["aws_secret_access_key"]
token = section.get("aws_session_token")
spec = importlib.util.spec_from_file_location("ecr_helper", "/opt/beerpassport-admin/ecr-login.py")
helper = importlib.util.module_from_spec(spec)
spec.loader.exec_module(helper)
helper.SERVICE = "secretsmanager"
body = json.dumps({"SecretId": "prod/beerpassport/backend-2026"}).encode()
now = datetime.datetime.now(datetime.timezone.utc)
stamp, day = now.strftime("%Y%m%dT%H%M%SZ"), now.strftime("%Y%m%d")
host = "secretsmanager.us-east-1.amazonaws.com"
headers = {"content-type": "application/x-amz-json-1.1", "host": host,
           "x-amz-date": stamp, "x-amz-target": "secretsmanager.GetSecretValue"}
if token:
    headers["x-amz-security-token"] = token
names = sorted(headers)
canonical = "\n".join(["POST", "/", "", "".join(f"{n}:{headers[n]}\n" for n in names),
                       ";".join(names), hashlib.sha256(body).hexdigest()])
scope = f"{day}/us-east-1/secretsmanager/aws4_request"
to_sign = "\n".join(["AWS4-HMAC-SHA256", stamp, scope, hashlib.sha256(canonical.encode()).hexdigest()])
signature = hmac.new(helper.signature_key(secret, day, "us-east-1"), to_sign.encode(), hashlib.sha256).hexdigest()
headers["authorization"] = f"AWS4-HMAC-SHA256 Credential={access}/{scope}, SignedHeaders={';'.join(names)}, Signature={signature}"
request = urllib.request.Request("https://" + host + "/", data=body, headers=headers, method="POST")
with urllib.request.urlopen(request, timeout=30) as response:
    value = json.loads(json.load(response)["SecretString"])["DATABASE_URL_COLLECTION_ADMIN_WRITE"]
parsed = urllib.parse.urlsplit(value)
if (parsed.scheme != "postgresql" or parsed.hostname != "beerpassport-postgres-1"
    or parsed.username != "beerpassport_collection_admin_writer" or parsed.port != 5432
    or parsed.path != "/beerpassport" or not parsed.password or re.search(r"[\r\n]", value)):
    raise SystemExit("Invalid collection writer URL")
with open(path, encoding="utf-8") as source:
    lines = source.readlines()
key = "DATABASE_URL_COLLECTION_ADMIN_WRITE="
matches = [i for i, line in enumerate(lines) if line.startswith(key)]
if len(matches) > 1:
    raise SystemExit("Duplicate collection writer URL entries")
line = key + value + "\n"
if matches:
    lines[matches[0]] = line
else:
    if lines and not lines[-1].endswith("\n"):
        lines[-1] += "\n"
    lines.append(line)
fd, temp = tempfile.mkstemp(prefix=".admin-api-env-", dir=os.path.dirname(path))
try:
    os.fchmod(fd, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as out:
        out.writelines(lines)
        out.flush()
        os.fsync(out.fileno())
    os.replace(temp, path)
finally:
    if os.path.exists(temp):
        os.unlink(temp)
print("Collection writer URL refreshed.")
