import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { SSEMonitoringEvent } from "./types";

export function useMonitoringSSE(enabled: boolean, onEvent?: (ev: SSEMonitoringEvent) => void) {
  const qc = useQueryClient();
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    if (!enabled) {
      setConnected(false);
      return;
    }

    const es = new EventSource("/api/v1/events", { withCredentials: true });

    es.onopen = () => setConnected(true);
    es.onerror = () => setConnected(false);

    const handleMonitoring = (e: MessageEvent) => {
      try {
        const parsed = JSON.parse(e.data) as SSEMonitoringEvent;
        qc.invalidateQueries({ queryKey: ["dashboard-summary"] });
        if (parsed.entity === "report") {
          qc.invalidateQueries({ queryKey: ["reports"] });
        } else {
          qc.invalidateQueries({ queryKey: ["areas"] });
        }
        onEvent?.(parsed);
      } catch {
        // ignore malformed payload
      }
    };

    es.addEventListener("monitoring", handleMonitoring);

    return () => {
      es.removeEventListener("monitoring", handleMonitoring);
      es.close();
      setConnected(false);
    };
  }, [enabled, qc, onEvent]);

  return { connected };
}
