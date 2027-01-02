#!/usr/bin/env python3
"""Restore a synthetic A5 database into an independent disposable PostgreSQL 16 instance."""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
if len(sys.argv) < 2 or set(sys.argv[2:]) - {"--database-only", "--local-prisma"}:
    raise SystemExit("Usage: python3 scripts/rehearse-restore.py SERVER_ROOT [--database-only] [--local-prisma]")
SERVER = Path(sys.argv[1]).resolve()
PROBES = SERVER / "scripts/rehearsal"
TAG = "bp-a56-" + secrets.token_hex(8)
LABEL = "beerpassport.restore-rehearsal"
containers, images = [], []
network = None


def call(args, data=None):
    p = subprocess.run(args, input=data, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if p.returncode:
        raise RuntimeError(f"{args[0]} {args[1]} failed: {p.stderr.decode(errors='replace')[-1500:]}")
    return p.stdout


def docker(*args, data=None):
    return call(["docker", *args], data)


def text(data):
    return data.decode().strip()


def owned(kind, resource):
    field = ".Labels" if kind == "network" else ".Config.Labels"
    return text(docker(kind, "inspect", "--format", '{{ index ' + field + ' "' + LABEL + '" }}', resource)) == TAG


def start(alias, image, *args, command=()):
    cid = text(docker("run", "-d", "--name", TAG + "-" + alias, "--label", LABEL + "=" + TAG,
                      "--network", network, "--network-alias", alias, *args, image, *command))
    containers.append(cid)
    return cid


def sql(cid, statement, role="postgres", extra=()):
    return text(docker("exec", "-i", cid, "psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1",
                       "-U", role, "-d", "beerpassport", *extra, data=statement.encode()))


def wait_db(cid):
    for _ in range(60):
        p = subprocess.run(["docker", "exec", cid, "pg_isready", "-h", "127.0.0.1",
                            "-U", "postgres", "-d", "beerpassport"], stdout=subprocess.DEVNULL,
                           stderr=subprocess.DEVNULL)
        if p.returncode == 0:
            return
        time.sleep(1)
    raise RuntimeError("PostgreSQL readiness timed out")


def build(name, context, dockerfile, root):
    revision = text(call(["git", "-C", str(root), "rev-parse", "HEAD"]))
    image = TAG + "-" + name
    docker("build", "--label", LABEL + "=" + TAG, "--build-arg", "VCS_REF=" + revision,
           "-t", image, "-f", str(dockerfile), str(context))
    images.append(image)
    print(json.dumps({"artifact": name, "source": revision,
                      "image": text(docker("image", "inspect", "--format", "{{.Id}}", image))}), flush=True)
    return image


def provision(cid):
    server_sql = lambda name: (SERVER / "server/db" / name).read_text()
    admin_sql = lambda name: (ROOT / "server/db" / name).read_text()
    sql(cid, server_sql("server-runtime-role-bootstrap.sql"))
    sql(cid, server_sql("server-runtime-role.sql"))
    sql(cid, "ALTER ROLE beerpassport_server_runtime PASSWORD 'disposable';")
    sql(cid, admin_sql("readonly-role.sql"), extra=("-v", "viewer_password=disposable"))
    sql(cid, admin_sql("approval-role.sql"), extra=("-v", "approver_password=disposable"))
    sql(cid, admin_sql("discovery-reviewer-role.sql"), extra=("-v", "reviewer_password=disposable"))
    for name in ("catalog-writer-role.sql", "collection-admin-writer-role.sql", "admin-access-role.sql"):
        sql(cid, admin_sql(name))
    sql(cid, server_sql("artwork-admin-role-bootstrap.sql"))
    sql(cid, server_sql("artwork-admin-role.sql"))


def snapshot(cid):
    # All public tables, including the complete Prisma attempt history. Sort row
    # hashes to make physical row order irrelevant. Include column/table ACLs.
    query = r"""
    SELECT format('SELECT %L || '':'' || coalesce(md5(string_agg(h, '','' ORDER BY h)), md5(''''))
      FROM (SELECT md5(row_to_json(t)::text) h FROM %I.%I t) s;',
      schemaname || '.' || tablename, schemaname, tablename)
    FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename
    \gexec
    """
    rows = sql(cid, query)
    # ACL array order and explicit versus implicit defaults can change on restore.
    # Compare effective entries by role name rather than cluster-specific OIDs.
    acl = sql(cid, """SELECT n.nspname || '.' || c.relname || ':' ||
        coalesce(pg_get_userbyid(x.grantor)::text,'') || ':' ||
        CASE WHEN x.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(x.grantee)::text END ||
        ':' || x.privilege_type || ':' || x.is_grantable
        FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        CROSS JOIN LATERAL aclexplode(coalesce(c.relacl, acldefault(
          CASE WHEN c.relkind='S' THEN 's'::"char" ELSE 'r'::"char" END, c.relowner))) x
        WHERE n.nspname='public' AND c.relkind IN ('r','S') ORDER BY 1;
        SELECT n.nspname || '.' || c.relname || '.' || a.attname || ':' ||
        pg_get_userbyid(x.grantor)::text || ':' ||
        CASE WHEN x.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(x.grantee)::text END ||
        ':' || x.privilege_type || ':' || x.is_grantable
        FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace
        CROSS JOIN LATERAL aclexplode(a.attacl) x
        WHERE n.nspname='public' AND a.attacl IS NOT NULL ORDER BY 1;""")
    return {"data": rows.splitlines(), "acl": acl.splitlines()}


def fingerprint(snapshot_data):
    return hashlib.sha256(json.dumps(snapshot_data, sort_keys=True).encode()).hexdigest()


def verify_roles(cid):
    sql(cid, (SERVER / "server/db/verify-server-runtime-role.sql").read_text(),
        role="beerpassport_server_runtime")
    for role, statement in [
        ("beerpassport_admin_viewer", "SELECT notification_token FROM users"),
        ("beerpassport_admin_viewer", "UPDATE users SET private=false WHERE false"),
        ("beerpassport_admin_approver", "UPDATE users SET private=false WHERE false"),
        ("beerpassport_server_runtime", "DELETE FROM admin_access_grants WHERE false"),
    ]:
        # psql runs as the actual role. Require SQLSTATE insufficient_privilege.
        sql(cid, "DO $$ BEGIN BEGIN EXECUTE " + "'" + statement + "'" + "; "
            "EXCEPTION WHEN insufficient_privilege THEN RETURN; END; "
            "RAISE EXCEPTION 'Expected permission denial'; END $$;", role)


def role_boundaries(cid):
    return sql(cid, """SELECT rolname, rolcanlogin, rolinherit, rolsuper, rolcreatedb,
      rolcreaterole, rolreplication, rolbypassrls FROM pg_roles
      WHERE left(rolname,13)='beerpassport_' ORDER BY rolname;
      SELECT r.rolname, m.rolname FROM pg_auth_members a
      JOIN pg_roles r ON r.oid=a.roleid JOIN pg_roles m ON m.oid=a.member
      WHERE left(r.rolname,13)='beerpassport_' OR left(m.rolname,13)='beerpassport_'
      ORDER BY 1,2;""")


def cleanup():
    failed = False
    for kind, resource in ([("container", c) for c in reversed(containers)] +
                           ([("network", network)] if network else []) +
                           [("image", i) for i in reversed(images)]):
        try:
            if not owned(kind, resource):
                raise RuntimeError("ownership mismatch")
            docker(*({"container": ("rm", "-f"), "network": ("network", "rm"),
                      "image": ("image", "rm")}[kind]), resource)
            print(f"Removed owned {kind} {resource}", flush=True)
        except RuntimeError as error:
            failed = True
            print(f"Preserved {kind} {resource}: {error}", file=sys.stderr)
    return failed


def main():
    global network
    local_prisma = "--local-prisma" in sys.argv[2:]
    migration = None if local_prisma else build("migration", SERVER, SERVER / "Dockerfile.migrations", SERVER)
    if "--database-only" not in sys.argv[2:]:
        # Recovery uses already available artifacts. Exclude image build time
        # from the recovery clock.
        server = build("server", SERVER, SERVER / "Dockerfile", SERVER)
        admin = build("admin", ROOT / "server", ROOT / "server/Dockerfile", ROOT)
    # Docker does not publish ports on an internal network. Only local Prisma
    # mode needs a dynamically allocated loopback port.
    network = text(docker("network", "create", *(("--internal",) if not local_prisma else ()),
                          "--label", LABEL + "=" + TAG, TAG))
    db_args = ("--tmpfs", "/var/lib/postgresql/data", "-e", "POSTGRES_PASSWORD=disposable",
               "-e", "POSTGRES_DB=beerpassport")
    source = start("source", "postgres:16-alpine", *db_args,
                   *(("-p", "127.0.0.1::5432") if local_prisma else ()))
    wait_db(source)
    if local_prisma:
        port = text(docker("port", source, "5432/tcp")).rsplit(":", 1)[1]
        env = {**os.environ, "DATABASE_URL": f"postgresql://postgres:disposable@127.0.0.1:{port}/beerpassport?schema=public"}
        subprocess.run([str(SERVER / "node_modules/.bin/prisma"), "migrate", "deploy"],
                       cwd=SERVER, env=env, check=True, capture_output=True)
    else:
        docker("run", "--rm", "--label", LABEL + "=" + TAG, "--network", network, "-e",
               "DATABASE_URL=postgresql://postgres:disposable@source:5432/beerpassport?schema=public", migration)
    sql(source, (PROBES / "fixture.sql").read_text())
    sql(source, (PROBES / "current-fixture.sql").read_text())
    provision(source)
    verify_roles(source)
    spec = importlib.util.spec_from_file_location("host", ROOT / "scripts/coordinate-host.py")
    host = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(host)
    expected = [{"name": p.parent.name, "checksum": hashlib.sha256(p.read_bytes()).hexdigest()}
                for p in sorted((SERVER / "prisma/migrations").glob("*/migration.sql"))]
    host.validate_ledger(json.loads(sql(source, host.LEDGER_QUERY)), expected)
    with tempfile.TemporaryDirectory(prefix=TAG) as tmp:
        backup = Path(tmp) / "database.dump"
        started = time.monotonic()
        backup.write_bytes(docker("exec", source, "pg_dump", "-U", "postgres", "-d", "beerpassport", "-Fc"))
        dump_seconds = time.monotonic() - started
        original = snapshot(source)
        # Demonstrate the recovery point boundary without changing the backup.
        sql(source, "INSERT INTO users (id,uid,age,email,user_name,private) VALUES "
            "(9999,'after-backup',30,'after@example.invalid','after-backup',false);")
        assert snapshot(source) != original
        started = time.monotonic()
        restored = start("restored", "postgres:16-alpine", *db_args)
        wait_db(restored)
        # Restore ACLs against independently recreated synthetic role identities.
        roles = json.loads(sql(source, """SELECT coalesce(json_agg(json_build_object(
          'name',rolname,'login',rolcanlogin,'inherit',rolinherit) ORDER BY rolname),'[]')
          FROM pg_roles WHERE left(rolname, 13) = 'beerpassport_';"""))
        for role in roles:
            assert re.fullmatch(r"beerpassport_[a-z_]+", role["name"])
            flags = ("LOGIN" if role["login"] else "NOLOGIN") + " " + ("INHERIT" if role["inherit"] else "NOINHERIT")
            sql(restored, f"CREATE ROLE {role['name']} {flags} NOSUPERUSER NOCREATEDB NOCREATEROLE "
                "NOREPLICATION NOBYPASSRLS PASSWORD 'disposable';")
        docker("exec", "-i", restored, "pg_restore", "--exit-on-error", "-U", "postgres",
               "-d", "beerpassport", data=backup.read_bytes())
        actual = snapshot(restored)
        if actual != original:
            for category in original:
                diff = set(original[category]) ^ set(actual[category])
                if diff:
                    print(category + " differs for " + ", ".join(sorted({line.split(":")[0] for line in diff})),
                          file=sys.stderr)
            raise RuntimeError("Restored data or ACL differs")
        host.validate_ledger(json.loads(sql(restored, host.LEDGER_QUERY)), expected)
        verify_roles(restored)
        assert role_boundaries(restored) == role_boundaries(source), "Restored role boundaries differ"
        assert sql(restored, "SELECT count(*) FROM users WHERE uid='after-backup'") == "0"
        db_seconds = time.monotonic() - started
        print(json.dumps({"databaseRestoreVerified": True, "dataAndAclSha256": fingerprint(original),
                          "migrations": len(expected), "dumpSeconds": round(dump_seconds, 3),
                          "databaseRestoreVerificationSeconds": round(db_seconds, 3),
                          "postBackupWriteExcluded": True}), flush=True)
        if "--database-only" in sys.argv[2:]:
            return
        probe_mount = str(PROBES) + ":/probe:ro"
        start("api", server, "-e", "PORT=3000", "-e", "FIREBASE_PROJECT_ID=ci-rehearsal",
              "-e", "DATABASE_URL=postgresql://beerpassport_server_runtime:disposable@restored:5432/beerpassport",
              "-v", probe_mount, "--entrypoint", "node",
              command=("--require", "/probe/server-auth.cjs", "/beer-passport-server/dist/src/index.js"))
        start("admin", admin, "-e", "ADMIN_OWNER_UID=rehearsal-owner", "-e",
              "DATABASE_URL=postgresql://beerpassport_admin_viewer:disposable@restored:5432/beerpassport",
              "-e", "DATABASE_URL_WRITE=postgresql://beerpassport_admin_approver:disposable@restored:5432/beerpassport",
              "-v", probe_mount, "--entrypoint", "node", command=("/probe/admin-start.cjs",))
        wait = """for(let i=0;i<60;i++){try{let r=await Promise.all([
          fetch('http://api:3000/health'),fetch('http://admin:4100/admin-api/v1/health')]);
          if(r.every(x=>x.ok))process.exit(0)}catch{}await new Promise(r=>setTimeout(r,1000))}process.exit(1)"""
        docker("run", "--rm", "--label", LABEL + "=" + TAG, "--network", network, "--entrypoint",
               "node", server, "--input-type=module", "-e", wait)
        output = docker("run", "--rm", "--label", LABEL + "=" + TAG, "--network", network,
                        "-v", probe_mount, "--entrypoint", "node", server, "/probe/probe.cjs",
                        "http://api:3000", "http://admin:4100", "current", "current", "9201")
        print(text(output), flush=True)
        print(json.dumps({"restoreVerified": True, "dataAndAclSha256": fingerprint(original),
                          "migrations": len(expected), "dumpSeconds": round(dump_seconds, 3),
                          "databaseRestoreVerificationSeconds": round(db_seconds, 3),
                          "recoveryThroughApiVerificationSeconds": round(time.monotonic() - started, 3),
                          "postBackupWriteExcluded": True}), flush=True)


if __name__ == "__main__":
    failed = False
    try:
        main()
    except Exception as error:
        failed = True
        print(error, file=sys.stderr)
    finally:
        failed = cleanup() or failed
    sys.exit(1 if failed else 0)
