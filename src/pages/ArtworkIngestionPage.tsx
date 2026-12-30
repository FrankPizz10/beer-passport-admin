import React, { useEffect, useRef, useState } from "react";
import { Link, useOutletContext } from "react-router-dom";
import {
  ArtworkTheme,
  InventoryArtwork,
  ReviewedPolicy,
  getArtworkPolicy,
  ingestArtwork,
  registerArtworkPolicy,
} from "../api/artwork";
import {
  findPolicyVersions,
  parseInventory,
  policyThemes,
  prepareArtwork,
} from "../api/artworkPackage";

const label = (theme: ArtworkTheme) => theme[0].toUpperCase() + theme.slice(1);
const message = (error: unknown) =>
  error instanceof Error ? error.message : "Artwork request failed.";
const validId = (value: string) => /^[1-9]\d*$/.test(value) && Number(value) <= 2147483647;

export function ArtworkIngestionPage() {
  const role = useOutletContext<{ role: string } | undefined>()?.role;
  return role === "owner" ? <OwnerWorkspace /> : <p>Owner access is required.</p>;
}

function OwnerWorkspace() {
  const [digest, setDigest] = useState("");
  const [policyId, setPolicyId] = useState("");
  const [policy, setPolicy] = useState<ReviewedPolicy | null>(null);
  const [entries, setEntries] = useState<InventoryArtwork[] | null>(null);
  const [files, setFiles] = useState<Partial<Record<ArtworkTheme, File>>>({});
  const [phase, setPhase] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [locked, setLocked] = useState(false);
  const [matches, setMatches] = useState<{ assetId: number; versionId: number }[]>([]);
  const [result, setResult] = useState<{
    assetId: number;
    versionId: number;
    reused: boolean;
  } | null>(null);
  const [fileKey, setFileKey] = useState(0);
  const busy = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (!phase && !locked) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [phase, locked]);

  function resetPackage() {
    setEntries(null);
    setFiles({});
    setFileKey((n) => n + 1);
    setResult(null);
    setMatches([]);
  }

  async function loadPolicy(register: boolean) {
    if (busy.current || locked) return;
    setError("");
    setNotice("");
    if (register ? !/^[a-f0-9]{64}$/.test(digest.trim()) : !validId(policyId.trim())) {
      setError(
        register ? "Enter a lowercase 64-character SHA-256 digest." : "Enter a valid policy ID.",
      );
      return;
    }
    busy.current = true;
    setPhase(register ? "Registering policy…" : "Loading policy…");
    try {
      let id = Number(policyId);
      if (register) {
        const registered = await registerArtworkPolicy(digest.trim());
        id = registered.id;
        if (mounted.current) setPolicyId(String(id));
      }
      const loaded = await getArtworkPolicy(id);
      policyThemes(loaded);
      if (mounted.current) {
        setPolicy(loaded);
        resetPackage();
        setNotice(register ? "Registered policy loaded." : "Registered policy loaded.");
      }
    } catch (e) {
      if (mounted.current) {
        setPolicy(null);
        resetPackage();
        setError(message(e));
      }
    } finally {
      busy.current = false;
      if (mounted.current) setPhase("");
    }
  }

  async function readManifest(file?: File) {
    setEntries(null);
    setError("");
    setResult(null);
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) {
      setError("Inventory manifest exceeds the 10 MiB local limit.");
      return;
    }
    busy.current = true;
    setPhase("Reading inventory…");
    try {
      const parsed = parseInventory(await file.text());
      if (mounted.current) setEntries(parsed);
    } catch {
      if (mounted.current) setError("Choose a valid inventory v1 JSON manifest.");
    } finally {
      busy.current = false;
      if (mounted.current) setPhase("");
    }
  }

  async function checkLibrary() {
    if (!policy || busy.current) return;
    busy.current = true;
    setPhase("Checking library…");
    setError("");
    setNotice("");
    setMatches([]);
    try {
      const found = await findPolicyVersions(policy);
      if (mounted.current) {
        setMatches(found);
        setLocked(found.length === 0);
        setNotice(
          found.length
            ? "A matching version already exists. Inspect it before taking further action."
            : "No matching version found in the library. An earlier request may still be running. You may explicitly retry after reviewing this state.",
        );
        // Keep submission locked until the owner explicitly acknowledges the check.
      }
    } catch {
      if (mounted.current) {
        setLocked(true);
        setError("Library state could not be verified. Check again before retrying.");
      }
    } finally {
      busy.current = false;
      if (mounted.current) setPhase("");
    }
  }

  async function submit() {
    if (!policy || !entries || busy.current || locked || matches.length || result) return;
    busy.current = true;
    setError("");
    setNotice("");
    setPhase("Validating and preparing masters…");
    let sent = false;
    try {
      const submissions = await prepareArtwork(policy, entries, files);
      setPhase("Checking library…");
      const existing = await findPolicyVersions(policy);
      if (existing.length) {
        setMatches(existing);
        setNotice("A matching version already exists. Inspect it before taking further action.");
        return;
      }
      if (!mounted.current) return;
      setPhase("Submitting artwork. Keep this page open until the request finishes…");
      sent = true;
      const outcome = await ingestArtwork(policy.id, submissions);
      if (mounted.current) {
        setResult(outcome);
        setFiles({});
        setFileKey((n) => n + 1);
        setNotice(outcome.reused ? "Existing version reused." : "Draft created.");
      }
    } catch (e) {
      if (mounted.current) {
        setError(message(e));
        if (sent) {
          setLocked(true);
          setNotice("The outcome may be uncertain. Check the library before considering a retry.");
        }
      }
    } finally {
      busy.current = false;
      if (mounted.current) setPhase("");
    }
  }

  return (
    <section>
      <Link to="/admin/artwork">Back to Artwork Library</Link>
      <h1>Register policy and ingest artwork</h1>
      <p>
        Registration selects a deployment-reviewed digest. The server determines which policies are
        trusted. Ingestion creates or reuses a draft version.
      </p>
      <fieldset disabled={!!phase || locked}>
        <legend>Reviewed policy</legend>
        <label>
          Reviewed document SHA-256
          <input value={digest} onChange={(e) => setDigest(e.target.value)} autoComplete="off" />
        </label>
        <button type="button" onClick={() => loadPolicy(true)}>
          Register digest
        </button>
        <label>
          Registered policy ID
          <input
            value={policyId}
            onChange={(e) => setPolicyId(e.target.value)}
            inputMode="numeric"
          />
        </label>
        <button type="button" onClick={() => loadPolicy(false)}>
          Inspect policy
        </button>
      </fieldset>
      {policy && (
        <>
          <section>
            <h2>Policy #{policy.id}</h2>
            <p>
              {policy.document.artwork.identity} · {policy.document.artwork.title} ·{" "}
              {policy.document.artwork.role}
            </p>
            <p>SHA-256: {policy.sha256}</p>
            <p>
              Provenance:{" "}
              {policy.document.artwork.provenance.kind === "owner_confirmed"
                ? "Owner-confirmed"
                : "Licensed"}{" "}
              · {policy.document.artwork.provenance.sourceId}
            </p>
            <ul>
              {policyThemes(policy).map((theme) => {
                const rule = policy.document.artwork.variants[theme]!;
                const slot = policy.document.slots[rule.slot];
                return (
                  <li key={theme}>
                    {label(theme)} · {rule.slot} · {slot.width} × {slot.height} · {rule.sha256}
                  </li>
                );
              })}
            </ul>
          </section>
          <fieldset disabled={!!phase || locked || !!result || matches.length > 0} key={fileKey}>
            <legend>Artwork package</legend>
            <label>
              Inventory v1 manifest
              <input
                type="file"
                accept=".json,application/json"
                onChange={(e) => readManifest(e.target.files?.[0])}
              />
            </label>
            {entries && <p>Inventory loaded.</p>}
            {policyThemes(policy).map((theme) => (
              <label key={theme}>
                {label(theme)} master (maximum 16 MiB)
                <input
                  type="file"
                  accept=".png,.jpg,.jpeg,.webp"
                  onChange={(e) => setFiles((old) => ({ ...old, [theme]: e.target.files?.[0] }))}
                />
              </label>
            ))}
            <button
              type="button"
              disabled={!entries || policyThemes(policy).some((t) => !files[t])}
              onClick={submit}
            >
              Submit artwork
            </button>
          </fieldset>
        </>
      )}
      {phase && <p role="status">{phase}</p>}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {result && (
        <p>
          <Link to={`/admin/artwork/assets/${result.assetId}`}>
            Inspect asset #{result.assetId}
          </Link>
          {" · "}
          <Link to={`/admin/artwork/versions/${result.versionId}`}>
            Inspect version #{result.versionId}
          </Link>
        </p>
      )}
      {matches.map((m) => (
        <p key={m.versionId}>
          <Link to={`/admin/artwork/assets/${m.assetId}`}>Asset #{m.assetId}</Link>
          {" · "}
          <Link to={`/admin/artwork/versions/${m.versionId}`}>Version #{m.versionId}</Link>
        </p>
      ))}
      {locked && (
        <button type="button" disabled={!!phase} onClick={checkLibrary}>
          Check library state
        </button>
      )}
      {locked && notice.startsWith("No matching version") && !phase && (
        <button
          type="button"
          onClick={() => {
            setLocked(false);
            setNotice("Retry enabled. Submit explicitly when ready.");
          }}
        >
          Enable manual retry
        </button>
      )}
    </section>
  );
}
