import { useEffect, useState } from "react";

/**
 * A 1 Hz clock used only for speed/ETA readouts. It does not run while
 * nothing is downloading, so an idle app schedules no repeated work.
 */
export function useTelemetryTick(active: boolean): number {
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => setTick((value) => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, [active]);

  return tick;
}
