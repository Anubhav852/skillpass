import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { session } from "./api";

export interface LiveEvent { at: string; type: string; certificates: { id: string; certificateNumber: string; status: string }[] }

// Server-Sent Events. On every (re)connect the page refetches current state; the browser also sends
// Last-Event-ID so the server replays missed events from the ledger. Nothing is kept only in memory.
export function useLive() {
  const qc = useQueryClient();
  const [connected, setConnected] = useState(false);
  const [events, setEvents] = useState<LiveEvent[]>([]);
  useEffect(() => {
    const s = session.get();
    if (!s) return;
    const es = new EventSource(`/api/cert/stream?token=${encodeURIComponent(s.token)}`);
    es.onopen = () => { setConnected(true); void qc.invalidateQueries(); };
    es.onerror = () => setConnected(false);
    es.addEventListener("certificate", (e) => {
      const d = JSON.parse((e as MessageEvent<string>).data) as Omit<LiveEvent, "at">;
      setEvents((prev) => [{ at: new Date().toLocaleTimeString(), ...d }, ...prev].slice(0, 50));
      void qc.invalidateQueries();
    });
    return () => es.close();
  }, [qc]);
  return { connected, events };
}
