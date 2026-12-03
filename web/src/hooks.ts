import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { ApiClient, Loaded } from "./api/client.ts";

export const ApiContext = createContext<ApiClient | null>(null);

export function useApi(): ApiClient {
  const api = useContext(ApiContext);
  if (!api) throw new Error("the API client is not provided");
  return api;
}

export type Polled<T> = {
  /** The newest answer. */
  latest: Loaded<T> | null;
  /** The newest successful data, kept while a later read fails. */
  data: T | null;
  refresh(): void;
};

/**
 * Reads now, then every `intervalMs` while the page is visible (and again when it becomes
 * visible). The panel reads every 15 s; so does the site.
 */
export function usePolled<T>(load: () => Promise<Loaded<T>>, key: string, intervalMs = 15_000): Polled<T> {
  const [latest, setLatest] = useState<Loaded<T> | null>(null);
  const [data, setData] = useState<T | null>(null);
  const loadRef = useRef(load);
  loadRef.current = load;
  const generation = useRef(0);

  const run = useCallback(() => {
    const mine = ++generation.current;
    void loadRef.current().then((result) => {
      if (mine !== generation.current) return;
      setLatest(result);
      if (result.kind === "ok") setData(result.data);
    });
  }, []);

  useEffect(() => {
    setLatest(null);
    setData(null);
    run();
    const timer = setInterval(() => {
      if (typeof document === "undefined" || document.visibilityState === "visible") run();
    }, intervalMs);
    const onVisible = () => {
      if (document.visibilityState === "visible") run();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      generation.current++;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [key, intervalMs, run]);

  return { latest, data, refresh: run };
}

/** The current time, ticking (for "updated 8 s ago"). */
export function useNow(intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}
