import React, { useEffect, useRef, useState } from "react";
import {
  ArtworkAsset,
  ArtworkAssignment,
  ArtworkVersionDetail,
  changeArtworkAssignment,
  getArtworkAssignment,
  getCurrentArtworkAssignment,
} from "../api/artwork";
import {
  AssignmentDetail,
  PublishedAssignment,
  assignmentLookupTarget,
  assignmentTarget,
} from "../api/artworkAssignments";
import { ApiError } from "../api/client";

type Action = "withdraw" | "rollback";
type Phase = "idle" | "loading" | "ready" | "mutating" | "inspecting" | "blocked" | "reviewAgain";
type Selection = { item: ArtworkAssignment; action: Action };
type Comparison = { assignment: AssignmentDetail; current: PublishedAssignment | null };

function failureMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 409) return "The assignment or current publication changed.";
    if (error.status === 422) return "The server rejected the state or integrity verification.";
    if (error.status === 401 || error.status === 403) return "Owner access is required.";
    if (error.status < 500 && error.status !== 429) return "The server rejected the action.";
  }
  return "The outcome is uncertain. The request may still be running.";
}

// Owner-only controls. Eligibility and integrity are checked again by the server.
export function ArtworkAssignmentActions({
  items,
  asset,
  version,
  refresh,
}: {
  items: ArtworkAssignment[];
  asset: ArtworkAsset;
  version: ArtworkVersionDetail;
  refresh: () => Promise<void>;
}) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [selection, setSelection] = useState<Selection | null>(null);
  const [comparison, setComparison] = useState<Comparison | null>(null);
  const [notice, setNotice] = useState("");
  const [needsInspection, setNeedsInspection] = useState(false);
  const active = useRef(false);
  const accepted = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const eligible =
    asset.status === "approved" && ["approved", "superseded"].includes(version.status);
  const candidates = items.filter(
    (item) => item.status === "published" || (item.status === "retired" && eligible),
  );

  async function load(selected: Selection): Promise<Comparison> {
    const assignment = await getArtworkAssignment(selected.item.id);
    if (
      !assignment ||
      assignment.id !== selected.item.id ||
      assignment.asset_id !== asset.id ||
      assignment.version_id !== version.id ||
      assignment.role !== asset.role
    ) {
      throw new Error("Assignment identity could not be verified.");
    }
    const target = assignmentLookupTarget(assignment);
    const current = await getCurrentArtworkAssignment(target, assignment.role);
    return { assignment, current };
  }

  function canConfirm(selected: Selection, result: Comparison): boolean {
    return selected.action === "withdraw"
      ? result.assignment.status === "published" &&
          result.current?.id === result.assignment.id &&
          result.current.assetId === result.assignment.asset_id &&
          result.current.versionId === result.assignment.version_id
      : result.assignment.status === "retired" &&
          eligible &&
          result.current?.id !== result.assignment.id;
  }

  async function review(selected: Selection) {
    if (active.current) return;
    active.current = true;
    setSelection(selected);
    setComparison(null);
    setNotice("");
    setPhase("loading");
    try {
      const result = await load(selected);
      if (!mounted.current) return;
      if (!canConfirm(selected, result)) {
        await refresh();
        if (!mounted.current) return;
        setNotice("This assignment is no longer available for this action.");
        setSelection(null);
        setPhase("idle");
      } else {
        setComparison(result);
        setPhase("ready");
      }
    } catch {
      if (mounted.current) {
        setNotice(
          "Could not verify the assignment and current published pin. Confirmation is disabled.",
        );
        setPhase("blocked");
      }
    } finally {
      active.current = false;
    }
  }

  // Refresh both authoritative reads and the page after every mutation.
  async function inspect(selected: Selection, message: string) {
    setComparison(null);
    setPhase("inspecting");
    setNotice(message);
    try {
      const [result] = await Promise.all([load(selected), refresh()]);
      if (!mounted.current) return;
      if (accepted.current && canConfirm(selected, result)) {
        throw new Error("The accepted action has not been verified.");
      }
      accepted.current = false;
      setNeedsInspection(false);
      if (!canConfirm(selected, result)) {
        setNotice(
          `${message} Assignment #${selected.item.id} is now ${result.assignment.status}. State and history refreshed.`,
        );
        setSelection(null);
        setPhase("idle");
      } else {
        setComparison(result);
        setNotice(`${message} State and history refreshed. Review before confirming again.`);
        setPhase("reviewAgain");
      }
    } catch {
      if (mounted.current) {
        setNotice(`${message} Could not verify current state. Inspect state before continuing.`);
        setPhase("blocked");
      }
    }
  }

  async function confirm() {
    if (
      active.current ||
      phase !== "ready" ||
      !selection ||
      !comparison ||
      !canConfirm(selection, comparison)
    )
      return;
    active.current = true;
    setNeedsInspection(true);
    accepted.current = false;
    setPhase("mutating");
    try {
      await changeArtworkAssignment(
        selection.item.id,
        selection.action,
        selection.action === "rollback" ? (comparison.current?.id ?? null) : undefined,
      );
      accepted.current = true;
      if (mounted.current) await inspect(selection, "Action accepted.");
    } catch (error) {
      if (mounted.current) await inspect(selection, failureMessage(error));
    } finally {
      active.current = false;
    }
  }

  async function retryInspection() {
    if (!selection || active.current) return;
    if (!needsInspection) {
      await review(selection);
      return;
    }
    active.current = true;
    try {
      await inspect(selection, "State inspection requested.");
    } finally {
      active.current = false;
    }
  }

  function cancel() {
    if (active.current || needsInspection) return;
    setSelection(null);
    setComparison(null);
    setPhase("idle");
    setNotice("");
  }

  if (!candidates.length && phase === "idle" && !notice) return null;
  return (
    <section aria-label="Artwork withdrawal and rollback">
      <h3>Withdrawal and rollback</h3>
      {phase === "idle" &&
        candidates.map((item) => {
          const action = item.status === "published" ? "withdraw" : "rollback";
          return (
            <button type="button" key={item.id} onClick={() => void review({ item, action })}>
              Review {action} for assignment #{item.id}
            </button>
          );
        })}
      {notice && <p role="status">{notice}</p>}
      {["loading", "mutating", "inspecting"].includes(phase) && (
        <p role="status">Checking artwork state…</p>
      )}
      {comparison && selection && (phase === "ready" || phase === "reviewAgain") && (
        <section aria-label="Assignment action confirmation">
          <h4>{selection.action === "withdraw" ? "Withdrawal" : "Rollback"} confirmation</h4>
          <p>
            {assignmentTarget(comparison.assignment)} · Role {comparison.assignment.role}
          </p>
          <h5>Current published pin</h5>
          {comparison.current ? (
            <>
              <p>
                {comparison.current.assetTitle} · Version {comparison.current.versionNumber} ·
                Assignment #{comparison.current.id}
              </p>
              <p>Placement · {JSON.stringify(comparison.current.placement ?? {})}</p>
            </>
          ) : (
            <p>The server confirmed there is no current published pin.</p>
          )}
          <h5>{selection.action === "rollback" ? "Historical proposed pin" : "Pin to withdraw"}</h5>
          <p>
            {asset.title} · Version {version.version_number} · Assignment #
            {comparison.assignment.id}
          </p>
          <p>Placement · {JSON.stringify(comparison.assignment.placement ?? {})}</p>
          <p>
            {selection.action === "withdraw"
              ? "Withdrawal removes this published pin from delivery. Historical references and saved avatar selections are preserved."
              : "Rollback republishes this historical assignment and retires the current pin, if present. The historical record is preserved."}
          </p>
          {phase === "reviewAgain" ? (
            <button type="button" onClick={() => setPhase("ready")}>
              Review updated {selection.action}
            </button>
          ) : (
            <button
              type="button"
              disabled={!canConfirm(selection, comparison)}
              onClick={() => void confirm()}
            >
              Confirm {selection.action}
            </button>
          )}
          <button type="button" onClick={cancel}>
            Cancel
          </button>
        </section>
      )}
      {phase === "blocked" && selection && (
        <>
          <button type="button" onClick={() => void retryInspection()}>
            Inspect state
          </button>
          {!needsInspection && (
            <button type="button" onClick={cancel}>
              Close review
            </button>
          )}
        </>
      )}
    </section>
  );
}
