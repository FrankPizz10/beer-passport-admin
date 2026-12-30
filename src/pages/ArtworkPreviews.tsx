import React, { useEffect, useState } from "react";
import { onAuthStateChanged } from "firebase/auth";
import { useLocation } from "react-router-dom";
import { auth } from "../Firebase/firebase";
import {
  ArtworkDerivative,
  ArtworkVersionDetail,
  getArtworkPreview,
  PreviewContext,
} from "../api/artwork";
import { ApiError } from "../api/client";
import "./ArtworkPreviews.css";

type PreviewState =
  { kind: "loading" } | { kind: "image"; src: string } | { kind: "error"; message: string };

function PreviewTile({ context, avatar }: { context: PreviewContext; avatar: boolean }) {
  const { assetId, versionId, variant, derivative } = context;
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<PreviewState>({ kind: "loading" });
  useEffect(() => {
    const controller = new AbortController();
    const user = auth.currentUser;
    let active = true;
    let src: string | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const clear = () => {
      active = false;
      controller.abort();
      if (timer) clearTimeout(timer);
      if (src) URL.revokeObjectURL(src);
    };
    const unsubscribe = onAuthStateChanged(auth, (current) => {
      if (current !== user || !current) {
        clear();
        setState({ kind: "error", message: "Sign in to view artwork." });
      }
    });
    setState({ kind: "loading" });
    getArtworkPreview({ assetId, versionId, variant, derivative }, controller.signal).then(
      (result) => {
        if (!active || auth.currentUser !== user) return;
        const remaining = result.expiresAt - Date.now();
        if (remaining <= 0) {
          setState({ kind: "error", message: "Preview expired. Refresh to try again." });
          return;
        }
        src = URL.createObjectURL(result.blob);
        setState({ kind: "image", src });
        timer = setTimeout(() => {
          if (src) URL.revokeObjectURL(src);
          src = undefined;
          setState({ kind: "error", message: "Preview expired. Refresh to try again." });
        }, remaining);
      },
      (error: unknown) => {
        if (!active) return;
        const message =
          error instanceof ApiError && error.status === 401
            ? "Your session is no longer valid. Sign in again."
            : error instanceof ApiError && error.status === 403
              ? "You do not have access to artwork."
              : "Preview unavailable or expired. Refresh to try again.";
        setState({ kind: "error", message });
      },
    );
    return () => {
      clear();
      unsubscribe();
    };
  }, [assetId, versionId, variant, derivative, attempt]);
  return (
    <figure className="artwork-preview-tile">
      <figcaption>
        {context.variant} · {context.derivative.slot_class}
      </figcaption>
      {state.kind === "loading" && <p role="status">Loading preview…</p>}
      {state.kind === "image" && (
        <div className={avatar ? "artwork-preview-circle" : "artwork-preview-image"}>
          <img
            src={state.src}
            className={avatar ? "artwork-preview-fitted-avatar" : undefined}
            alt={`${context.variant} ${context.derivative.slot_class} derivative`}
            onError={() => {
              URL.revokeObjectURL(state.src);
              setState({
                kind: "error",
                message: "Preview could not be displayed. Refresh to try again.",
              });
            }}
          />
        </div>
      )}
      {state.kind === "error" && <p role="alert">{state.message}</p>}
      {state.kind !== "loading" && (
        <button type="button" onClick={() => setAttempt((n) => n + 1)}>
          Refresh preview
        </button>
      )}
    </figure>
  );
}

type Entry = { variant: string; derivative: ArtworkDerivative };

function PreviewGroup({
  entries,
  assetId,
  versionId,
  avatar,
}: {
  entries: Entry[];
  assetId: number;
  versionId: number;
  avatar: boolean;
}) {
  const [selected, setSelected] = useState<Entry[]>([]);
  const day = entries.find((entry) => entry.variant === "day");
  const night = entries.find((entry) => entry.variant === "night");
  return (
    <section className="artwork-preview-group">
      <h3>
        {entries[0].derivative.slot_class} · {entries[0].derivative.width} ×{" "}
        {entries[0].derivative.height}
      </h3>
      <div className="artwork-preview-actions">
        {entries.map((entry) => (
          <button type="button" key={entry.derivative.id} onClick={() => setSelected([entry])}>
            Preview {entry.variant}
          </button>
        ))}
        {day && night && (
          <button type="button" onClick={() => setSelected([day, night])}>
            Compare Day/Night
          </button>
        )}
        {selected.length > 0 && (
          <button type="button" onClick={() => setSelected([])}>
            Close previews
          </button>
        )}
      </div>
      {(!day || !night) && <p>Day/Night comparison unavailable for this size.</p>}
      <div className="artwork-preview-tiles">
        {selected.map(({ variant, derivative }) => (
          <PreviewTile
            key={derivative.id}
            avatar={avatar}
            context={{ assetId, versionId, variant, derivative }}
          />
        ))}
      </div>
    </section>
  );
}

export function ArtworkPreviews({ version }: { version: ArtworkVersionDetail }) {
  const location = useLocation();
  return <PreviewWorkspace key={location.key} version={version} />;
}

function PreviewWorkspace({ version }: { version: ArtworkVersionDetail }) {
  const [background, setBackground] = useState("checker");
  const groups = new Map<string, Entry[]>();
  version.variants.forEach((variant) =>
    variant.derivatives.forEach((derivative) => {
      const key = `${derivative.slot_class}/${derivative.width}/${derivative.height}`;
      groups.set(key, [...(groups.get(key) || []), { variant: variant.variant, derivative }]);
    }),
  );
  return (
    <section className="artwork-previews">
      <h2>Private derivative previews</h2>
      {!groups.size && <p>No derivatives available for preview.</p>}
      {!!groups.size && (
        <label>
          Preview background{" "}
          <select value={background} onChange={(event) => setBackground(event.target.value)}>
            <option value="checker">Checkerboard</option>
            <option value="light">Light</option>
            <option value="dark">Dark</option>
          </select>
        </label>
      )}
      <div className={`artwork-preview-background-${background}`}>
        {Array.from(groups, ([key, entries]) => (
          <PreviewGroup
            key={key}
            entries={entries}
            assetId={version.asset_id}
            versionId={version.id}
            avatar={version.asset.role === "avatar"}
          />
        ))}
      </div>
    </section>
  );
}
