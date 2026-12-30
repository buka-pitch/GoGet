import { useNetworkActivity } from "../hooks/useNetworkActivity";
import { formatBytes, formatSpeedOrDash } from "../lib/format";
import type { SpeedHistory } from "../hooks/useEngine";
import type { DownloadRecord } from "../types";
import ThroughputGraph from "./ThroughputGraph";
import gogetMark from "../assets/goget-128.png";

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
      <div className="net-brand">
        <img
          src={gogetMark}
          alt=""
          width={22}
          height={22}
          className="net-brand-mark"
        />
        <span className="net-brand-name">GoGet</span>
      </div>

      <div className="net-identity">
        <div className="net-identity-row">
          <span
            className={`net-live-dot${live ? " is-live" : ""}`}
            aria-hidden="true"
          />
          <span className="net-title">Network overview</span>
        </div>
        <p className="net-subtitle">Aggregate throughput · last 60 s</p>
      </div>

      <div className="net-graph" aria-hidden="true">
        <ThroughputGraph values={activity.series} />
      </div>

      <dl className="net-stats" aria-label="Network stats">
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
