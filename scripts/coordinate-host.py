#!/usr/bin/env python3
"""Host side release executor. Invoked only by the constrained coordinator document."""
import base64
from datetime import datetime, timezone
import fcntl
import gzip
import io
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile

REGISTRY = "149290600858.dkr.ecr.us-east-1.amazonaws.com"
REPOS = {"server": "beerpassport-server-api", "admin": "beerpassport-admin-api",
         "migration": "beerpassport-server-migrations"}
HOME = "/opt/beerpassport-admin"
SHA = re.compile(r"[0-9a-f]{40}")
DIGEST = re.compile(r"sha256:[0-9a-f]{64}")
HASH = re.compile(r"[0-9a-f]{64}")
NAME = re.compile(r"\d{14}_[a-z0-9_]+")


def require(condition, message):
    if not condition:
        raise ValueError(message)


def command(args, data=None):
    # Never forward subprocess output: helpers may contain sensitive diagnostics.
    p = subprocess.run(args, input=data, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                       text=True, pass_fds=(8,), check=False)
    if p.returncode:
        raise RuntimeError("Command failed: " + os.path.basename(args[0]))
    return p.stdout.strip()


def ref(api, digest):
    require(DIGEST.fullmatch(digest), "Invalid digest")
    return f"{REGISTRY}/{REPOS[api]}@{digest}"


def validate(p):
    require(p["version"] == 1 and p["mode"] in ("server", "admin", "database", "full"), "Invalid plan")
    require(p["direction"] in ("forward", "rollback") and type(p["migrate"]) is bool, "Invalid direction")
    require(set(p["selected"]) == {"server", "admin"} and all(type(x) is bool for x in p["selected"].values())
            and any(p["selected"].values()), "Invalid selection")
    require(p["direction"] != "rollback" or not p["migrate"], "Cannot reverse migrations")
    require(p["mode"] != "server" or p["selected"] == {"server": True, "admin": False}, "Invalid server mode")
    require(p["mode"] != "admin" or p["selected"] == {"server": False, "admin": True}, "Invalid admin mode")
    require(p["mode"] != "full" or all(p["selected"].values()), "Invalid full mode")
    require(not p["migrate"] or p["mode"] in ("database", "full"), "Invalid migration mode")
    for api in ("server", "admin"):
        require(p["selected"][api] or p["current"][api] == p["target"][api], "Unselected API changed")
    require(SHA.fullmatch(p["migrationSource"]) and HASH.fullmatch(p["schema"]), "Invalid migration identity")
    ref("migration", p["migration"])
    for side in ("current", "target"):
        for api in ("server", "admin"):
            require(SHA.fullmatch(p[side][api]["sha"]), "Invalid source")
            ref(api, p[side][api]["digest"])
    for key in ("before", "after"):
        require(isinstance(p[key], list) and p[key], "Empty migration chain")
        names = []
        for entry in p[key]:
            require(NAME.fullmatch(entry["name"]) and HASH.fullmatch(entry["checksum"]), "Invalid migration")
            names.append(entry["name"])
        require(names == sorted(set(names)), "Unordered migrations")
    require(p["after"][:len(p["before"])] == p["before"], "Changed migration history")
    require(not p["migrate"] or len(p["after"]) > len(p["before"]), "No pending migrations")


LEDGER_QUERY = """SELECT coalesce(json_agg(json_build_object('name', migration_name,
          'checksum', checksum, 'started', started_at, 'finished', finished_at,
          'rolledBack', rolled_back_at) ORDER BY started_at, id), '[]'::json)
          FROM _prisma_migrations;"""

def validate_ledger(rows, expected):
    """Validate attempts without modifying Prisma history."""
    canonical = {entry["name"]: entry["checksum"] for entry in expected}
    require(len(canonical) == len(expected) and isinstance(rows, list), "Invalid ledger")
    successes, rolled_back = {}, []

    def timestamp(value):
        require(isinstance(value, str), "Missing migration timestamp")
        try:
            parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        except ValueError:
            raise ValueError("Invalid migration timestamp") from None
        return parsed.replace(tzinfo=timezone.utc) if parsed.tzinfo is None else parsed

    for row in rows:
        name, checksum = row["name"], row["checksum"]
        require(name in canonical and isinstance(checksum, str) and HASH.fullmatch(checksum),
                "Unknown migration or invalid checksum")
        started = timestamp(row["started"])
        finished = timestamp(row["finished"]) if row["finished"] is not None else None
        rolled = timestamp(row["rolledBack"]) if row["rolledBack"] is not None else None
        require(finished is None or finished >= started, "Invalid migration completion time")
        require(rolled is None or rolled >= started, "Invalid rollback time")
        if rolled is not None:
            rolled_back.append((name, rolled))
        else:
            require(finished is not None, "Unresolved migration attempt; stop for recovery")
            require(checksum == canonical[name] and name not in successes,
                    "Migration checksum mismatch or duplicate completion")
            successes[name] = finished
    require(set(successes) == set(canonical), "Missing migration completion")
    for name, rolled in rolled_back:
        require(successes[name] > rolled, "Rolled back attempt has no subsequent completion")
    return [{"name": name, "checksum": canonical[name]} for name in sorted(canonical)]


def execute(p, run=command, home=HOME):
    validate(p)
    def docker(*args, data=None):
        return run(["docker", *args], data)
    def inspect(kind, name, fmt):
        return docker(kind, "inspect", "--format", fmt, name)
    def ledger(expected):
        rows = json.loads(docker("exec", "beerpassport-postgres-1", "psql", "-X", "-qAt", "-w",
            "-h", "/var/run/postgresql", "-U", "postgres", "-d", "beerpassport", "-v", "ON_ERROR_STOP=1", "-c", LEDGER_QUERY))
        return validate_ledger(rows, expected)
    expected = p["after"] if p["direction"] == "rollback" else p["before"]
    ledger(expected)
    containers = {"server": "beerpassport-server", "admin": "beerpassport-admin-api"}
    for api, container in containers.items():
        image = ref(api, p["current"][api]["digest"])
        require(inspect("container", container, "{{.Config.Image}}") == image, "Runtime image differs from plan")
        require(inspect("container", container, "{{.State.Running}}") == "true", "Runtime is not running")
        require(inspect("image", image, '{{index .Config.Labels "org.opencontainers.image.revision"}}')
                == p["current"][api]["sha"], "Runtime source differs from plan")
    migration = ref("migration", p["migration"])
    for api in ("server", "admin", "migration"):
        images = [(p["migration"], p["migrationSource"])] if api == "migration" else [
            (p["target"][api]["digest"], p["target"][api]["sha"])]
        for digest, source in images:
            image = ref(api, digest)
            docker("pull", image)
            require(inspect("image", image, '{{index .Config.Labels "org.opencontainers.image.revision"}}') == source,
                    "Image revision mismatch")
    schema_hash = docker("run", "--rm", "--entrypoint", "sha256sum", migration, "prisma/schema.prisma").split()[0]
    require(schema_hash == p["schema"], "Migration schema checksum mismatch")
    docker("run", "--rm", "--entrypoint", "sha256sum", migration, "-c", "prisma/migration-checksums.sha256")
    manifest = docker("run", "--rm", "--entrypoint", "cat", migration, "prisma/migration-checksums.sha256")
    actual = []
    for line in manifest.splitlines():
        checksum, filename = line.split()
        actual.append({"name": filename.split("/")[2], "checksum": checksum})
    require(actual == p["after"], "Migration manifest differs from evidence")
    if p["selected"]["server"]:
        run([home + "/check-server-runtime.sh", p["target"]["server"]["digest"], p["target"]["server"]["sha"]])
    if p["migrate"]:
        print("Applying canonical Server migrations", flush=True)
        run([home + "/migrate-api.sh", migration])
        ledger(p["after"])
        run([home + "/apply-server-runtime-role.sh", p["migration"], p["migrationSource"]])
    ledger(p["after"])
    # Verify server grants through the existing pinned SQL and runtime credential.
    sql_path = home + "/docs/ci-cd/verify-server-runtime-role.sql"
    with open(sql_path, encoding="utf8") as f:
        sql = f.read()
    require(hashlib.sha256(sql.encode()).hexdigest() == "c2e72ef2ed7f5695d1d3b4fba0a4059cd37b019be89475667f9e821d40614c21",
            "Server role verifier checksum mismatch")
    docker("run", "--rm", "--interactive", "--network", "beerpassport-backend", "--env-file",
           "/etc/beerpassport/secrets/server.env", migration, "db", "execute", "--stdin",
           "--schema", "prisma/schema.prisma", data=sql)
    for api in ("server", "admin"):
        if p["selected"][api]:
            print("Deploying " + api, flush=True)
            target = p["target"][api]
            if api == "server":
                run([home + "/deploy-server.sh", target["digest"], target["sha"]])
            else:
                run([home + "/deploy-api.sh", ref(api, target["digest"])])
    for api, container in containers.items():
        require(inspect("container", container, "{{.Config.Image}}") == ref(api, p["target"][api]["digest"]),
                "Deployed image differs from plan")
    # Check actual Admin runtime credentials and DB backed reads, without printing values.
    docker("exec", "beerpassport-admin-api", "node", "-e", ADMIN_VERIFY)
    for url in ("http://127.0.0.1:3000/health", "http://127.0.0.1:4100/admin-api/v1/health"):
        run(["curl", "--disable", "--fail", "--silent", "--show-error", "--max-time", "15", url])
    for url in ("http://127.0.0.1:3000/secure/api/beers/", "http://127.0.0.1:4100/admin-api/v1/users/1"):
        status = run(["curl", "--disable", "--silent", "--show-error", "--max-time", "15",
                      "--output", "/dev/null", "--write-out", "%{http_code}", url])
        require(status == "401", "Expected unauthenticated rejection")
    print("Release and database checks passed", flush=True)


ADMIN_VERIFY = r"""
const {PrismaClient}=require('@prisma/client');
const {PrismaPg}=require('@prisma/adapter-pg');
const roles={DATABASE_URL:'beerpassport_admin_viewer',DATABASE_URL_WRITE:'beerpassport_admin_approver',
 DATABASE_URL_DISCOVERY_WRITE:'beerpassport_discovery_reviewer',
 DATABASE_URL_CATALOG_WRITE:'beerpassport_catalog_writer',
 DATABASE_URL_COLLECTION_ADMIN_WRITE:'beerpassport_collection_admin_writer',
 DATABASE_URL_ADMIN_ACCESS_WRITE:'beerpassport_admin_access_writer',
 DATABASE_URL_AGENT_READ:'beerpassport_agent_reader'};
(async()=>{for(const [key,role] of Object.entries(roles)){
 if(!process.env[key]) {if(key==='DATABASE_URL') throw Error('missing viewer'); continue;}
 const p=new PrismaClient({adapter:new PrismaPg({connectionString:process.env[key],max:1})});
 try {
 const [r]=await p.$queryRaw`SELECT current_user AS name, rolsuper OR rolcreatedb OR rolcreaterole
 OR rolinherit OR rolreplication OR rolbypassrls
 OR EXISTS(SELECT FROM pg_auth_members WHERE member=(SELECT oid FROM pg_roles WHERE rolname=current_user))
 AS unsafe FROM pg_roles WHERE rolname=current_user`;
 if(!r || r.name!==role || r.unsafe) throw Error('unsafe role');
 if(key!=='DATABASE_URL') {
 const [v]=await p.$queryRaw`SELECT has_table_privilege(current_user,'users','DELETE') AS unsafe`;
 if(v.unsafe) throw Error('unsafe writer');
 }
 if(key==='DATABASE_URL'){
 const [v]=await p.$queryRaw`SELECT has_column_privilege(current_user,'users','notification_token','SELECT')
 OR has_table_privilege(current_user,'users','INSERT,UPDATE,DELETE') AS unsafe`;
 if(v.unsafe) throw Error('unsafe viewer');
 await p.user_badges.findFirst({select:{earned_at:true}});
 await p.notifications.findFirst({select:{type:true}});
 }
 } finally {await p.$disconnect();}
}})().catch(()=>{process.exitCode=1;});
"""


def acquire_lock(path):
    fd = os.open(path, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BaseException:
        os.close(fd)
        raise
    return fd


def main():
    require(len(sys.argv) == 2 and len(sys.argv[1]) < 50000, "Expected encoded plan")
    compressed = base64.b64decode(sys.argv[1], validate=True)
    with gzip.GzipFile(fileobj=io.BytesIO(compressed)) as stream:
        raw = stream.read(50001)
    require(len(raw) <= 50000, "Plan too large")
    p = json.loads(raw)
    validate(p)
    fd = acquire_lock(HOME + "/production-release.lock")
    if fd != 8:
        os.dup2(fd, 8, inheritable=True)
        os.close(fd)
    else:
        os.set_inheritable(8, True)
    with tempfile.TemporaryDirectory() as config:
        os.environ["DOCKER_CONFIG"] = config
        command([HOME + "/ecr-login.py", REGISTRY])
        execute(p)


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print("Release stopped: " + str(error), file=sys.stderr)
        sys.exit(1)
