import React, { useEffect, useMemo, useState } from "react";
import { onAuthStateChanged } from "firebase/auth";
import { auth } from "../Firebase/firebase";
import {
  ArtworkVersionDetail,
  getArtworkAsset,
  getArtworkVersion,
  getArtworkPreview,
  getArtworkResolution,
  PreviewContext,
} from "../api/artwork";
import {
  ArtworkTarget,
  Placement,
  assignmentLookupTarget,
  assignmentTarget,
  readDraftPlacement,
} from "../api/artworkAssignments";
import { ApiError } from "../api/client";
import {
  chooseDerivative,
  coverCrop,
  draftArtwork,
  draftSurfaces,
  Layer,
  LayerRole,
  layerRect,
  Resolution,
  ResolvedRole,
  roleForAsset,
  Surface,
  surfaceSize,
  Theme,
} from "../artwork/composition";
import "./ArtworkCompositionPreview.css";

type Images = Partial<Record<LayerRole, PreviewContext | "unavailable">>;
const roles: LayerRole[] = [
  "scene",
  "foreground",
  "stamp",
  "avatar",
  "passport",
  "icon",
  "screen_art",
];
const names: Record<string, string> = { foreground: "glassware", stamp: "collection_stamp" };

async function privateImages(art: Resolution, width: number, draft?: ArtworkVersionDetail) {
  const images: Images = {};
  await Promise.all(
    roles.map(async (role) => {
      const pin = art[role];
      if (!pin?.asset_id || !pin.version || !pin.variant || !pin.derivatives.length) return;
      try {
        const selected = chooseDerivative(pin.derivatives, width);
        if (!selected) return;
        const asset =
          draft?.asset_id === pin.asset_id && draft.version_number === pin.version
            ? null
            : await getArtworkAsset(pin.asset_id);
        const versionId =
          asset?.versions.find((v) => v.version_number === pin.version)?.id ?? draft?.id;
        if (
          !versionId ||
          (asset &&
            !asset.versions.some((v) => v.id === versionId && v.version_number === pin.version))
        )
          throw new Error();
        const version = draft?.id === versionId ? draft : await getArtworkVersion(versionId);
        const derivative = version?.variants
          .find((v) => v.variant === pin.variant)
          ?.derivatives.find(
            (d) =>
              d.sha256 === selected.sha256 &&
              d.width === selected.width &&
              d.height === selected.height &&
              d.slot_class === selected.slot_class &&
              d.format === "png",
          );
        if (!version || !derivative || version.asset_id !== pin.asset_id) throw new Error();
        images[role] = { assetId: pin.asset_id, versionId, variant: pin.variant, derivative };
      } catch {
        images[role] = "unavailable";
      }
    }),
  );
  return images;
}

function PrivateLayer({
  context,
  layer,
  size,
}: {
  context: PreviewContext;
  layer: Layer;
  size: { width: number; height: number };
}) {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{ src?: string; error?: string }>({});
  const { assetId, versionId, variant, derivative: source } = context;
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
      src = undefined;
    };
    const unsubscribe = onAuthStateChanged(auth, (current) => {
      if (!current || current !== user) {
        clear();
        setState({ error: "Sign in to view artwork." });
      }
    });
    setState({});
    getArtworkPreview({ assetId, versionId, variant, derivative: source }, controller.signal).then(
      (result) => {
        if (!active || auth.currentUser !== user) return;
        const remaining = result.expiresAt - Date.now();
        if (remaining <= 0) {
          setState({ error: "Preview expired." });
          return;
        }
        src = URL.createObjectURL(result.blob);
        setState({ src });
        timer = setTimeout(() => {
          if (src) URL.revokeObjectURL(src);
          src = undefined;
          setState({ error: "Preview expired." });
        }, remaining);
      },
      (error: unknown) => {
        if (!active) return;
        setState({
          error:
            error instanceof ApiError && error.status === 403
              ? "Artwork access denied."
              : error instanceof ApiError && error.status === 401
                ? "Sign in to view artwork."
                : "Private preview unavailable.",
        });
      },
    );
    return () => {
      clear();
      unsubscribe();
    };
  }, [assetId, versionId, variant, source, attempt]);
  if (state.error)
    return (
      <div className="composition-layer-error" role="status">
        {state.error} · Safe empty state: {layer.presentation.bundled_key}{" "}
        <button type="button" onClick={() => setAttempt((n) => n + 1)}>
          Refresh layer
        </button>
      </div>
    );
  if (!state.src) return null;
  const rect = layerRect(layer, source, size);
  const percent = (n: number, total: number) => `${(100 * n) / total}%`;
  const crop = layer.fit === "cover" ? coverCrop(source, size, layer.placement.focal_point) : null;
  const style: React.CSSProperties = crop
    ? {
        left: percent(-crop.x, crop.width),
        top: percent(-crop.y, crop.height),
        width: percent(source.width, crop.width),
        height: percent(source.height, crop.height),
      }
    : {
        left: percent(rect.x, size.width),
        top: percent(rect.y, size.height),
        width: percent(rect.width, size.width),
        height: percent(rect.height, size.height),
      };
  const p = layer.presentation;
  const matte =
    p.fallback_matte !== "none"
      ? p.fallback_matte
      : layer.placement.matte !== "none"
        ? layer.placement.matte
        : layer.role === "foreground" && p.alpha_channel === false
          ? p.opaque_foreground_matte
          : "none";
  return (
    <>
      {matte !== "none" && (
        <div className={`composition-matte composition-${matte}`} style={style} />
      )}
      <img
        className={`composition-image ${layer.shape === "circle" ? "composition-circle" : ""}`}
        src={state.src}
        alt=""
        style={style}
      />
      {layer.placement.scrim === "surface" && (
        <div
          className="composition-scrim"
          style={{ opacity: p.surface_scrim_opacity ?? 0.85, width: "60%" }}
        />
      )}
    </>
  );
}

export function CompositionCanvas({
  surface,
  art,
  images,
  width,
  theme,
  sampleText = false,
}: {
  surface: Surface;
  art: Resolution | Partial<Record<LayerRole, ResolvedRole>>;
  images: Images;
  width: number;
  theme: Theme;
  sampleText?: boolean;
}) {
  const first = surface.layers.map((l) => art[l.role]?.derivatives[0]).find(Boolean);
  const size = surfaceSize(surface, width, first);
  return (
    <div
      className={`composition-canvas composition-${theme}`}
      style={{ width: size.width, aspectRatio: `${size.width} / ${size.height}` }}
      aria-label={`${surface.id} composition`}
    >
      {surface.layers.map((layer, index) => {
        const image = images[layer.role];
        return (
          <React.Fragment key={`${layer.role}:${index}`}>
            {image && image !== "unavailable" ? (
              <PrivateLayer
                key={`${image.versionId}:${image.derivative.id}`}
                context={image}
                layer={layer}
                size={size}
              />
            ) : (
              <div className="composition-empty" role="status">
                {image === "unavailable"
                  ? "Private artwork unavailable"
                  : `Safe empty state · ${layer.presentation.bundled_key}`}
              </div>
            )}
          </React.Fragment>
        );
      })}
      {sampleText && surface.text_safe && (
        <div
          className="composition-sample-text"
          style={{ width: `${100 * (surface.text_safe.fraction ?? 0.6)}%` }}
        >
          {surface.id === "beer_card"
            ? "A very long beer name"
            : surface.id === "home_hero"
              ? "Home hero"
              : "A long collection name"}
        </div>
      )}
    </div>
  );
}

export function ArtworkCompositionPreview({
  target,
  role,
  draft,
}: {
  target: ArtworkTarget;
  role: string;
  draft?: { version: ArtworkVersionDetail; placement: Placement };
}) {
  const [theme, setTheme] = useState<Theme>("day");
  const [width, setWidth] = useState(390);
  const [surfaceId, setSurfaceId] = useState("");
  const [sampleText, setSampleText] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{ art?: Resolution; images?: Images; error?: string }>({});
  const targetKey = `${target.type}:${target.id}`;
  const draftVersion = draft?.version;
  useEffect(() => {
    const controller = new AbortController();
    const user = auth.currentUser;
    let active = true;
    const unsubscribe = onAuthStateChanged(auth, (current) => {
      if (!current || current !== user) {
        active = false;
        controller.abort();
        setState({ error: "Sign in to view artwork." });
      }
    });
    setState({});
    getArtworkResolution(target, role, theme, controller.signal)
      .then(async (art) => {
        const images = await privateImages(art, 390, draftVersion);
        if (active && auth.currentUser === user) setState({ art, images });
      })
      .catch((error: unknown) => {
        if (!active) return;
        setState({
          error:
            error instanceof ApiError && error.status === 403
              ? "Artwork access denied."
              : error instanceof ApiError && error.status === 401
                ? "Sign in to view artwork."
                : "Composition resolution unavailable.",
        });
      });
    return () => {
      active = false;
      controller.abort();
      unsubscribe();
    };
    // Target identity is represented by targetKey.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetKey, role, theme, attempt, draftVersion]);
  const placementKey = JSON.stringify(draft?.placement ?? {});
  const rendered = useMemo(() => {
    if (!state.art || !state.images) return null;
    const art = { ...state.art };
    const images = { ...state.images };
    if (draftVersion) {
      const layerRole = roleForAsset(role);
      const pin = draftArtwork(draftVersion, theme);
      if (!layerRole || !pin || !pin.variant) return null;
      art[layerRole] = pin;
      const selected = chooseDerivative(pin.derivatives, width);
      const derivative = draftVersion.variants
        .find((v) => v.variant === pin.variant)
        ?.derivatives.find(
          (d) =>
            selected &&
            d.format === "png" &&
            d.sha256 === selected.sha256 &&
            d.width === selected.width &&
            d.height === selected.height &&
            d.slot_class === selected.slot_class,
        );
      if (!derivative) return null;
      images[layerRole] = {
        assetId: draftVersion.asset_id,
        versionId: draftVersion.id,
        variant: pin.variant,
        derivative,
      };
      art.composition = {
        version: 1,
        surfaces: draftSurfaces(
          art.composition.surfaces,
          layerRole,
          JSON.parse(placementKey) as Placement,
          pin,
          theme,
          target.type === "collection",
        ),
      };
    }
    return { art, images };
  }, [state, draftVersion, role, theme, width, placementKey, target.type]);
  const surfaces = rendered?.art.composition.surfaces ?? [];
  const surface = surfaces.find((s) => s.id === surfaceId) ?? surfaces[0];
  return (
    <section className="composition-preview" aria-label="Artwork composition preview">
      <h3>Composition preview · {draft ? "Draft (unpublished)" : "Published"}</h3>
      <p>
        Target: {target.type} {target.id}. Geometry and visual calibration remain provisional.
      </p>
      <div className="composition-controls">
        <label>
          Theme{" "}
          <select value={theme} onChange={(e) => setTheme(e.target.value as Theme)}>
            <option value="day">Day</option>
            <option value="night">Night</option>
          </select>
        </label>
        <label>
          Mobile width{" "}
          <select value={width} onChange={(e) => setWidth(Number(e.target.value))}>
            <option value={320}>320 pt</option>
            <option value={390}>390 pt</option>
          </select>
        </label>
        {surface && (
          <label>
            Surface{" "}
            <select value={surface.id} onChange={(e) => setSurfaceId(e.target.value)}>
              {surfaces.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.id}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          <span>Sample text</span>
          <input
            type="checkbox"
            checked={sampleText}
            onChange={(e) => setSampleText(e.target.checked)}
          />
        </label>
        <button type="button" onClick={() => setAttempt((n) => n + 1)}>
          Refresh composition
        </button>
      </div>
      {state.error ? (
        <p role="alert">{state.error}</p>
      ) : !state.art ? (
        <p role="status">Loading composition…</p>
      ) : !rendered || !surface ? (
        <p role="status">No compatible composition available for this draft or target.</p>
      ) : (
        <>
          <CompositionCanvas
            surface={surface}
            art={rendered.art}
            images={rendered.images}
            width={width}
            theme={theme}
            sampleText={sampleText}
          />
          {surface.narrow === "background_only_scene" &&
            width <= (surface.narrow_max_width_pt ?? 0) && (
              <p>Narrow layout: scene remains in the background; foreground stays contained.</p>
            )}
          <ul>
            {surface.layers.map((layer, i) => {
              const pin = rendered.art[layer.role];
              return (
                <li key={i}>
                  <strong>{names[layer.role] ?? layer.role}</strong>:{" "}
                  {pin?.source ?? "bundled fallback"}
                  {pin?.variant_fallback && <span> · Theme fallback: {pin.variant_fallback}</span>}
                  <div>{pin?.explanation ?? "No resolved artwork."}</div>
                  <div>Placement: {JSON.stringify(layer.placement)}</div>
                  {layer.role === "stamp" && (
                    <div>
                      Stamp: {layer.presentation.stamp_treatment}. Earned state is not simulated.
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}

export function AssignmentCompositionReviews({ version }: { version: ArtworkVersionDetail }) {
  const [selection, setSelection] = useState<{ id: number; mode: "draft" | "published" } | null>(
    null,
  );
  const assignment = version.assignments.find((a) => a.id === selection?.id);
  let target: ArtworkTarget | undefined;
  if (assignment) {
    try {
      target = assignmentLookupTarget(assignment);
    } catch {
      /* Invalid historical target. */
    }
  }
  return (
    <section aria-label="Assignment composition reviews">
      <h2>Assignment compositions</h2>
      {!version.assignments.length && <p>No assignments to review.</p>}
      {version.assignments.map((a) => (
        <p key={a.id}>
          {assignmentTarget(a)} · {a.role} · {a.status} #{a.id}{" "}
          <button type="button" onClick={() => setSelection({ id: a.id, mode: "published" })}>
            View live composition
          </button>{" "}
          {a.status === "draft" && (
            <button type="button" onClick={() => setSelection({ id: a.id, mode: "draft" })}>
              View draft composition
            </button>
          )}
        </p>
      ))}
      {selection && (
        <button type="button" onClick={() => setSelection(null)}>
          Close composition review
        </button>
      )}
      {selection && assignment && target && (
        <ArtworkCompositionPreview
          key={`${assignment.id}:${selection.mode}`}
          target={target}
          role={assignment.role}
          draft={
            selection.mode === "draft" && assignment.status === "draft"
              ? { version, placement: readDraftPlacement(assignment.placement, assignment.role) }
              : undefined
          }
        />
      )}
      {selection && (!assignment || !target) && <p role="alert">Assignment target unavailable.</p>}
    </section>
  );
}
