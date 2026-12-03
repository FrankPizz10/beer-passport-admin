# Viewer database credential and DataGrip access

The authoritative credential is the dedicated AWS Secrets Manager secret
`prod/beerpassport/admin-viewer` in account 149290600858, us-east-1.
It contains username, password, host, port and dbname. The only supported
identity and target are beerpassport_admin_viewer on
beerpassport-postgres-1:5432/beerpassport.

## Current source and local copies

The API consumes DATABASE_URL in the root-owned mode 0600
/etc/beerpassport/secrets/admin-api.env. The two root-only password files
admin-viewer-db-password and admin-viewer-password are local copies of the
same database credential. The December 3 reconciliation found the first
file stale, while the second, host env and running API agreed and
authenticated. Reconciliation copied the working credential into the
stale file; no database password or grants were changed.

Once configured, scripts/viewer-secret.py sync retrieves AWSCURRENT,
authenticates over TCP with SCRAM, and runs the repository viewer
verification before atomically replacing each local file. Only
DATABASE_URL's password changes; its connection options and unrelated
env settings are retained. On an ordinary write failure, completed
writes are restored. A power loss can interrupt a multiple-file update;
rerun sync before deployment in that situation. Neither credentials nor
raw AWS/database errors are logged.

Install viewer-secret.py and verify-viewer-secret.sql together, root-owned,
under /opt/beerpassport-admin. The verifier is a copy of
server/db/verify-readonly-role.sql and must stay synchronized with it.
Configure /etc/beerpassport/secrets/viewer-secret.json (root:root, 0600)
with {"secret_arn":"<exact ARN returned at bootstrap>"}.
The helper reads temporary default-profile SSM Agent credentials from
/root/.aws/credentials. Give that node role GetSecretValue on only that
exact ARN. Do not grant PutSecretValue, CreateSecret, or rotation access
for steady-state operation.

The existing deploy-api.sh calls sync before stopping the API when the
configuration file exists. With no configuration, its existing path is
preserved. A secret-fetch or verification failure blocks deployment.
Manual synchronization uses:
`python3 /opt/beerpassport-admin/viewer-secret.py sync`.
An existing container retains its startup environment until recreated;
sync alone does not restart it.

## Initial publication and rotation

The operator runs bootstrap only after reconciling local files:
`python3 /opt/beerpassport-admin/viewer-secret.py bootstrap`.
It verifies the credential/restrictions before CreateSecret. It never
overwrites an existing secret and returns only ARN/version metadata.
Temporarily grant CreateSecret on the named secret to the node for this
step, remove it immediately afterward, then grant exact-ARN read access.
Creation uses the AWS-managed Secrets Manager encryption key.

Automatic password rotation is disabled. Changing AWSCURRENT alone does
not change PostgreSQL: sync will reject a credential that cannot log in.
A future rotation must explicitly coordinate the database password,
secret version, local copies and API recreation, with recovery defined
before applying changes. Do not rerun readonly-role.sql merely to reset
a password: that bootstrap also reconciles grants/memberships.

## DataGrip

Keep the private SSM tunnel running. Set host 127.0.0.1, port 15432,
database beerpassport, user beerpassport_admin_viewer. Retrieve the
password from the secret into DataGrip using your approved local
credential workflow; do not paste it into a chat, issue or SSM output.
The secret's internal Docker hostname is for the API; DataGrip must use
the forwarded localhost endpoint. Test Connection proves the local
forwarding path; the host helper's TCP test proves database login and
permissions but does not prove your workstation tunnel.

Use explicit allowed columns when querying users or api_keys.
SELECT * on these tables fails because users.notification_token and
api_keys.key are intentionally unreadable. Do not broaden grants to
satisfy DataGrip introspection. Enable DataGrip's read-only connection
option as an extra UI safeguard; database grants enforce the restriction.

## Verification and recovery

The verifier checks LOGIN/NOINHERIT and all elevated flags, membership,
ownership and direct grants; approved reads; denied sensitive columns;
and denied INSERT, UPDATE, DELETE, TRUNCATE and CREATE TABLE.
All SQL verification runs in a rolled-back transaction. Application
query results are captured and never emitted by the helper.

If bootstrap succeeds but config installation fails, inspect secret
metadata and use the returned ARN; do not create another secret.
If sync fails, inspect IAM/configuration and test the existing API
before retrying. Do not log SecretString, DATABASE_URL, password hashes
or container environment dumps.

No runtime role gains privileges through this implementation.
Secrets Manager protects credential storage; PostgreSQL remains the
authority for passwords and grants.
