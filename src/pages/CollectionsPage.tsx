import React, { useState } from "react";
import { Link } from "react-router-dom";
import { apiGet, apiPost } from "../api/client";
import { useApiData } from "../api/useApiData";
import { Collection, CollectionListResponse } from "../api/types";
import { DataTable } from "../components/DataTable";
import Pagination from "../components/Pagination";
import { ErrorState } from "../components/States";
import { fmtVal } from "../components/helpers";
import { useListControls } from "../components/useListControls";

type CollectionForm = { name: string; description: string; difficulty: string };
const emptyForm: CollectionForm = { name: "", description: "", difficulty: "1" };

const CollectionsPage: React.FC = () => {
  const controls = useListControls("id");
  const [q, setQ] = useState("");
  const [form, setForm] = useState<CollectionForm>(emptyForm);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [saveMessage, setSaveMessage] = useState("");
  const params = { ...controls.params, q: q || undefined };
  const { data, loading, error, reload } = useApiData(
    () => apiGet<CollectionListResponse>("/catalog/collections", params),
    [JSON.stringify(params)],
  );

  const createCollection = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSaving(true);
    setSaveError("");
    setSaveMessage("");
    try {
      await apiPost("/catalog/collections", {
        name: form.name,
        description: form.description,
        difficulty: Number(form.difficulty),
      });
      setForm(emptyForm);
      setSaveMessage("Collection created.");
      controls.setPage(1);
      reload();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "Could not create collection.");
    } finally {
      setSaving(false);
    }
  };

  if (error && !loading) return <ErrorState message={error.message} onRetry={reload} />;
  return (
    <div>
      <h1>Collections</h1>
      {data && !data.writes_enabled && (
        <p role="status">
          Collection changes are disabled because the dedicated writer connection is not configured.
        </p>
      )}
      {data?.writes_enabled && !data.can_manage && (
        <p role="status">Collection changes require the configured owner account.</p>
      )}
      {data?.can_manage && (
        <section aria-labelledby="create-collection-heading">
          <h2 id="create-collection-heading">Create collection</h2>
          <form className="filters" onSubmit={createCollection}>
            <label>
              Name
              <input
                required
                maxLength={255}
                value={form.name}
                onChange={(event) => setForm({ ...form, name: event.target.value })}
              />
            </label>
            <label>
              Description
              <input
                required
                maxLength={255}
                value={form.description}
                onChange={(event) => setForm({ ...form, description: event.target.value })}
              />
            </label>
            <label>
              Difficulty
              <input
                required
                type="number"
                min={1}
                step={1}
                value={form.difficulty}
                onChange={(event) => setForm({ ...form, difficulty: event.target.value })}
              />
            </label>
            <button
              type="submit"
              disabled={saving || !form.name.trim() || !form.description.trim()}
            >
              {saving ? "Creating…" : "Create collection"}
            </button>
          </form>
          {saveError && <p role="alert">{saveError}</p>}
          {saveMessage && <p role="status">{saveMessage}</p>}
        </section>
      )}
      <div className="filters">
        <label className="visually-hidden" htmlFor="collections-filter-q">
          Search collections
        </label>
        <input
          id="collections-filter-q"
          aria-label="Search collections"
          placeholder="Search collections"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            controls.setPage(1);
          }}
        />
      </div>
      <DataTable<Collection>
        loading={loading}
        rows={data?.results ?? []}
        sort={controls.sort}
        direction={controls.direction}
        onSortChange={controls.onSortChange}
        emptyMessage="No collections found. The collections table is empty in this database, or no rows match the filters."
        columns={[
          { key: "id", label: "ID", sortable: true },
          {
            key: "name",
            label: "Name",
            sortable: true,
            render: (r) => <Link to={`/admin/catalog/collections/${r.id}`}>{r.name}</Link>,
          },
          { key: "status", label: "Status", render: (r) => (r.retired_at ? "Retired" : "Active") },
          { key: "difficulty", label: "Difficulty", render: (r) => fmtVal(r.difficulty) },
          { key: "description", label: "Description", render: (r) => fmtVal(r.description) },
          {
            key: "beer_count",
            label: "Member Beers",
            render: (r) => fmtVal(r.beer_count ?? r.member_count),
          },
          {
            key: "badge_holder_count",
            label: "Badge Holders",
            render: (r) => fmtVal(r.badge_holder_count),
          },
        ]}
      />
      {data && (
        <Pagination
          page={data.pagination.page}
          totalPages={data.pagination.total_pages}
          totalResults={data.pagination.total_results}
          pageSize={controls.pageSize}
          onPageChange={controls.setPage}
          onPageSizeChange={controls.onPageSizeChange}
        />
      )}
    </div>
  );
};

export default CollectionsPage;
