# PostgreSQL backup and restore runbook

This runbook adds a logical database recovery layer to the existing Lightsail host snapshots. It does not change the current API deploy or migration method.

## Recovery targets

- **Retention:** one daily pg_dump for 30 days and one monthly recovery point for 365 days.
- **Encryption:** S3 SSE-S3 at rest, TLS in transit, S3 Block Public Access, bucket-owner enforced ownership, and versioning. This uses AWS-managed S3 keys without a separate KMS key or monthly key fee.
- **RPO:** daily backups alone provide at best about 24 hours. Before BeerPassport is live, add continuous PostgreSQL WAL archiving and verify a point-in-time restore to meet the agreed **15-minute RPO**.
- **RTO:** the **4-hour target** is not demonstrated until a replacement-host restore drill completes within that time.
- **Restore drills:** monthly, into a disposable PostgreSQL container or isolated replacement host. Never restore over production during a drill.
- **Alerts:** CloudWatch alarms when the daily success metric is missing; an SNS email subscription must be confirmed.

The existing Lightsail daily automatic snapshots (currently seven-day retention) remain the quick host recovery layer. A logical S3 backup remains available if the host or its attached storage is lost. Neither layer is independent of AWS account control; no separate account or region is part of this plan.

## Cost approach

The backup bucket stays in us-east-1 with S3 Standard storage, no cross-region transfer, no KMS key, and only 30 daily plus 12 monthly full dump objects. AWS publishes S3 Standard rates by region and storage tier; the US East published starting tier is about **$0.023 per GB-month**. One CloudWatch standard alarm is about **$0.10/month** in US East. At the target retention, a rough ceiling is 42 times the compressed dump size in GB-months (before lifecycle expiry timing and version cleanup), plus small request and notification charges. Measure actual compressed dump size and the bill after the first month; revisit the tier only if those measurements justify the restore delays and retrieval fees.

The AWS CLI runs from AWS's official ECR Public image, pinned to version 2.39.6; the host does not need an AWS CLI package. Root reads the SSM Agent's existing temporary credentials from /root/.aws/credentials, mounted read-only into that container. The backup identity writes only the two backup prefixes and publishes one named CloudWatch metric.

## Initial rollout

Run from an operator workstation with the beerpassport-admin AWS profile. The stack creates the private S3 bucket, lifecycle rules, alarm/SNS topic, a write-only inline policy on the existing SSM managed-node role, and a fixed SSM command document. The schedule defaults **off**.

1. Merge and review this PR. Verify the account, region, intended bucket name, online node ID, managed-node role, PostgreSQL container name, and PostgreSQL major version. Do not assume attached-disk snapshot coverage without verifying it.
2. Check that the chosen globally unique bucket name is unused, then deploy the stack with scheduling disabled:

   ~~~sh
   ALERT_EMAIL="$(aws organizations describe-account --account-id 149290600858 --profile beerpassport-admin --query 'Account.Email' --output text)"
   aws cloudformation deploy \
     --template-file docs/ci-cd/database-backup-stack.yaml \
     --stack-name beerpassport-db-backups \
     --capabilities CAPABILITY_IAM \
     --region us-east-1 \
     --profile beerpassport-admin \
     --parameter-overrides \
       BackupBucketName=beerpassport-db-backups-149290600858-us-east-1 \
       ManagedNodeId=mi-0147f678dbd16e53e \
       ManagedNodeRoleName=beerpassport-admin-ssm-node \
       AlertEmail="$ALERT_EMAIL" \
       EnableDailySchedule=false
   ~~~

   CloudFormation adds only s3:PutObject, multipart-abort/list-parts on daily/* and monthly/*, and cloudwatch:PutMetricData constrained to BeerPassport/Backups on the existing node role. The role gets no bucket listing or backup-reading permission.

3. Confirm the SNS subscription from the alert inbox. Until it is confirmed, the alarm cannot deliver email.
4. Install scripts/backup-postgres.sh as /opt/beerpassport-admin/backup-postgres.sh, root:root, mode 0755. Create /etc/beerpassport/backup.env, root:root, mode 0600, containing the bucket name and any non-default container/database settings, for example:

   ~~~sh
   BP_BACKUP_BUCKET=beerpassport-db-backups-149290600858-us-east-1
   BP_BACKUP_DB_CONTAINER=beerpassport-postgres-1
   BP_BACKUP_DB_NAME=beerpassport
   BP_BACKUP_DB_USER=postgres
   ~~~

   This file contains configuration only, no credentials. The install command is a reviewed server change and must be run through the authorized operator path. Verify the script and config ownership/modes before executing.
5. Pull the pinned AWS CLI image, then run the backup script once manually. Confirm a new daily/ object in S3 and a BackupSuccess metric in BeerPassport/Backups. The upload streams pg_dump directly to S3 and requests SHA-256 transfer checksums and SSE-S3. It does not write a dump file or database password to the host.
6. Perform a restore drill before enabling the schedule. Use a disposable database with network disabled and the same PostgreSQL major version as production. Compare restored table and migration-ledger counts with sanitized source counts; confirm key constraints and one representative query. Record elapsed time and delete the disposable container and volume.
7. Re-run aws cloudformation deploy with the same parameters and EnableDailySchedule=true. This creates a daily SSM association at 06:15 UTC. Verify the association's first execution and the email alarm's OK state. Existing application deployment commands are unchanged.

## Restore procedure

For a lost or corrupted production database, first stop application writes and preserve the affected disk for investigation. Build a replacement host in the same region, restore the PostgreSQL container using the exact production major version, then restore the newest valid daily backup (or monthly backup if needed) from S3. Do not rerun API migrations until the restored migration ledger has been inspected. Start the API only after database integrity checks and a release decision.

The host role intentionally cannot read or delete backups. An operator using the approved AWS administrator profile retrieves the selected object and streams it into an isolated restore container; avoid saving a plaintext dump to disk. Keep the restore operator and the application host as separate access paths.

## WAL archiving and readiness gate

This PR establishes daily recovery; it does **not** meet the agreed 15-minute RPO. Before launch, implement continuous WAL archiving into a separate S3 prefix with a database-safe tool such as pgBackRest or WAL-G, a retention policy coordinated with full backups, a write-only host role policy for that prefix, and a tested point-in-time restore. The PostgreSQL container version, configuration mount, WAL generation rate, and disk budget must be confirmed before selecting the tool and settings.

Keep database dump archives and WAL segments distinct. Monitor archive lag and disk headroom, alert on a missed WAL upload, and document the PITR recovery point. Run a timed replacement-host restore at least monthly. Do not declare the targets achieved until the 15-minute restore point and four-hour recovery have both been measured successfully.

## Open operational evidence

Before relaunch, record:

- Actual compressed dump size, 30/365-day S3 retention, monthly bill, and current snapshot coverage for both Lightsail disks.
- The production PostgreSQL major/minor version, container configuration, and WAL volume at normal and peak activity.
- A successful isolated dump restore, then a successful point-in-time WAL restore with a measured recovery point.
- The elapsed replacement-host restore time and the last successful drill date.
- Confirmed CloudWatch/SNS delivery and the owner for reviewing backup and storage spend.
