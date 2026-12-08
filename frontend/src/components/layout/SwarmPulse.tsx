import type { NavItem } from './WorkspaceNav';

const W = 224;
const H = 150;
const CX = W / 2;
const CY = H / 2 + 2;
const R = 58;

/**
 * The swarm at a glance: six specialist agents on a ring around the
 * Coordinator, with work flowing along the pipeline and up to the hub.
 * Lit nodes are online, amber ones degraded, red badges need a person.
 * Decorative — the navigation list beside it states every agent's status in text.
 */
export function SwarmPulse({ items, current }: { items: NavItem[]; current: string }) {
  const agents = items.filter((i) => i.step !== undefined).sort((a, b) => (a.step ?? 0) - (b.step ?? 0));
  const hub = agents.find((a) => a.step === 7);
  const ring = agents.filter((a) => a.step !== 7);
  const pos = (i: number) => {
    const a = -Math.PI / 2 + (i / Math.max(ring.length, 1)) * Math.PI * 2;
    return { x: CX + Math.cos(a) * R * 1.45, y: CY + Math.sin(a) * R * 0.95 };
  };
  const points = ring.map((_, i) => pos(i));

  return (
    <div className="swarm" aria-hidden="true">
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" focusable="false">
        <defs>
          <radialGradient id="swarm-core" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#7cf2ff" />
            <stop offset="60%" stopColor="#3a7bff" />
            <stop offset="100%" stopColor="#3a7bff" stopOpacity="0" />
          </radialGradient>
        </defs>
        {/* Pipeline ring 1 → 6 and spokes to the coordinator. */}
        {points.map((p, i) => {
          const next = points[(i + 1) % points.length];
          return (
            <g key={i}>
              {next && i < points.length - 1 && <path id={`swarm-e${i}`} className="swarm__edge" d={`M${p.x},${p.y} L${next.x},${next.y}`} />}
              <path id={`swarm-s${i}`} className="swarm__spoke" d={`M${p.x},${p.y} L${CX},${CY}`} />
            </g>
          );
        })}
        {points.map((_, i) =>
          i < points.length - 1 ? (
            <circle key={`f${i}`} className="swarm__packet" r="2.2">
              <animateMotion dur={`${2.4 + (i % 3) * 0.4}s`} repeatCount="indefinite" begin={`${i * 0.35}s`}>
                <mpath href={`#swarm-e${i}`} />
              </animateMotion>
            </circle>
          ) : null,
        )}
        {points.map((_, i) => (
          <circle key={`s${i}`} className="swarm__packet swarm__packet--spoke" r="1.8">
            <animateMotion dur="1.8s" repeatCount="indefinite" begin={`${i * 0.3}s`}>
              <mpath href={`#swarm-s${i}`} />
            </animateMotion>
          </circle>
        ))}
        <circle cx={CX} cy={CY} r="26" fill="url(#swarm-core)" className="swarm__glow" />
        {hub && <SwarmNode x={CX} y={CY} item={hub} big active={hub.view === current} />}
        {ring.map((a, i) => {
          const p = points[i];
          return p ? <SwarmNode key={a.label} x={p.x} y={p.y} item={a} active={a.view === current} /> : null;
        })}
      </svg>
    </div>
  );
}

function SwarmNode({ x, y, item, big = false, active }: { x: number; y: number; item: NavItem; big?: boolean; active: boolean }) {
  const r = big ? 13 : 10;
  return (
    <g className={`swarm__node swarm__node--${item.status}${active ? ' is-active' : ''}`}>
      {active && <circle cx={x} cy={y} r={r + 5} className="swarm__ring" />}
      <circle cx={x} cy={y} r={r} />
      <text x={x} y={y + 3.6} textAnchor="middle">
        {item.step}
      </text>
      {item.count ? <circle cx={x + r - 1} cy={y - r + 1} r="4" className="swarm__alert" /> : null}
    </g>
  );
}
