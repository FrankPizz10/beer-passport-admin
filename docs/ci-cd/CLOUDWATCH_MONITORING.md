# BeerPassport production logging and audit

This runbook defines CloudWatch delivery for the app server, admin API, SSM Run Command output, and CloudTrail management events. It describes setup only; it does not run or authorize AWS changes. Review every target and policy, show the exact write command and its impact, and obtain explicit CTO `y` approval before applying an AWS change.

## Log groups and retention

| Producer | Log group | Proposed retention | Delivery |
| --- | --- | ---: | --- |
| BeerPassport app server | `/beerpassport/production/server` | 90 days | Docker `awslogs` driver |
| BeerPassport admin API | `/beerpassport/production/admin-api` | 90 days | Docker `awslogs` driver |
| SSM command stdout/stderr | `/beerpassport/production/ssm-command-output` | 90 days | `SendCommand --cloud-watch-output-config` |
| CloudTrail management events | `/beerpassport/production/cloudtrail` | 365 days | CloudTrail trail delivery role |

Create these groups and set retention **before** deploying containers or dispatching SSM commands. Inspect each exact group first; do not overwrite an existing group or retention setting without review. The approved CloudTrail destination for this account is the dedicated bucket `beerpassport-cloudtrail-149290600858-us-east-1` in `us-east-1`. It uses S3-managed encryption, bucket-owner-enforced ownership, all four bucket-level public-access blocks, and a policy restricted to the named trail. No S3 expiration policy is configured; the CloudTrail files remain in S3 until a separately reviewed retention rule is approved.

The app containers use `awslogs-create-group=false`; Docker cannot create a missing group. The SSM command output group is named explicitly in both deployment workflows. The host policy example is limited to the three host-produced groups. Its only `Resource: "*"` permission is `logs:DescribeLogGroups`, which CloudWatch Logs does not support at resource level. Group-level actions use exact group ARNs; stream actions use the ARN suffix wildcard only to cover streams inside those exact groups. The CloudTrail service role can create streams and put events only under the CloudTrail group's account stream prefix.

## Review before applying

Read the current state with the `beerpassport-admin` profile and confirm the expected account and region before any write:

```sh
aws sts get-caller-identity --profile beerpassport-admin
aws logs describe-log-groups --region us-east-1 --log-group-name-prefix /beerpassport/production/ --profile beerpassport-admin
aws cloudtrail describe-trails --include-shadow-trails --profile beerpassport-admin
aws iam get-role --role-name BeerPassportCloudTrailLogs --profile beerpassport-admin
```

The IAM role lookup is informational; if the trail role is named differently, inspect the role configured on that trail. Do not replace a trail's event selectors or destination until its current settings and S3 delivery are understood.

## Provisioning sequence

If the approved CloudTrail bucket does not exist, create only this bucket in `us-east-1`, then apply the documented protections and service-only policy. Each command changes AWS state: `create-bucket` creates a dedicated bucket with ACLs disabled; `put-public-access-block` blocks public access at the bucket level; `put-bucket-encryption` sets SSE-S3 as the default; `put-bucket-policy` permits only this account's named CloudTrail trail to check the bucket ACL and write beneath its account log prefix. Do not run these commands if the bucket already exists; inspect its current configuration and policy first.

```sh
aws s3api create-bucket --region us-east-1 --bucket beerpassport-cloudtrail-149290600858-us-east-1 --object-ownership BucketOwnerEnforced --profile beerpassport-admin
aws s3api put-public-access-block --region us-east-1 --bucket beerpassport-cloudtrail-149290600858-us-east-1 --public-access-block-configuration BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true --profile beerpassport-admin
aws s3api put-bucket-encryption --region us-east-1 --bucket beerpassport-cloudtrail-149290600858-us-east-1 --server-side-encryption-configuration '{"Rules":[{"ApplyServerSideEncryptionByDefault":{"SSEAlgorithm":"AES256"}}]}' --profile beerpassport-admin
aws s3api put-bucket-policy --region us-east-1 --bucket beerpassport-cloudtrail-149290600858-us-east-1 --policy file://docs/ci-cd/cloudtrail-s3-bucket-policy.example.json --profile beerpassport-admin
```

Confirm the exact bucket name, region, and CloudTrail policy before creation. AWS bucket names are global; if this name is unavailable, stop and approve another name rather than reusing a different bucket implicitly.

For each group absent from the read-only listing, create only that named group. The following are the exact example commands for the four group names; each `create-log-group` changes AWS state by creating one CloudWatch Logs group in `us-east-1`:

```sh
aws logs create-log-group --region us-east-1 --log-group-name /beerpassport/production/server --profile beerpassport-admin
aws logs create-log-group --region us-east-1 --log-group-name /beerpassport/production/admin-api --profile beerpassport-admin
aws logs create-log-group --region us-east-1 --log-group-name /beerpassport/production/ssm-command-output --profile beerpassport-admin
aws logs create-log-group --region us-east-1 --log-group-name /beerpassport/production/cloudtrail --profile beerpassport-admin
```

Set the proposed retention explicitly. Each command changes the named group's expiration policy; use the organization's required retention if it differs:

```sh
aws logs put-retention-policy --region us-east-1 --log-group-name /beerpassport/production/server --retention-in-days 90 --profile beerpassport-admin
aws logs put-retention-policy --region us-east-1 --log-group-name /beerpassport/production/admin-api --retention-in-days 90 --profile beerpassport-admin
aws logs put-retention-policy --region us-east-1 --log-group-name /beerpassport/production/ssm-command-output --retention-in-days 90 --profile beerpassport-admin
aws logs put-retention-policy --region us-east-1 --log-group-name /beerpassport/production/cloudtrail --retention-in-days 365 --profile beerpassport-admin
```

After identifying the exact Lightsail managed-node role from the read-only SSM/IAM state, set `LIGHTSAIL_ROLE_NAME` to that name and attach the reviewed policy. This changes that role's permissions, allowing Docker `awslogs` and SSM Agent to publish only to the app, admin, and SSM groups:

```sh
aws iam put-role-policy --role-name "$LIGHTSAIL_ROLE_NAME" --policy-name BeerPassportCloudWatchLogs --policy-document file://docs/ci-cd/beerpassport-cloudwatch-host-policy.example.json --profile beerpassport-admin
```

This does not grant log reads or broad `logs:*`. The policy includes group creation only for those exact names because the SSM agent's documented custom policy includes that action; groups must still be pre-created and Docker's `awslogs-create-group` remains disabled.

For CloudTrail, create the dedicated role only if it is absent; this command creates `BeerPassportCloudTrailLogs` and allows only the named trail to assume it:

```sh
aws iam create-role --role-name BeerPassportCloudTrailLogs --assume-role-policy-document file://docs/ci-cd/cloudtrail-cloudwatch-trust-policy.example.json --profile beerpassport-admin
aws iam put-role-policy --role-name BeerPassportCloudTrailLogs --policy-name BeerPassportCloudWatchDelivery --policy-document file://docs/ci-cd/cloudtrail-cloudwatch-logs-policy.example.json --profile beerpassport-admin
```

These commands change IAM trust and permissions. The stream policy is limited to this account's CloudTrail streams in any region. If the role already exists, inspect and update it only after reconciling its current trust and permissions. If the trail name changes, update and review the trust policy's `aws:SourceArn` condition before using it.

After confirming an approved S3 bucket and reviewing the current trail state, create or update the dedicated trail so it sends events to the CloudWatch group. These commands create/update only the named trail and set its selectors to write-only management events (including `ssm:SendCommand`); selector updates replace the trail's existing selectors, so inspect and preserve any required selectors first:

If no trail exists and the approved bucket has been created and its policy applied, create the multi-region trail with the exact bucket name. `create-trail` creates a new CloudTrail resource and stores audit files in that bucket; `put-event-selectors` replaces event selectors and limits management events to write operations; `start-logging` begins delivery:

```sh
aws cloudtrail create-trail --region us-east-1 --name beerpassport-production --s3-bucket-name beerpassport-cloudtrail-149290600858-us-east-1 --is-multi-region-trail --include-global-service-events --enable-log-file-validation --cloud-watch-logs-log-group-arn arn:aws:logs:us-east-1:149290600858:log-group:/beerpassport/production/cloudtrail --cloud-watch-logs-role-arn arn:aws:iam::149290600858:role/BeerPassportCloudTrailLogs --profile beerpassport-admin
aws cloudtrail put-event-selectors --region us-east-1 --trail-name beerpassport-production --event-selectors '[{"ReadWriteType":"WriteOnly","IncludeManagementEvents":true,"DataResources":[]}]' --profile beerpassport-admin
aws cloudtrail start-logging --region us-east-1 --name beerpassport-production --profile beerpassport-admin
```

For an existing trail, do not run the create command. Review its current destinations and event selectors, then merge the required write-only management selector with all selectors that must remain. `put-event-selectors` replaces the complete selector set. If the trail name or S3 bucket differs, retain the existing approved name and bucket. To add the CloudWatch destination to an existing trail, the following updates only that trail's CloudWatch destination:

```sh
aws cloudtrail update-trail --region us-east-1 --name "$TRAIL_NAME" --cloud-watch-logs-log-group-arn arn:aws:logs:us-east-1:149290600858:log-group:/beerpassport/production/cloudtrail --cloud-watch-logs-role-arn arn:aws:iam::149290600858:role/BeerPassportCloudTrailLogs --profile beerpassport-admin
```

Do not run any of these commands as part of application deployment.

## Application log fields

Both API containers write newline-delimited JSON to stdout/stderr. Request records contain a generated request ID, method, Express route template (not the raw URL), status, duration, and service/event names. Application and Prisma warn/error records contain the request ID where available and the Prisma client role. The logger does not record bodies, headers, query strings, SQL statements, API keys, or environment values. Prisma query logging stays disabled. Docker uses non-blocking delivery with a 4 MiB buffer so a transient CloudWatch interruption does not block request handling.

App server stream names are `beerpassport-server/<full container ID>`, using Docker Engine's [logging tag option](https://docs.docker.com/engine/logging/drivers/awslogs/#tag). The admin API uses the `beerpassport-admin-api` prefix. SSM stream names follow `CommandID/InstanceID/PluginID/stdout` and `CommandID/InstanceID/PluginID/stderr`; a stream is created only when that stream has output. The AWS SSM output is uploaded periodically, so it can lag the command by up to the service's upload interval.

If the candidate app fails deployment, the server deploy helper reports its Docker state, exit code, OOM status, restart count, and recognized startup markers to the release command's stderr before removing the candidate. If Docker cannot read the log cache, the helper reports the available state and that the logs were unavailable. Use the SSM invocation result or its CloudWatch stderr stream for these diagnostics.

## Verification after approved setup/deployment

Check group retention and recent streams:

```sh
aws logs describe-log-groups --region us-east-1 --log-group-name-prefix /beerpassport/production/ --query 'logGroups[].{name:logGroupName,retention:retentionInDays}' --output table --profile beerpassport-admin
aws logs describe-log-streams --region us-east-1 --log-group-name /beerpassport/production/admin-api --order-by LastEventTime --descending --limit 5 --profile beerpassport-admin
aws logs describe-log-streams --region us-east-1 --log-group-name /beerpassport/production/server --order-by LastEventTime --descending --limit 5 --profile beerpassport-admin
aws logs describe-log-streams --region us-east-1 --log-group-name /beerpassport/production/ssm-command-output --order-by LastEventTime --descending --limit 5 --profile beerpassport-admin
aws logs describe-log-streams --region us-east-1 --log-group-name /beerpassport/production/cloudtrail --order-by LastEventTime --descending --limit 5 --profile beerpassport-admin
aws cloudtrail get-trail-status --region us-east-1 --name beerpassport-production --profile beerpassport-admin
```

Confirm a test command's CloudWatch output by using the exact SSM command ID from the release run and finding its `stdout`/`stderr` streams. Confirm its matching CloudTrail `SendCommand` event in the audit group. Do not expose secret values or dump unrelated production log contents during verification.

## CloudWatch Logs Insights queries

Select the named log group(s) and set a time window before running each query.

### API requests and failures

```text
fields @timestamp, service, event, requestId, method, route, statusCode, durationMs
| filter event = "http_request"
| sort @timestamp desc
| limit 200
```

```text
fields @timestamp, service, requestId, method, route, statusCode, durationMs, error.type, error.message
| filter level = "error" or event = "application_error"
| sort @timestamp desc
| limit 200
```

### Database client warnings and errors

```text
fields @timestamp, service, clientRole, target, message
| filter event = "database_client_event"
| sort @timestamp desc
| limit 200
```

### SSM command starts recorded by CloudTrail

```text
fields @timestamp, eventSource, eventName, userIdentity.arn,
       requestParameters.documentName, requestParameters.instanceIds,
       responseElements.command.commandId, errorCode, errorMessage
| filter eventSource = "ssm.amazonaws.com" and eventName = "SendCommand"
| sort @timestamp desc
| limit 100
```

Use `responseElements.command.commandId` to correlate the audited invocation with the SSM output stream whose name begins with that command ID. CloudTrail records the caller, target, document, and request result; the SSM group contains the command's stdout/stderr.

## Operational limits

- An app log stream appearing proves container delivery only; it does not prove the public route or database health. Verify health separately using the release runbook.
- Missing SSM streams can mean the command produced no output or output delivery failed. Compare the command invocation status and managed-node CloudWatch Logs permissions before retrying a release.
- CloudTrail delivery is asynchronous. Verify `get-trail-status` and allow delivery time before concluding that an event is absent.
- AWS policy or CloudTrail changes are production changes. Review the exact resources and current state, then obtain the CTO's explicit `y` before applying them.
