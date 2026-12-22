"use client";

import { useCallback, useEffect, useState } from "react";

const inFlight = new Map();

export function useOrderResource(key, load) {
  const [result, setResult] = useState(null);
  const [revision, setRevision] = useState(0);
  const reload = useCallback(() => setRevision((current) => current + 1), []);

  useEffect(() => {
    if (!key) return;
    const requestKey = key + ":" + revision;
    let request = inFlight.get(requestKey);
    if (!request) {
      request = load().finally(() => inFlight.delete(requestKey));
      inFlight.set(requestKey, request);
    }
    let active = true;
    request.then(
      (data) => {
        if (active) setResult({ key, data });
      },
      (error) => {
        if (active) setResult({ key, error });
      }
    );
    return () => {
      active = false;
    };
  }, [key, load, revision]);

  return { ...(key && result?.key === key ? result : {}), reload };
}
