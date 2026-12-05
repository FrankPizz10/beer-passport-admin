#!/usr/bin/env python3
"""Contract check for explicit SSM CloudWatch output in deploy workflows."""
from pathlib import Path
import json

ROOT = Path(__file__).resolve().parents[1]
EXPECTED = "--cloud-watch-output-config '{\"CloudWatchLogGroupName\":\"/beerpassport/production/ssm-command-output\",\"CloudWatchOutputEnabled\":true}'"
WORKFLOWS = [
    ROOT / ".github/workflows/ci.yml",
    ROOT / ".github/workflows/coordinated-release.yml",
    ROOT / "docs/ci-cd/workflows/ci.yml",
]

for path in WORKFLOWS:
    contents = path.read_text(encoding="utf-8")
    send_lines = [line for line in contents.splitlines() if "aws ssm send-command" in line]
    if not send_lines:
        raise SystemExit(f"FAIL: no SSM send-command call found in {path.relative_to(ROOT)}")
    for line in send_lines:
        if EXPECTED not in line:
            raise SystemExit(
                f"FAIL: SSM send-command in {path.relative_to(ROOT)} does not enable the reviewed CloudWatch output group"
            )
    print(f"PASS: {path.relative_to(ROOT)} sends every SSM command output to the explicit CloudWatch group")

host_policy = json.loads((ROOT / "docs/ci-cd/beerpassport-cloudwatch-host-policy.example.json").read_text())
host_actions = {
    action
    for statement in host_policy["Statement"]
    for action in (statement["Action"] if isinstance(statement["Action"], list) else [statement["Action"]])
}
if "logs:*" in host_actions or "logs:CreateLogGroup" not in host_actions:
    raise SystemExit("FAIL: host policy must grant explicit CloudWatch actions only")
group_statement = next(
    statement for statement in host_policy["Statement"] if statement["Sid"] == "ManageOnlyBeerPassportProductionGroups"
)
expected_group_arns = {
    "arn:aws:logs:us-east-1:149290600858:log-group:/beerpassport/production/server",
    "arn:aws:logs:us-east-1:149290600858:log-group:/beerpassport/production/admin-api",
    "arn:aws:logs:us-east-1:149290600858:log-group:/beerpassport/production/ssm-command-output",
}
if set(group_statement["Action"]) != {"logs:CreateLogGroup", "logs:DescribeLogStreams"}:
    raise SystemExit("FAIL: group-level permissions must use a separate statement")
if set(group_statement["Resource"]) != expected_group_arns:
    raise SystemExit("FAIL: group-level permissions must use exact production group ARNs")
stream_statement = next(
    statement for statement in host_policy["Statement"] if statement["Sid"] == "PublishToBeerPassportProductionStreams"
)
expected_stream_arns = {f"{arn}:*" for arn in expected_group_arns}
if set(stream_statement["Action"]) != {"logs:CreateLogStream", "logs:PutLogEvents"}:
    raise SystemExit("FAIL: stream-level permissions must use a separate statement")
if set(stream_statement["Resource"]) != expected_stream_arns:
    raise SystemExit("FAIL: stream-level permissions must be limited to streams in the three production groups")
describe_groups = next(statement for statement in host_policy["Statement"] if statement["Sid"] == "DescribeLogGroupsForRunCommand")
if describe_groups["Resource"] != "*" or describe_groups["Action"] != "logs:DescribeLogGroups":
    raise SystemExit("FAIL: only DescribeLogGroups may use a wildcard resource")
for filename in ("cloudtrail-cloudwatch-trust-policy.example.json", "cloudtrail-cloudwatch-logs-policy.example.json"):
    json.loads((ROOT / "docs/ci-cd" / filename).read_text())
print("PASS: host and CloudTrail IAM examples are valid JSON and resource-scoped")

analytics = (ROOT / "server/src/routes/analytics.ts").read_text(encoding="utf-8")
if "console.error" in analytics or analytics.count("logCaughtError(e, String(res.locals.requestId || 'unknown'))") != 3:
    raise SystemExit("FAIL: analytics route errors must use the sanitized request-aware logger")
deploy = (ROOT / "scripts/deploy-api.sh").read_text(encoding="utf-8")
if 'console.error("Database readiness query failed")' not in deploy or "console.error(e.message)" in deploy:
    raise SystemExit("FAIL: API database smoke check must not expose raw Prisma error details")
print("PASS: analytics errors and deployment database failures use privacy-safe logging")
