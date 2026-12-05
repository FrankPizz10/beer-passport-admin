import React, { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { apiDelete, apiGet, apiPost, apiPut } from "../api/client";
import { useApiData } from "../api/useApiData";
import { CollectionDetail, CollectionHistoryResponse } from "../api/types";
import { DataTable } from "../components/DataTable";
import Pagination from "../components/Pagination";
import { ErrorState, Loading } from "../components/States";
import { fmtVal } from "../components/helpers";
import { useListControls } from "../components/useListControls";

type CollectionForm = { name: string; description: string; difficulty: string };
type MemberTableRow = { id: number; beer_id?: number; name: string };

const CollectionDetailPage: React.FC = () => {
  const { id } = useParams();
  const controls = useListControls("id");
  const historyControls = useListControls("id");
  const [form, setForm] = useState<CollectionForm>({ name: "", description: "", difficulty: "1" });
  const [beerId, setBeerId] = useState("");
  const [saving, setSaving] = useState(false);
  const [removingBeerId, setRemovingBeerId] = useState<number | null>(null);
  const [mutationError, setMutationError] = useState("");
  const [mutationMessage, setMutationMessage] = useState("");
  const { data, loading, error, reload } = useApiData(
    () => apiGet<CollectionDetail>(`/catalog/collections/${id}`, controls.params),
    [id, JSON.stringify(controls.params)],
  );
  const history = useApiData<CollectionHistoryResponse>(
    () =>
      apiGet<CollectionHistoryResponse>(
        `/catalog/collections/${id}/history`,
        historyControls.params,
      ),
    [id, JSON.stringify(historyControls.params)],
  );

  useEffect(() => {
    if (!data) return;
    setForm({
      name: data.name,
      description: data.description ?? "",
      difficulty: String(data.difficulty ?? 1),
    });
  }, [data]);

  const runMutation = async (action: () => Promise<unknown>, message: string) => {
    setSaving(true);
    setMutationError("");
    setMutationMessage("");
    try {
      await action();
      setMutationMessage(message);
      reload();
      history.reload();
    } catch (err) {
      setMutationError(err instanceof Error ? err.message : "The collection change failed.");
    } finally {
      setSaving(false);
    }
  };

  const saveCollection = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!id) return;
    await runMutation(
      () =>
        apiPut(`/catalog/collections/${id}`, {
          name: form.name,
          description: form.description,
          difficulty: Number(form.difficulty),
        }),
      "Collection updated.",
    );
  };

  const addBeer = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!id || !Number.isSafeInteger(Number(beerId)) || Number(beerId) < 1) return;
    await runMutation(
      () => apiPost(`/catalog/collections/${id}/members`, { beer_id: Number(beerId) }),
      "Beer added to collection.",
    );
    setBeerId("");
  };

  const removeBeer = async (memberBeerId: number) => {
    if (!id) return;
    setRemovingBeerId(memberBeerId);
    setMutationError("");
    setMutationMessage("");
    try {
      await apiDelete(`/catalog/collections/${id}/members/${memberBeerId}`);
      setMutationMessage("Beer removed. Earned badges and the audit history are preserved.");
      reload();
      history.reload();
    } catch (err) {
      setMutationError(err instanceof Error ? err.message : "Could not remove the beer.");
    } finally {
      setRemovingBeerId(null);
    }
  };

  const retireCollection = async () => {
    if (
      !id ||
      !window.confirm(
        "Retire this collection? Its member list and earned badges will be preserved.",
      )
    )
      return;
    await runMutation(
      () => apiPost(`/catalog/collections/${id}/retire`),
      "Collection retired. Its history and earned badges remain preserved.",
    );
  };

  if (loading) return <Loading />;
  if (error) return <ErrorState message={error.message} onRetry={reload} />;
  if (!data) return <ErrorState message="Collection not found" onRetry={reload} />;
  const members = data.beers ?? [];
  const rows: MemberTableRow[] = members.map((row) => ({
    id: row.id,
    beer_id: row.beer?.id,
    name: row.beer?.name ?? "Missing beer record",
  }));
  const canEdit = data.can_manage && !data.retired_at;

  return (
    <div>
      <h1>{data.name}</h1>
      <div className="detail-grid">
        <div>
          <span className="field-label">ID</span>
          {data.id}
        </div>
        <div>
          <span className="field-label">Status</span>
          {data.retired_at ? "Retired" : "Active"}
        </div>
        <div>
          <span className="field-label">Difficulty</span>
          {fmtVal(data.difficulty)}
        </div>
        <div>
          <span className="field-label">Description</span>
          {fmtVal(data.description)}
        </div>
        {data.badge_holder_count != null && (
          <div>
            <span className="field-label">Badge holders</span>
            {data.badge_holder_count}
          </div>
        )}
      </div>
      {!data.writes_enabled && (
        <p role="status">
          Collection changes are disabled because the dedicated writer connection is not configured.
        </p>
      )}
      {data.writes_enabled && !data.can_manage && (
        <p role="status">Collection changes require the configured owner account.</p>
      )}
      {data.retired_at && (
        <p role="status">
          Retired collections are read-only and no longer contribute to new progress.
        </p>
      )}
      {mutationError && <p role="alert">{mutationError}</p>}
      {mutationMessage && <p role="status">{mutationMessage}</p>}

      {canEdit && (
        <section aria-labelledby="edit-collection-heading">
          <h2 id="edit-collection-heading">Edit collection</h2>
          <form className="filters" onSubmit={saveCollection}>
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
              {saving ? "Saving…" : "Save collection"}
            </button>
          </form>
        </section>
      )}

      <h2>Member beers</h2>
      {canEdit && (
        <form className="filters" onSubmit={addBeer}>
          <label>
            Beer ID
            <input
              required
              type="number"
              min={1}
              step={1}
              value={beerId}
              onChange={(event) => setBeerId(event.target.value)}
            />
          </label>
          <button type="submit" disabled={saving || !beerId}>
            Add beer
          </button>
        </form>
      )}
      <DataTable<MemberTableRow>
        rows={rows}
        emptyMessage="This collection has no member beers."
        columns={[
          { key: "id", label: "Membership row" },
          {
            key: "name",
            label: "Beer",
            render: (row) =>
              row.beer_id ? (
                <Link to={`/admin/catalog/beers/${row.beer_id}`}>{row.name}</Link>
              ) : (
                row.name
              ),
          },
          ...(canEdit
            ? [
                {
                  key: "actions",
                  label: "Actions",
                  render: (row: MemberTableRow) => (
                    <button
                      type="button"
                      disabled={removingBeerId === row.beer_id || row.beer_id == null}
                      onClick={() => row.beer_id && removeBeer(row.beer_id)}
                      aria-label={`Remove ${row.name} from collection`}
                    >
                      {removingBeerId === row.beer_id ? "Removing…" : "Remove"}
                    </button>
                  ),
                },
              ]
            : []),
        ]}
      />
      {data.pagination && (
        <Pagination
          page={data.pagination.page}
          totalPages={data.pagination.total_pages}
          totalResults={data.pagination.total_results}
          pageSize={controls.pageSize}
          onPageChange={controls.setPage}
          onPageSizeChange={controls.onPageSizeChange}
        />
      )}

      {canEdit && (
        <section aria-labelledby="retire-collection-heading">
          <h2 id="retire-collection-heading">Retire collection</h2>
          <p>
            Retirement hides this collection from new progress. The collection record, members,
            history, and earned badges remain.
          </p>
          <button type="button" disabled={saving} onClick={retireCollection}>
            Retire collection
          </button>
        </section>
      )}

      <section aria-labelledby="collection-history-heading">
        <h2 id="collection-history-heading">Change history</h2>
        {history.error && !history.loading && (
          <ErrorState message={history.error.message} onRetry={history.reload} />
        )}
        {history.data?.results?.length === 0 && <p>No changes have been recorded.</p>}
        {history.data?.results?.map((event) => (
          <article key={event.id}>
            <h3>{event.action.replace(/_/g, " ")}</h3>
            <p>
              {new Date(event.created_at).toLocaleString()} · {event.actor_name}
            </p>
            <details>
              <summary>Before and after</summary>
              <strong>Before</strong>
              <pre>{JSON.stringify(event.before_data, null, 2)}</pre>
              <strong>After</strong>
              <pre>{JSON.stringify(event.after_data, null, 2)}</pre>
            </details>
          </article>
        ))}
        {history.data && (
          <Pagination
            page={history.data.pagination.page}
            totalPages={history.data.pagination.total_pages}
            totalResults={history.data.pagination.total_results}
            pageSize={historyControls.pageSize}
            onPageChange={historyControls.setPage}
            onPageSizeChange={historyControls.onPageSizeChange}
          />
        )}
      </section>
    </div>
  );
};

export default CollectionDetailPage;
