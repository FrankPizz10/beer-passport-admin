import specs from "./fixtures/composition-spec-v1.json";
import { ArtworkDerivative, ArtworkVersionDetail, PreviewContext } from "../api/artwork";
import { ArtworkTarget, Placement } from "../api/artworkAssignments";

export type Theme = "day" | "night";
export type LayerRole =
  "scene" | "foreground" | "stamp" | "avatar" | "passport" | "icon" | "screen_art";
type Anchor = "bottom_left" | "bottom_center" | "center";
type Matte = "none" | "day_card" | "night_card";
type Size = { width: number; height: number };
type Box = {
  width_pt?: number;
  height_pt?: number;
  height_fraction?: number;
  inset_pt?: number;
  position?: string;
};
export type EffectivePlacement = Required<Placement>;
export type Layer = {
  role: LayerRole;
  fit: "cover" | "contain";
  crop: "focal" | "none";
  shape: "rectangle" | "circle";
  box?: Box;
  placement: EffectivePlacement;
  presentation: {
    theme: Theme;
    variant: string | null;
    alpha_channel: boolean | null;
    variant_fallback: string | null;
    fallback_matte: Matte;
    opaque_foreground_matte: Matte;
    surface_scrim_opacity: number | null;
    bundled_key: string;
    stamp_treatment: string | null;
    earned_treatment: string | null;
  };
};
export type Surface = {
  id: string;
  aspect: Size | null;
  height_pt?: number;
  narrow_max_width_pt?: number;
  max_width_pt?: number;
  safe_circle_diameter_fraction?: number;
  calibration: "provisional" | "approved_geometry";
  responsive: "content_width" | "preserve_aspect" | "intrinsic";
  narrow?: string;
  text_safe?: { side: "left"; fraction?: number };
  layers: Layer[];
};
export type ResolvedRole = {
  asset_id: number | null;
  version: number | null;
  variant: string | null;
  alpha_channel?: boolean;
  variant_fallback: string | null;
  source: string;
  derivatives: (Omit<ArtworkDerivative, "id" | "byte_size"> & { url: string })[];
  placement: unknown;
  explanation: string;
  is_designated?: boolean;
};
export type Resolution = {
  contract_version: 1;
  theme: Theme;
  artwork_revision: string;
  composition: { version: 1; surfaces: Surface[] };
} & Partial<Record<LayerRole, ResolvedRole>>;

export function coverCrop(source: Size, destination: Size, focal: { x: number; y: number }) {
  const ratio = destination.width / destination.height;
  const width = Math.min(source.width, source.height * ratio);
  const height = Math.min(source.height, source.width / ratio);
  return {
    x: Math.max(0, Math.min(source.width - width, focal.x * source.width - width / 2)),
    y: Math.max(0, Math.min(source.height - height, focal.y * source.height - height / 2)),
    width,
    height,
  };
}
export function containRect(source: Size, box: Size, anchor: Anchor = "center") {
  const scale = Math.min(box.width / source.width, box.height / source.height);
  const width = source.width * scale;
  const height = source.height * scale;
  return {
    x: anchor === "bottom_left" ? 0 : (box.width - width) / 2,
    y: anchor === "center" ? (box.height - height) / 2 : box.height - height,
    width,
    height,
  };
}
export function foregroundRect(
  source: Size,
  surface: Size,
  box: Box,
  placement: EffectivePlacement,
) {
  const inset = box.inset_pt ?? 0;
  const height = box.height_pt ?? (box.height_fraction ?? 1) * surface.height;
  const width = box.width_pt ?? (height * source.width) / source.height;
  const scale = Math.max(
    0,
    Math.min(
      placement.foreground_scale,
      (surface.width - 2 * inset) / width,
      (surface.height - 2 * inset) / height,
    ),
  );
  const anchor = placement.foreground_anchor;
  const fitted = containRect(source, { width: width * scale, height: height * scale }, anchor);
  return {
    x: (anchor === "bottom_left" ? inset : (surface.width - width * scale) / 2) + fitted.x,
    y:
      (anchor === "center"
        ? (surface.height - height * scale) / 2
        : surface.height - inset - height * scale) + fitted.y,
    width: fitted.width,
    height: fitted.height,
  };
}

export function surfaceSize(surface: Surface, viewport: number, intrinsic?: Size): Size {
  const width = Math.min(
    viewport,
    surface.max_width_pt ?? viewport,
    surface.id === "passport_grid"
      ? 72
      : surface.id === "passport_detail"
        ? 120
        : surface.id === "curated_avatar" || surface.id === "stamp_default"
          ? 120
          : viewport,
  );
  const height =
    surface.height_pt ??
    (surface.aspect
      ? (width * surface.aspect.height) / surface.aspect.width
      : intrinsic
        ? (width * intrinsic.height) / intrinsic.width
        : width * 0.65);
  return { width, height };
}

export function layerRect(layer: Layer, source: Size, size: Size) {
  if (layer.fit === "cover") return { x: 0, y: 0, ...size };
  const box = layer.box ?? {};
  if (layer.role === "foreground") return foregroundRect(source, size, box, layer.placement);
  const width = Math.min(box.width_pt ?? size.width, size.width);
  const height = Math.min(box.height_pt ?? size.height, size.height);
  const fitted = containRect(source, { width, height });
  return {
    x: (box.position === "right" ? size.width - width : (size.width - width) / 2) + fitted.x,
    y: (size.height - height) / 2 + fitted.y,
    width: fitted.width,
    height: fitted.height,
  };
}

// D6B defaults are copied from the versioned server specification. Drafts are direct
// substitutions for the selected target only; other roles remain server resolved.
export function draftSurfaces(
  surfaces: Surface[],
  role: LayerRole,
  placement: Placement,
  art: ResolvedRole,
  theme: Theme,
  designated = true,
): Surface[] {
  const defaults = specs as unknown as Record<string, { layers: Layer[] }>;
  return surfaces.map((surface) => ({
    ...surface,
    layers: surface.layers.map((layer, i) => {
      if (layer.role !== role) return layer;
      const base = defaults[surface.id]?.layers[i];
      if (!base || base.role !== role) throw new Error("Unsupported composition surface.");
      const effective = { ...base.placement, ...placement };
      const fallbackMatte: Matte =
        art.variant_fallback === "day_for_night"
          ? "day_card"
          : art.variant_fallback === "night_for_day"
            ? "night_card"
            : "none";
      return {
        ...layer,
        placement: effective,
        presentation: {
          ...layer.presentation,
          theme,
          variant: art.variant,
          alpha_channel: art.alpha_channel ?? null,
          variant_fallback: art.variant_fallback,
          fallback_matte: fallbackMatte,
          opaque_foreground_matte:
            role === "foreground" ? (art.variant === "night" ? "night_card" : "day_card") : "none",
          surface_scrim_opacity: effective.scrim === "surface" ? 0.85 : null,
          stamp_treatment:
            role === "stamp" ? (designated ? "designated" : "generic_neutral") : null,
        },
      };
    }),
  }));
}

export function draftArtwork(version: ArtworkVersionDetail, theme: Theme): ResolvedRole | null {
  const order = [
    theme,
    ...(version.asset.role === "glassware" ? ["transparent"] : []),
    theme === "day" ? "night" : "day",
  ];
  const variant = order
    .map((name) =>
      version.variants.find((v) => v.variant === name && v.derivatives.some(usablePng)),
    )
    .find((v) => !!v);
  if (!variant) return null;
  return {
    asset_id: version.asset_id,
    version: version.version_number,
    variant: variant.variant,
    alpha_channel: variant.alpha_channel,
    variant_fallback:
      variant.variant === theme || variant.variant === "transparent"
        ? null
        : theme === "night"
          ? "day_for_night"
          : "night_for_day",
    source: "draft",
    derivatives: variant.derivatives.filter(usablePng).map((d) => ({ ...d, url: "" })),
    placement: {},
    explanation: "Direct draft assignment; unpublished.",
  };
}

function usablePng(d: { format: string; width: number; height: number }) {
  return d.format === "png" && d.width > 0 && d.height > 0;
}

export function roleForAsset(role: string): LayerRole | null {
  if (role === "glassware") return "foreground";
  if (role === "collection_stamp") return "stamp";
  return ["scene", "avatar", "passport", "icon", "screen_art"].includes(role)
    ? (role as LayerRole)
    : null;
}

export function chooseDerivative<T extends Size>(derivatives: T[], width: number): T | undefined {
  return [...derivatives].sort((a, b) => {
    const aSmall = a.width < width,
      bSmall = b.width < width;
    return aSmall !== bSmall
      ? Number(aSmall) - Number(bSmall)
      : aSmall
        ? b.width - a.width
        : a.width - b.width;
  })[0];
}

export type Draft = { target: ArtworkTarget; version: ArtworkVersionDetail; placement: Placement };
export type PrivateImage = PreviewContext;
