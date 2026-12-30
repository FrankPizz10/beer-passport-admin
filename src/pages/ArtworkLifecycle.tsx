import React, { useRef, useState } from "react";
import {
  ArtworkAssetDetail,
  ArtworkVersionDetail,
  changeArtworkAsset,
  changeArtworkVersion,
} from "../api/artwork";
import { ApiError } from "../api/client";

type Action = "approve" | "retire-version" | "restore-version" | "retire-asset" | "restore-asset";

const labels: Record<Action, string> = {
  approve: "Approve version",
  "retire-version": "Retire version",
  "restore-version": "Restore version",
  "retire-asset": "Retire asset",
  "restore-asset": "Restore asset",
};

const consequences: Record<Action, string> = {
  approve:
    "Approval makes this version approved and supersedes the current approved version, if any. It does not publish or change existing assignments.",
  "retire-version":
    "Retirement blocks new uses of this version. Historical references and existing published pins remain unchanged.",
  "restore-version":
    "The server verifies this version before restoring it. A current approval is preserved, and the restored version may become superseded. Existing published pins remain unchanged.",
  "retire-asset":
    "Retirement blocks new uses of this asset and its versions. Historical references and existing published pins remain unchanged.",
  "restore-asset":
    "The server verifies the selected historical version before restoring the asset. Existing version approvals and published pins remain unchanged.",
};

function target(a: ArtworkAssetDetail["assignments"][number]): string {
  const targets = [
    ["Beer", a.beer_id],
    ["Style", a.style_id],
    ["Category", a.category_id],
    ["Brewery", a.brewery_id],
    ["Collection", a.collection_id],
    ["Avatar", a.avatar_id],
    ["Global", a.global_slot],
  ];
  const match = targets.find(([, id]) => id !== null && id !== undefined);
  return match ? `${match[0]} ${match[1]}` : "Target not recorded";
}

function failureMessage(error: unknown): string {
  if (error instanceof ApiError) {
    switch (error.status) {
      case 401:
      case 403:
        return "Access denied. Owner access is required for lifecycle changes.";
      case 409:
        return "The artwork state changed or verification is busy. Review the refreshed state before confirming again.";
      case 422:
        return "The transition or integrity verification failed. Review the refreshed state before confirming again.";
      case 429:
      case 503:
        return "Artwork service or storage is unavailable. The request may still be running. Review the refreshed state before trying again.";
    }
    if (error.status < 500)
      return "The request was rejected. Review the refreshed state before confirming again.";
  }
  return "The outcome is uncertain and the request may still be running. Review the refreshed state before trying again.";
}

export function ArtworkLifecycle({
  asset,
  version,
  refresh,
}: {
  asset: ArtworkAssetDetail;
  version?: ArtworkVersionDetail;
  refresh: () => Promise<void>;
}) {
  const [action, setAction] = useState<Action | null>(null);
  const [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false);
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const [notice, setNotice] = useState("");
  const inFlight = useRef(false);
  const eligible = asset.versions.filter((v) => ["approved", "superseded"].includes(v.status));
  const actions: Action[] = [];
  if (
    version &&
    ["draft", "approved"].includes(asset.status) &&
    version.status === "draft" &&
    version.policy
  )
    actions.push("approve");
  if (version && asset.status === "approved" && ["approved", "superseded"].includes(version.status))
    actions.push("retire-version");
  if (version && asset.status === "approved" && version.status === "retired")
    actions.push("restore-version");
  if (asset.status === "approved") actions.push("retire-asset");
  if (asset.status === "retired" && eligible.length) actions.push("restore-asset");

  async function reloadState() {
    if (inFlight.current) return false;
    inFlight.current = true;
    setBusy(true);
    try {
      await refresh();
      setNeedsRefresh(false);
      return true;
    } catch {
      setNeedsRefresh(true);
      setNotice(
        (previous) => previous + " Could not reload artwork. Reload state before another action.",
      );
      return false;
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  async function confirm() {
    if (
      !action ||
      busy ||
      needsRefresh ||
      inFlight.current ||
      (action === "restore-asset" && !selected)
    )
      return;
    inFlight.current = true;
    const current = action;
    setBusy(true);
    setNeedsRefresh(true);
    setAction(null);
    try {
      if (current === "approve" || current === "retire-version" || current === "restore-version") {
        if (!version) throw new Error("Version unavailable.");
        await changeArtworkVersion(
          version.id,
          current === "approve" ? "approve" : current === "retire-version" ? "retire" : "restore",
        );
      } else if (current === "retire-asset") {
        await changeArtworkAsset(asset.id, "retire");
      } else {
        await changeArtworkAsset(asset.id, "restore", Number(selected));
      }
      setNotice("Lifecycle action completed.");
    } catch (error) {
      setNotice(failureMessage(error));
    }
    setSelected("");
    inFlight.current = false;
    await reloadState();
  }

  return (
    <section aria-label="Artwork lifecycle controls">
      <h2>Lifecycle management</h2>
      {notice && <p role="status">{notice}</p>}
      {needsRefresh && !busy && (
        <button type="button" onClick={() => void reloadState()}>
          Reload state
        </button>
      )}
      {!actions.length && <p>No lifecycle actions available in the current state.</p>}
      {actions.map((item) => (
        <button
          key={item}
          type="button"
          disabled={busy || needsRefresh || !!action}
          onClick={() => {
            setNotice("");
            setSelected("");
            setAction(item);
          }}
        >
          {labels[item]}
        </button>
      ))}
      {action && (
        <section aria-label="Confirm lifecycle action">
          <h3>Confirm: {labels[action]}</h3>
          <p>{consequences[action]}</p>
          <p>
            Asset #{asset.id} · {asset.status}
            {version && ` · Version ${version.version_number} (#${version.id}) · ${version.status}`}
          </p>
          <h4>Affected versions</h4>
          <ul>
            {asset.versions
              .filter((v) =>
                action === "approve"
                  ? v.id === version?.id || v.status === "approved"
                  : action === "retire-version" || action === "restore-version"
                    ? v.id === version?.id ||
                      (action === "restore-version" && v.status === "approved")
                    : true,
              )
              .map((v) => (
                <li key={v.id}>
                  Version {v.version_number} (#{v.id}) · {v.status}
                </li>
              ))}
          </ul>
          <h4>Existing assignments</h4>
          <p>Published pins remain unchanged.</p>
          {asset.assignments.length ? (
            <ul>
              {asset.assignments.map((a) => (
                <li key={a.id}>
                  Assignment #{a.id} · {target(a)} · version #{a.version_id} · {a.role} · {a.status}
                </li>
              ))}
            </ul>
          ) : (
            <p>No assignments recorded.</p>
          )}
          {action === "restore-asset" && (
            <label>
              Historical version
              <select value={selected} onChange={(e) => setSelected(e.target.value)}>
                <option value="">Select an eligible version</option>
                {eligible.map((v) => (
                  <option key={v.id} value={v.id}>
                    Version {v.version_number} (#{v.id}) · {v.status}
                  </option>
                ))}
              </select>
            </label>
          )}
          <button
            type="button"
            disabled={busy || (action === "restore-asset" && !selected)}
            onClick={() => void confirm()}
          >
            Confirm {labels[action].toLowerCase()}
          </button>
          <button type="button" disabled={busy} onClick={() => setAction(null)}>
            Cancel
          </button>
        </section>
      )}
    </section>
  );
}
