"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export type AutosaveState = "idle" | "pending" | "saving" | "saved" | "error";

export function useAutosave<T>(
  value: T,
  onSave: (value: T) => Promise<void>,
  delay = 1200,
  enabled = true,
) {
  const [state, setState] = useState<AutosaveState>("idle");
  const first = useRef(true);
  const latestValue = useRef(value);
  const timer = useRef<number | null>(null);
  const saveQueue = useRef(Promise.resolve());
  const saveSequence = useRef(0);

  latestValue.current = value;

  const saveNow = useCallback(async (valueToSave = latestValue.current) => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }

    const sequence = ++saveSequence.current;
    setState("saving");
    const save = saveQueue.current.then(async () => {
      await onSave(valueToSave);
    });
    saveQueue.current = save.catch(() => undefined);

    try {
      await save;
      if (sequence === saveSequence.current) setState("saved");
    } catch (error) {
      if (sequence === saveSequence.current) setState("error");
      throw error;
    }
  }, [onSave]);

  useEffect(() => {
    if (!enabled) {
      if (timer.current !== null) {
        window.clearTimeout(timer.current);
        timer.current = null;
      }
      return;
    }
    if (first.current) {
      first.current = false;
      return;
    }
    setState("pending");
    timer.current = window.setTimeout(() => {
      timer.current = null;
      void saveNow(latestValue.current).catch(() => undefined);
    }, delay);
    return () => {
      if (timer.current !== null) {
        window.clearTimeout(timer.current);
        timer.current = null;
      }
    };
  }, [value, delay, enabled, saveNow]);

  return { state, saveNow };
}
