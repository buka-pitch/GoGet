import { useNetworkActivity } from "../hooks/useNetworkActivity";
import { formatBytes, formatSpeedOrDash } from "../lib/format";
import type { SpeedHistory } from "../hooks/useEngine";
import type { DownloadRecord } from "../types";
import Sparkline from "./Sparkline";

interface NetworkHeaderProps {
  records: DownloadRecord[];
  speedHistory: SpeedHistory;
  tick: number;
  active: boolean;
}

export default function NetworkHeader({
  records,
  speedHistory,
  tick,
  active,
}: NetworkHeaderProps) {
  const activity = useNetworkActivity(records, speedHistory, tick, active);
  const live = activity.speed > 0;

  return (
    <header className="net-header" aria-label="Network activity">
      <div className="net-identity">
        <span
          className={`net-live-dot${live ? " is-live" : ""}`}
          aria-hidden="true"
        />
        <span className="net-title">Network</span>
      </div>

      <div className="net-wave" aria-hidden="true">
        <Sparkline
          values={activity.series}
          color="var(--accent)"
          width={160}
          height={24}
          strokeWidth={1.5}
          fillOpacity={0.14}
          showDot={false}
        />
      </div>

      <dl className="net-stats">
        <div className="net-stat net-stat-speed">
          <dt className="net-stat-label" title="Aggregate throughput">
            Speed
          </dt>
          <dd className="net-stat-value">
            {formatSpeedOrDash(activity.speed)}
          </dd>
        </div>

        <div className="net-stat net-stat-peak">
          <dt className="net-stat-label" title="Peak throughput, last 60 seconds">
            Peak
          </dt>
          <dd className="net-stat-value">
            {activity.peak === null ? "—" : `${formatBytes(activity.peak)}/s`}
          </dd>
        </div>

        <div className="net-stat net-stat-active">
          <dt className="net-stat-label" title="Transfers in progress">
            Active
          </dt>
          <dd className="net-stat-value">{activity.activeTransfers}</dd>
        </div>

        <div className="net-stat net-stat-connections">
          <dt className="net-stat-label" title="Active connections">
            Connections
          </dt>
          <dd className="net-stat-value">{activity.connections}</dd>
        </div>

        <div className="net-stat net-stat-downloaded">
          <dt className="net-stat-label" title="Downloaded, all downloads">
            Downloaded
          </dt>
          <dd className="net-stat-value">
            {formatBytes(activity.downloadedBytes)}
          </dd>
        </div>
      </dl>
    </header>
  );
}
