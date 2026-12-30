import React, { useRef, useState } from "react";
import {
  ArtworkAssignment,
  ArtworkAsset,
  ArtworkVersionDetail,
  createArtworkAssignment,
  getArtworkAssignment,
} from "../api/artwork";
import {
  ArtworkTarget,
  AssignmentDetail,
  CatalogTarget,
  Placement,
  PlacementFields,
  emptyPlacementFields,
  placementForRole,
  TargetType,
  assignmentTarget,
  avatarIds,
  globalRoles,
  searchArtworkTargets,
  supportsTarget,
  targetTypes,
  validTarget,
} from "../api/artworkAssignments";
import { ApiError } from "../api/client";
import { ArtworkCompositionPreview } from "./ArtworkCompositionPreview";

function targetLabel(type: TargetType) {
  return type[0].toUpperCase() + type.slice(1);
}

export function AssignmentHistory({ items }: { items: ArtworkAssignment[] }) {
  const [selected, setSelected] = useState<AssignmentDetail | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const request = useRef(0);
  async function inspect(id: number) {
    const generation = ++request.current;
    setBusy(true);
    setError("");
    setSelected(null);
    try {
      const result = await getArtworkAssignment(id);
      if (generation === request.current) setSelected(result);
    } catch (e) {
      if (generation === request.current)
        setError(e instanceof Error ? e.message : "Could not load assignment history.");
    } finally {
      if (generation === request.current) setBusy(false);
    }
  }
  return (
    <section aria-label="Assignment history">
      <h3>Assignment history</h3>
      {items.map((a) => (
        <p key={a.id}>
          <button type="button" onClick={() => void inspect(a.id)}>
            Inspect assignment #{a.id}
          </button>{" "}
          {assignmentTarget(a)} · {a.role} · version #{a.version_id} · {a.status}
        </p>
      ))}
      {busy && <p role="status">Loading assignment history…</p>}
      {error && <p role="alert">{error}</p>}
      {selected && (
        <section aria-label="Selected assignment events">
          <h4>Assignment #{selected.id} events</h4>
          {selected.events.length ? (
            <ol>
              {selected.events.map((event) => (
                <li key={event.id}>
                  {event.created_at} · {event.event} · {event.actor_uid || "System"}
                  {event.previous_version_id !== null &&
                    ` · previous version #${event.previous_version_id}`}
                  {event.new_version_id !== null && ` · new version #${event.new_version_id}`}
                  {event.note && ` · ${event.note}`}
                </li>
              ))}
            </ol>
          ) : (
            <p>No events recorded.</p>
          )}
        </section>
      )}
    </section>
  );
}

type EditorProps = {
  asset: ArtworkAsset;
  version: ArtworkVersionDetail;
  refresh: () => Promise<void>;
};

export function ArtworkAssignmentEditor(props: EditorProps) {
  const { asset, version } = props;
  return <AssignmentEditor key={`${asset.id}:${asset.role}:${version.id}`} {...props} />;
}

function AssignmentEditor({
  asset,
  version,
  refresh,
}: {
  asset: ArtworkAsset;
  version: ArtworkVersionDetail;
  refresh: () => Promise<void>;
}) {
  const available = targetTypes.filter((type) => supportsTarget(asset.role, type));
  const [type, setType] = useState<TargetType>(available[0] || "beer");
  const [targetId, setTargetId] = useState("");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<CatalogTarget[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [fields, setFields] = useState(emptyPlacementFields);
  const { focalX, focalY, anchor, scale, scrim, matte } = fields;
  function updateField(key: keyof PlacementFields, value: string) {
    setFields((previous) => ({ ...previous, [key]: value }));
  }
  function resetPlacement() {
    setFields(emptyPlacementFields());
  }
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [locked, setLocked] = useState(false);
  const [refreshed, setRefreshed] = useState(false);
  const [notice, setNotice] = useState("");
  const [preview, setPreview] = useState<"draft" | "published" | null>(null);
  const searchGeneration = useRef(0);
  const mutation = useRef(false);
  const numeric = !["avatar", "global"].includes(type);
  const eligible = asset.status !== "retired" && version.status !== "retired";
  const previewTarget = (
    numeric ? { type, id: Number(targetId) } : { type, id: targetId }
  ) as ArtworkTarget;
  let previewPlacement: Placement | null = null;
  try {
    previewPlacement = placementForRole(asset.role, fields);
  } catch {
    // Incomplete placement fields cannot be previewed.
  }

  function resetSearch() {
    setPreview(null);
    searchGeneration.current++;
    setSearching(false);
    setResults(null);
    setSearchError("");
    setQuery("");
    setTargetId("");
  }

  async function search() {
    if (!numeric || !query.trim()) return;
    if (targetId) resetPlacement();
    setPreview(null);
    const generation = ++searchGeneration.current;
    setSearching(true);
    setSearchError("");
    setResults(null);
    setTargetId("");
    try {
      const rows = await searchArtworkTargets(
        type as Exclude<TargetType, "avatar" | "global">,
        query,
      );
      if (generation === searchGeneration.current) setResults(rows);
    } catch (e) {
      if (generation === searchGeneration.current)
        setSearchError(e instanceof Error ? e.message : "Catalog search failed.");
    } finally {
      if (generation === searchGeneration.current) setSearching(false);
    }
  }

  async function reload() {
    if (mutation.current) return;
    mutation.current = true;
    setBusy(true);
    try {
      await refresh();
      setRefreshed(true);
    } catch {
      setRefreshed(false);
      setNotice("Could not reload assignments. Reload state before continuing.");
    } finally {
      mutation.current = false;
      setBusy(false);
    }
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (mutation.current || locked || !eligible) return;
    const target = (
      numeric ? { type, id: Number(targetId) } : { type, id: targetId }
    ) as ArtworkTarget;
    if (!targetId || !validTarget(asset.role, target)) {
      setNotice("Select a valid target for this artwork role.");
      return;
    }
    let placement: Placement;
    try {
      placement = placementForRole(asset.role, fields);
    } catch (e) {
      setNotice((e as Error).message);
      return;
    }
    mutation.current = true;
    setBusy(true);
    setLocked(true);
    setRefreshed(false);
    let created = false;
    try {
      const result = await createArtworkAssignment({
        assetId: asset.id,
        versionId: version.id,
        target,
        ...(Object.keys(placement).length ? { placement } : {}),
        ...(reason.trim() ? { exceptionReason: reason.trim() } : {}),
      });
      if (
        !result ||
        !Number.isInteger(result.id) ||
        result.status !== "draft" ||
        result.asset_id !== asset.id ||
        result.version_id !== version.id
      )
        throw new Error("Uncertain response.");
      created = true;
      setNotice(`Draft assignment #${result.id} created. Publication is separate.`);
    } catch (e) {
      const rejected =
        e instanceof ApiError &&
        e.status >= 400 &&
        e.status < 500 &&
        e.status !== 409 &&
        e.status !== 429;
      setNotice(
        rejected
          ? "Draft creation was rejected. Review the target and artwork state."
          : "The outcome is uncertain. Review refreshed assignments before attempting another creation.",
      );
    }
    try {
      await refresh();
      setRefreshed(true);
      if (created) {
        resetSearch();
        setReason("");
        resetPlacement();
        setLocked(false);
      }
    } catch {
      setNotice(
        (previous) => previous + " Could not reload assignments. Reload state before continuing.",
      );
    } finally {
      mutation.current = false;
      setBusy(false);
    }
  }

  return (
    <section aria-label="Create artwork assignment">
      <h2>Create draft assignment</h2>
      <p>
        Role {asset.role} · version {version.version_number} (#{version.id}). Creation never
        publishes artwork.
      </p>
      {!eligible || !available.length ? (
        <p>This version cannot be assigned.</p>
      ) : (
        <form onSubmit={(e) => void submit(e)}>
          <fieldset disabled={busy || locked}>
            <label>
              Target type
              <select
                value={type}
                onChange={(e) => {
                  resetSearch();
                  resetPlacement();
                  setType(e.target.value as TargetType);
                }}
              >
                {available.map((t) => (
                  <option key={t} value={t}>
                    {targetLabel(t)}
                  </option>
                ))}
              </select>
            </label>
            {numeric ? (
              <>
                <label>
                  Search catalog
                  <input
                    value={query}
                    onChange={(e) => {
                      if (targetId) resetPlacement();
                      setPreview(null);
                      searchGeneration.current++;
                      setSearching(false);
                      setQuery(e.target.value);
                      setResults(null);
                      setTargetId("");
                      setSearchError("");
                    }}
                  />
                </label>
                <button
                  type="button"
                  disabled={!query.trim() || searching}
                  onClick={() => void search()}
                >
                  Search targets
                </button>
                {searching && <p role="status">Searching…</p>}
                {searchError && <p role="alert">{searchError}</p>}
                {results &&
                  (results.length ? (
                    <label>
                      Catalog target
                      <select
                        value={targetId}
                        onChange={(e) => {
                          if (targetId) resetPlacement();
                          setPreview(null);
                          setTargetId(e.target.value);
                        }}
                      >
                        <option value="">Select a target</option>
                        {results.map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.name} (#{r.id})
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : (
                    <p>No matching targets.</p>
                  ))}
              </>
            ) : (
              <label>
                Target ID
                <select
                  value={targetId}
                  onChange={(e) => {
                    if (targetId) resetPlacement();
                    setPreview(null);
                    setTargetId(e.target.value);
                  }}
                >
                  <option value="">Select a target</option>
                  {(type === "avatar"
                    ? avatarIds
                    : Object.keys(globalRoles).filter((key) => globalRoles[key] === asset.role)
                  ).map((id) => (
                    <option key={id} value={id}>
                      {id}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <details>
              <summary>Placement overrides and exception</summary>
              {asset.role === "scene" && (
                <>
                  <label>
                    Focal X{" "}
                    <input
                      type="number"
                      min="0"
                      max="1"
                      step="any"
                      value={focalX}
                      onChange={(e) => updateField("focalX", e.target.value)}
                    />
                  </label>
                  <label>
                    Focal Y{" "}
                    <input
                      type="number"
                      min="0"
                      max="1"
                      step="any"
                      value={focalY}
                      onChange={(e) => updateField("focalY", e.target.value)}
                    />
                  </label>
                  <label>
                    Scrim
                    <select value={scrim} onChange={(e) => updateField("scrim", e.target.value)}>
                      <option value="">Slot default</option>
                      <option value="none">None</option>
                      <option value="surface">Surface</option>
                    </select>
                  </label>
                </>
              )}
              {asset.role === "glassware" && (
                <>
                  <label>
                    Foreground anchor
                    <select value={anchor} onChange={(e) => updateField("anchor", e.target.value)}>
                      <option value="">Slot default</option>
                      <option value="bottom_left">Bottom left</option>
                      <option value="bottom_center">Bottom center</option>
                      <option value="center">Center</option>
                    </select>
                  </label>
                  <label>
                    Foreground scale{" "}
                    <input
                      type="number"
                      min="0.7"
                      max="1.3"
                      step="any"
                      value={scale}
                      onChange={(e) => updateField("scale", e.target.value)}
                    />
                  </label>
                </>
              )}
              <label>
                Matte
                <select value={matte} onChange={(e) => updateField("matte", e.target.value)}>
                  <option value="">Slot default</option>
                  <option value="none">None</option>
                  <option value="day_card">Day card</option>
                  <option value="night_card">Night card</option>
                </select>
              </label>
              <label>
                Exception reason
                <textarea
                  maxLength={1024}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
              </label>
            </details>
            <div>
              <button
                type="button"
                disabled={!targetId || !validTarget(asset.role, previewTarget) || !previewPlacement}
                onClick={() => setPreview("draft")}
              >
                Preview draft composition
              </button>{" "}
              <button
                type="button"
                disabled={!targetId || !validTarget(asset.role, previewTarget)}
                onClick={() => setPreview("published")}
              >
                Preview published composition
              </button>
              {preview && (
                <button type="button" onClick={() => setPreview(null)}>
                  Close composition
                </button>
              )}
            </div>
            {preview &&
              targetId &&
              validTarget(asset.role, previewTarget) &&
              (preview === "published" || previewPlacement) && (
                <ArtworkCompositionPreview
                  key={`${type}:${targetId}:${preview}`}
                  target={previewTarget}
                  role={asset.role}
                  draft={
                    preview === "draft" && previewPlacement
                      ? { version, placement: previewPlacement }
                      : undefined
                  }
                />
              )}
            <button type="submit" disabled={!targetId}>
              Create draft
            </button>
          </fieldset>
        </form>
      )}
      {notice && <p role="status">{notice}</p>}
      {locked && !busy && (
        <>
          <button type="button" onClick={() => void reload()}>
            Reload assignments
          </button>
          {refreshed && (
            <button
              type="button"
              onClick={() => {
                resetSearch();
                setLocked(false);
                setRefreshed(false);
                setNotice("Review the assignment list before creating another draft.");
              }}
            >
              I reviewed the refreshed assignments
            </button>
          )}
        </>
      )}
    </section>
  );
}
