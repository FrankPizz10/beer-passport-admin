import React, { useCallback, useState } from "react";
import { Link, useParams, useOutletContext } from "react-router-dom";
import {
  ArtworkAsset,
  ArtworkAssignment,
  ArtworkLifecycleEvent,
  getArtworkAsset,
  getArtworkAssets,
  getArtworkVersion,
} from "../api/artwork";
import { ApiError } from "../api/client";
import { useApiData } from "../api/useApiData";
import { useArtworkDetail } from "../api/useArtworkDetail";
import DataTable from "../components/DataTable";
import { EmptyState, ErrorState, Loading } from "../components/States";
import { ArtworkPreviews } from "./ArtworkPreviews";
import { AssignmentCompositionReviews } from "./ArtworkCompositionPreview";
import { ArtworkLifecycle } from "./ArtworkLifecycle";
import { ArtworkAssignmentEditor, AssignmentHistory } from "./ArtworkAssignments";
import { ArtworkPublication } from "./ArtworkPublication";
import { ArtworkAssignmentActions } from "./ArtworkAssignmentActions";

function ArtworkError({ error, retry }: { error: Error; retry: () => void }) {
  if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
    return <ErrorState message={error.message} />;
  }
  return <ErrorState message={error.message || "Could not load artwork."} onRetry={retry} />;
}

function AssetTable({ assets }: { assets: ArtworkAsset[] }) {
  return (
    <DataTable
      rows={assets}
      emptyMessage="No artwork assets found."
      columns={[
        {
          key: "title",
          label: "Asset",
          render: (asset) => (
            <Link to={`/admin/artwork/assets/${asset.id}`}>
              #{asset.id} {asset.title}
            </Link>
          ),
        },
        { key: "role", label: "Role" },
        { key: "status", label: "Status" },
        { key: "rights_status", label: "Rights" },
      ]}
    />
  );
}

export function ArtworkLibraryPage() {
  const role = useOutletContext<{ role: string } | undefined>()?.role;
  // The server returns the last ID of each page as the next cursor.
  const [cursors, setCursors] = useState<number[]>([]);
  const cursor = cursors[cursors.length - 1];
  const { data, loading, error, reload } = useApiData(() => getArtworkAssets(cursor), [cursor]);
  return (
    <section>
      <h1>Artwork Library</h1>
      {role === "owner" && (
        <Link to="/admin/artwork/ingest">Register policy or ingest artwork</Link>
      )}
      <p>Browse managed artwork and its review history.</p>
      {loading ? (
        <Loading />
      ) : error ? (
        <ArtworkError error={error} retry={reload} />
      ) : (
        data && (
          <>
            <AssetTable assets={data.results} />
            <div className="pagination">
              <button
                type="button"
                disabled={!cursors.length}
                onClick={() => setCursors((items) => items.slice(0, -1))}
              >
                Previous
              </button>
              <span>Page {cursors.length + 1}</span>
              <button
                type="button"
                disabled={data.next === null}
                onClick={() => {
                  if (data.next !== null) setCursors((items) => [...items, data.next!]);
                }}
              >
                Next
              </button>
            </div>
          </>
        )
      )}
    </section>
  );
}

function AssetIdentity({ asset }: { asset: ArtworkAsset }) {
  return (
    <section>
      <h2>Identity and provenance</h2>
      <dl>
        <dt>Asset</dt>
        <dd>
          #{asset.id} {asset.title}
        </dd>
        <dt>Role</dt>
        <dd>{asset.role}</dd>
        <dt>Lifecycle status</dt>
        <dd>{asset.status}</dd>
        <dt>Source kind</dt>
        <dd>{asset.provenance_source_kind || "Not recorded"}</dd>
        <dt>Source reference</dt>
        <dd>{asset.provenance_source_ref || "Not recorded"}</dd>
        <dt>Rights status</dt>
        <dd>{asset.rights_status || "Not recorded"}</dd>
      </dl>
    </section>
  );
}

function assignmentTarget(a: ArtworkAssignment): string {
  const targets = [
    ["Beer", a.beer_id],
    ["Style", a.style_id],
    ["Category", a.category_id],
    ["Brewery", a.brewery_id],
    ["Collection", a.collection_id],
    ["Avatar", a.avatar_id],
    ["Global", a.global_slot],
  ];
  const target = targets.find(([, id]) => id !== null && id !== undefined);
  return target ? `${target[0]} ${target[1]}` : "Not recorded";
}

function Assignments({ items }: { items: ArtworkAssignment[] }) {
  return (
    <section>
      <h2>Assignments</h2>
      <DataTable
        rows={items}
        emptyMessage="No assignments recorded."
        columns={[
          { key: "id", label: "ID" },
          { key: "target", label: "Target", render: assignmentTarget },
          { key: "role", label: "Role" },
          { key: "status", label: "Status" },
          {
            key: "version",
            label: "Version",
            render: (a) => (
              <Link to={`/admin/artwork/versions/${a.version_id}`}>#{a.version_id}</Link>
            ),
          },
          { key: "exception_reason", label: "Exception" },
        ]}
      />
    </section>
  );
}

function History({ items }: { items: ArtworkLifecycleEvent[] }) {
  return (
    <section>
      <h2>Lifecycle history</h2>
      <DataTable
        rows={items}
        emptyMessage="No lifecycle events recorded."
        columns={[
          { key: "created_at", label: "Date" },
          { key: "action", label: "Action" },
          { key: "from_status", label: "From" },
          { key: "to_status", label: "To" },
          { key: "actor_uid", label: "Actor" },
        ]}
      />
    </section>
  );
}

function routeId(value: string | undefined): number | null {
  if (!value || !/^[1-9]\d*$/.test(value)) return null;
  const id = Number(value);
  return Number.isSafeInteger(id) && id <= 2147483647 ? id : null;
}

function AssetDetail({ id }: { id: number }) {
  const role = useOutletContext<{ role: string } | undefined>()?.role;
  const load = useCallback(() => getArtworkAsset(id), [id]);
  const { data, loading, error, reload, refresh } = useArtworkDetail(load);
  if (loading) return <Loading />;
  if (error) return <ArtworkError error={error} retry={reload} />;
  if (!data) return <EmptyState message="Artwork asset unavailable." />;
  return (
    <section>
      <Link to="/admin/artwork">Back to Artwork Library</Link>
      <h1>
        Asset #{data.id}: {data.title}
      </h1>
      <AssetIdentity asset={data} />
      {role === "owner" && <ArtworkLifecycle asset={data} refresh={refresh} />}
      <h2>Versions</h2>
      <DataTable
        rows={data.versions}
        emptyMessage="No versions recorded."
        columns={[
          {
            key: "version_number",
            label: "Version",
            render: (v) => (
              <Link to={`/admin/artwork/versions/${v.id}`}>
                Version {v.version_number} (#{v.id})
              </Link>
            ),
          },
          { key: "status", label: "Status" },
          { key: "policy_id", label: "Policy ID", render: (v) => v.policy_id ?? "Not recorded" },
        ]}
      />
      <Assignments items={data.assignments} />
      <AssignmentHistory
        key={data.assignments.map((a) => `${a.id}:${a.status}`).join(",")}
        items={data.assignments}
      />
      <History items={data.lifecycleEvents} />
    </section>
  );
}

function VersionDetail({ id }: { id: number }) {
  const role = useOutletContext<{ role: string } | undefined>()?.role;
  const load = useCallback(async () => {
    const version = await getArtworkVersion(id);
    const asset = role === "owner" ? await getArtworkAsset(version.asset_id) : null;
    return { version, asset };
  }, [id, role]);
  const { data: detail, loading, error, reload, refresh } = useArtworkDetail(load);
  if (loading) return <Loading />;
  if (error) return <ArtworkError error={error} retry={reload} />;
  if (!detail) return <EmptyState message="Artwork version unavailable." />;
  const data = detail.version;
  return (
    <section>
      <Link to={`/admin/artwork/assets/${data.asset.id}`}>Back to asset</Link>
      <h1>
        Version {data.version_number} (#{data.id})
      </h1>
      <p>Lifecycle status: {data.status}</p>
      <AssetIdentity asset={data.asset} />
      {role === "owner" && detail.asset && (
        <>
          <section>
            <h2>Asset versions</h2>
            <ul>
              {detail.asset.versions.map((v) => (
                <li key={v.id}>
                  <Link to={`/admin/artwork/versions/${v.id}`}>
                    Version {v.version_number} (#{v.id})
                  </Link>
                  {" · "}
                  {v.status}
                </li>
              ))}
            </ul>
          </section>
          <ArtworkLifecycle asset={detail.asset} version={data} refresh={refresh} />
          <ArtworkAssignmentEditor asset={data.asset} version={data} refresh={refresh} />
        </>
      )}
      <h2>Reviewed policy</h2>
      {data.policy ? (
        <dl>
          <dt>Policy ID</dt>
          <dd>{data.policy.id}</dd>
          <dt>SHA-256</dt>
          <dd>{data.policy.sha256}</dd>
        </dl>
      ) : (
        <p>No reviewed policy recorded.</p>
      )}
      <ArtworkPreviews version={data} />
      <AssignmentCompositionReviews version={data} />
      <h2>Variants and derivatives</h2>
      {!data.variants.length && <EmptyState message="No variants recorded." />}
      {data.variants.map((variant) => (
        <section key={variant.id}>
          <h3>{variant.variant}</h3>
          <p>
            Master: {variant.width} × {variant.height} ·{" "}
            {variant.alpha_channel ? "Alpha" : "Opaque"}
          </p>
          <p>SHA-256: {variant.master_sha256}</p>
          <DataTable
            rows={variant.derivatives}
            emptyMessage="No derivatives recorded."
            columns={[
              { key: "slot_class", label: "Slot" },
              { key: "dimensions", label: "Dimensions", render: (d) => `${d.width} × ${d.height}` },
              { key: "format", label: "Format" },
              { key: "byte_size", label: "Bytes" },
              { key: "sha256", label: "SHA-256" },
            ]}
          />
        </section>
      ))}
      <Assignments items={data.assignments} />
      {role === "owner" && (
        <>
          <ArtworkPublication
            items={data.assignments}
            asset={data.asset}
            version={data}
            refresh={refresh}
          />
          <ArtworkAssignmentActions
            items={data.assignments}
            asset={data.asset}
            version={data}
            refresh={refresh}
          />
        </>
      )}
      <AssignmentHistory
        key={data.assignments.map((a) => `${a.id}:${a.status}`).join(",")}
        items={data.assignments}
      />
      <History items={data.lifecycleEvents} />
    </section>
  );
}

export function ArtworkAssetPage() {
  const id = routeId(useParams().id);
  return id === null ? (
    <ErrorState message="Invalid artwork asset ID." />
  ) : (
    <AssetDetail key={id} id={id} />
  );
}

export function ArtworkVersionPage() {
  const id = routeId(useParams().id);
  return id === null ? (
    <ErrorState message="Invalid artwork version ID." />
  ) : (
    <VersionDetail key={id} id={id} />
  );
}
