import { useCallback, useEffect, useRef, useState } from "react";

// Keep the last snapshot visible during a refresh. Lifecycle controls remain
// locked until the refresh succeeds.
export function useArtworkDetail<T>(load: () => Promise<T>) {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);
  const generation = useRef(0);
  const invalidate = useCallback(() => {
    generation.current++;
  }, []);
  const refresh = useCallback(async () => {
    const request = ++generation.current;
    const result = await load();
    if (request === generation.current) setData(result);
  }, [load]);

  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    refresh()
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err : new Error("Could not load artwork."));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
      invalidate();
    };
  }, [refresh, attempt, invalidate]);
  return { data, loading, error, refresh, reload: () => setAttempt((n) => n + 1) };
}
