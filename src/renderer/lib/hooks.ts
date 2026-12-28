import { useCallback, useEffect, useRef, useState } from 'react';
import { errMsg } from './api';

export function useQuery<T>(fn: () => Promise<T>, deps: unknown[] = [], opts: { enabled?: boolean } = {}) {
  const [data, setData] = useState<T | undefined>();
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(opts.enabled !== false);
  const seq = useRef(0);
  const run = useCallback(async (silent?: boolean | unknown) => {
    const id = ++seq.current; if (silent !== true) setLoading(true);
    try { const d = await fn(); if (id === seq.current) { setData(d); setError(null); } }
    catch (e) { if (id === seq.current) setError(errMsg(e)); }
    finally { if (id === seq.current) setLoading(false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => { if (opts.enabled !== false) void run(); }, [run, opts.enabled]);
  // A spreadsheet import changes lists on other screens too: every open list refreshes itself.
  useEffect(() => { const f = () => { if (opts.enabled !== false) void run(); }; window.addEventListener('data-imported', f); return () => window.removeEventListener('data-imported', f); }, [run, opts.enabled]);
  // Changes made by other people arrive in the background: refresh every open list without a loading flash.
  useEffect(() => { const f = () => { if (opts.enabled !== false) void run(true); }; window.addEventListener('data-synced', f); return () => window.removeEventListener('data-synced', f); }, [run, opts.enabled]);
  return { data, error, loading, reload: run, setData };
}

export function useDebounced<T>(value: T, ms = 250): T {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}
