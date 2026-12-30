import React, { useEffect, useRef, useState } from "react";
import {
  ArtworkAsset,
  ArtworkAssignment,
  ArtworkVersionDetail,
  getArtworkAssignment,
  getCurrentArtworkAssignment,
  publishArtworkAssignment,
} from "../api/artwork";
import {
  AssignmentDetail,
  PublishedAssignment,
  assignmentLookupTarget,
  assignmentTarget,
} from "../api/artworkAssignments";
import { ApiError } from "../api/client";

type Phase = "idle" | "loading" | "ready" | "publishing" | "inspecting" | "blocked" | "reviewAgain";
interface Comparison {
  draft: AssignmentDetail;
  current: PublishedAssignment | null;
}

function PlacementDisplay({ placement }: { placement: unknown }) {
  return (
    <p>
      Placement ·{" "}
      {placement == null || JSON.stringify(placement) === "{}"
        ? "Slot default"
        : JSON.stringify(placement)}
    </p>
  );
}

// Render only in the owner view. The server independently authorizes every mutation.
export function ArtworkPublication({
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
  const [selected, setSelected] = useState<ArtworkAssignment | null>(null);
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

  const drafts = items.filter((a) => a.status === "draft");
  const eligible =
    asset.status === "approved" && ["approved", "superseded"].includes(version.status);

  async function loadComparison(item: ArtworkAssignment): Promise<Comparison> {
    const draft = await getArtworkAssignment(item.id);
    if (
      !draft ||
      draft.id !== item.id ||
      draft.asset_id !== asset.id ||
      draft.version_id !== version.id ||
      draft.role !== asset.role
    ) {
      throw new Error("Assignment identity could not be verified.");
    }
    const target = assignmentLookupTarget(draft);
    const current = await getCurrentArtworkAssignment(target, draft.role);
    return { draft, current };
  }

  async function review(item: ArtworkAssignment) {
    if (active.current) return;
    active.current = true;
    setSelected(item);
    setComparison(null);
    setNotice("");
    setPhase("loading");
    try {
      const result = await loadComparison(item);
      if (!mounted.current) return;
      if (result.draft.status !== "draft") {
        await refresh();
        if (!mounted.current) return;
        setNotice("This assignment is no longer a draft.");
        setSelected(null);
        setPhase("idle");
      } else {
        setComparison(result);
        setPhase("ready");
      }
    } catch {
      if (mounted.current) {
        setNotice("Could not verify the current published pin. Publication is disabled.");
        setPhase("blocked");
      }
    } finally {
      active.current = false;
    }
  }

  // After a mutation, keep confirmation locked until both authoritative reads
  // and the page refresh succeed. A fresh review is always a separate action.
  async function inspect(item: ArtworkAssignment, message: string) {
    setComparison(null);
    setPhase("inspecting");
    setNotice(message);
    try {
      const result = await loadComparison(item);
      await refresh();
      if (!mounted.current) return;
      if (accepted.current && result.draft.status === "draft") {
        throw new Error("Publication state has not been verified.");
      }
      setNeedsInspection(false);
      accepted.current = false;
      if (result.draft.status !== "draft") {
        setNotice(
          `${message} Assignment #${item.id} is now ${result.draft.status}. State and history refreshed.`,
        );
        setSelected(null);
        setPhase("idle");
      } else {
        setComparison(result);
        setNotice(
          `${message} State and history refreshed. Review the updated pin before confirming.`,
        );
        setPhase("reviewAgain");
      }
    } catch {
      if (mounted.current) {
        setNotice(`${message} Could not verify current state. Inspect state before continuing.`);
        setPhase("blocked");
      }
    }
  }

  async function publish() {
    if (
      active.current ||
      phase !== "ready" ||
      !comparison ||
      !selected ||
      !eligible ||
      comparison.draft.status !== "draft"
    )
      return;
    active.current = true;
    setNeedsInspection(true);
    accepted.current = false;
    setPhase("publishing");
    try {
      await publishArtworkAssignment(comparison.draft.id, comparison.current?.id ?? null);
      accepted.current = true;
      if (!mounted.current) return;
      await inspect(selected, "Publication accepted.");
    } catch (e) {
      if (!mounted.current) return;
      await inspect(
        selected,
        e instanceof ApiError && e.status === 409
          ? "Publication conflicted with a state change."
          : "Publication could not be confirmed.",
      );
    } finally {
      active.current = false;
    }
  }

  async function retryInspection() {
    if (!selected || active.current) return;
    active.current = true;
    try {
      await inspect(selected, "State inspection requested.");
    } finally {
      active.current = false;
    }
  }

  function cancel() {
    if (active.current) return;
    setSelected(null);
    setComparison(null);
    setPhase("idle");
    setNotice("");
  }

  if (!drafts.length && phase === "idle" && !notice) return null;
  return (
    <section aria-label="Artwork publication">
      <h3>Publication</h3>
      {phase === "idle" &&
        drafts.map((draft) => (
          <button
            key={draft.id}
            type="button"
            disabled={!eligible}
            onClick={() => void review(draft)}
          >
            Review publication for assignment #{draft.id}
          </button>
        ))}
      {!eligible && drafts.length > 0 && <p>Approve the asset and version before publishing.</p>}
      {notice && <p role="status">{notice}</p>}
      {(phase === "loading" || phase === "publishing" || phase === "inspecting") && (
        <p role="status">
          {phase === "publishing" ? "Publishing…" : "Checking authoritative state…"}
        </p>
      )}
      {comparison && (phase === "ready" || phase === "reviewAgain") && (
        <section aria-label="Publication confirmation">
          <h4>Publication confirmation</h4>
          <p>
            {assignmentTarget(comparison.draft)} · Role {comparison.draft.role}
          </p>
          <h5>Current published pin</h5>
          {comparison.current ? (
            <>
              <p>
                {comparison.current.assetTitle} · Version {comparison.current.versionNumber} ·
                Assignment #{comparison.current.id}
              </p>
              <PlacementDisplay placement={comparison.current.placement} />
            </>
          ) : (
            <p>The server confirmed there is no current published pin.</p>
          )}
          <h5>Proposed pin</h5>
          <p>
            {asset.title} · Version {version.version_number} · Assignment #{comparison.draft.id}
          </p>
          <PlacementDisplay placement={comparison.draft.placement} />
          {phase === "reviewAgain" ? (
            <button type="button" onClick={() => setPhase("ready")}>
              Review updated publication
            </button>
          ) : (
            <button type="button" disabled={!eligible} onClick={() => void publish()}>
              Confirm publication
            </button>
          )}
          <button type="button" onClick={cancel}>
            Cancel
          </button>
        </section>
      )}
      {phase === "blocked" && selected && (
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
