import { useRef } from "react";
import {
  deriveNetworkActivity,
  type NetworkActivity,
} from "../lib/network";
import type { SpeedHistory } from "./useEngine";
import type { DownloadRecord } from "../types";

/**
 * Network activity for the header, sampled at the shared 1 Hz telemetry tick.
 * While transfers run, the snapshot is only re-derived when the tick advances,
 * so 400 ms progress events never churn the readouts. While nothing runs the
 * snapshot follows state changes directly, keeping idle values honest, and no
 * timer of its own is ever scheduled.
 */
export function useNetworkActivity(
  records: readonly DownloadRecord[],
  speedHistory: SpeedHistory,
  tick: number,
  active: boolean,
): NetworkActivity {
  const latest = useRef({ records, speedHistory });
  latest.current = { records, speedHistory };

  const sample = useRef<{ tick: number; activity: NetworkActivity } | null>(null);
  if (!active || sample.current === null || sample.current.tick !== tick) {
    sample.current = {
      tick,
      activity: deriveNetworkActivity(
        latest.current.records,
        latest.current.speedHistory,
      ),
    };
  }
  return sample.current.activity;
}
