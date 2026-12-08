import { useEffect, useId, useRef, useState } from 'react';
import { formatTime } from '../../lib/format';
import type { TraceLine } from '../../lib/traces';
import type { NavItem } from './WorkspaceNav';

const W = 224;
const H = 150;
const CX = W / 2;
const CY = H / 2 + 2;
const R = 58;

interface Props {
  items: NavItem[];
  current: string;
  /** Changes whenever the coordinator publishes a new plan; each change fires a packet through the pipeline. */
  burstKey?: string | null;
  /** Newest decision per agent step, shown when the brain is expanded. */
  latest?: Map<number, TraceLine>;
}

/**
 * The swarm at a glance: six specialist agents on a ring around the
 * Coordinator, with work flowing along the pipeline and up to the hub.
 * Lit nodes are online, amber ones degraded, red badges need a person.
 * The graphic is decorative; the expanded view and the navigation list state everything in text.
 */
export function SwarmPulse({ items, current, burstKey = null, latest }: Props) {
  const [open, setOpen] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);
  const agents = items.filter((i) => i.step !== undefined).sort((a, b) => (a.step ?? 0) - (b.step ?? 0));

  useEffect(() => {
    if (!open) return;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  return (
    <>
      <div className="swarm">
        <SwarmGraph items={items} current={current} burstKey={burstKey} />
        <button type="button" className="swarm__expand" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          {open ? 'Close swarm brain' : 'Expand swarm brain'}
        </button>
      </div>
      {open && (
        <div className="swarm-brain" role="dialog" aria-label="Swarm brain">
          <div className="swarm-brain__head">
            <h2>Swarm brain</h2>
            <button ref={closeRef} type="button" className="map3d__chip" onClick={() => setOpen(false)}>
              Close
            </button>
          </div>
          <div className="swarm-brain__body">
            <div className="swarm-brain__graph">
              <SwarmGraph items={items} current={current} burstKey={burstKey} />
            </div>
            <ol className="swarm-brain__list">
              {agents.map((a) => {
                const trace = a.step !== undefined ? latest?.get(a.step) : undefined;
                return (
                  <li key={a.label} className={`swarm-brain__agent swarm-brain__agent--${a.status}`}>
                    <span className="swarm-brain__step">{a.step}</span>
                    <div>
                      <p className="swarm-brain__name">
                        {a.label} <span className="swarm-brain__status">{a.statusText}</span>
                      </p>
                      <p className="swarm-brain__trace">
                        {trace ? (
                          <>
                            <time dateTime={trace.at}>{formatTime(trace.at)}</time> {trace.text}
                          </>
                        ) : (
                          'No decisions yet.'
                        )}
                      </p>
                    </div>
                  </li>
                );
              })}
            </ol>
          </div>
        </div>
      )}
    </>
  );
}

function SwarmGraph({ items, current, burstKey }: { items: NavItem[]; current: string; burstKey: string | null }) {
  const uid = useId().replace(/:/g, '');
  const svgRef = useRef<SVGSVGElement>(null);
  const burstRef = useRef<SVGAnimateMotionElement>(null);
  const agents = items.filter((i) => i.step !== undefined).sort((a, b) => (a.step ?? 0) - (b.step ?? 0));
  const hub = agents.find((a) => a.step === 7);
  const ring = agents.filter((a) => a.step !== 7);
  const pos = (i: number) => {
    const a = -Math.PI / 2 + (i / Math.max(ring.length, 1)) * Math.PI * 2;
    return { x: CX + Math.cos(a) * R * 1.45, y: CY + Math.sin(a) * R * 0.95 };
  };
  const points = ring.map((_, i) => pos(i));
  const pipeline = points.length ? `M${points.map((p) => `${p.x},${p.y}`).join(' L')} L${CX},${CY}` : '';

  // A new plan sends one bright packet through every agent in order, lighting each as it passes.
  useEffect(() => {
    const svg = svgRef.current;
    const anim = burstRef.current;
    if (!svg || !burstKey) return;
    svg.classList.remove('is-bursting');
    void svg.getBoundingClientRect();
    svg.classList.add('is-bursting');
    if (anim && typeof anim.beginElement === 'function') anim.beginElement();
    const timer = window.setTimeout(() => svg.classList.remove('is-bursting'), 3600);
    return () => window.clearTimeout(timer);
  }, [burstKey]);

  return (
    <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} width="100%" focusable="false" aria-hidden="true">
      <defs>
        <radialGradient id={`${uid}-core`} cx="50%" cy="50%" r="50%">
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
            {next && i < points.length - 1 && <path id={`${uid}-e${i}`} className="swarm__edge" d={`M${p.x},${p.y} L${next.x},${next.y}`} />}
            <path id={`${uid}-s${i}`} className="swarm__spoke" d={`M${p.x},${p.y} L${CX},${CY}`} />
          </g>
        );
      })}
      {points.map((_, i) =>
        i < points.length - 1 ? (
          <circle key={`f${i}`} className="swarm__packet" r="2.2">
            <animateMotion dur={`${2.4 + (i % 3) * 0.4}s`} repeatCount="indefinite" begin={`${i * 0.35}s`}>
              <mpath href={`#${uid}-e${i}`} />
            </animateMotion>
          </circle>
        ) : null,
      )}
      {points.map((_, i) => (
        <circle key={`s${i}`} className="swarm__packet swarm__packet--spoke" r="1.8">
          <animateMotion dur="1.8s" repeatCount="indefinite" begin={`${i * 0.3}s`}>
            <mpath href={`#${uid}-s${i}`} />
          </animateMotion>
        </circle>
      ))}
      {pipeline && (
        <>
          <path className="swarm__pipeline" d={pipeline} />
          <circle className="swarm__burst" r="4">
            <animateMotion ref={burstRef} dur="3.2s" begin="indefinite" fill="freeze" path={pipeline} />
          </circle>
        </>
      )}
      <circle cx={CX} cy={CY} r="26" fill={`url(#${uid}-core)`} className="swarm__glow" />
      {hub && <SwarmNode x={CX} y={CY} item={hub} big active={hub.view === current} order={ring.length} />}
      {ring.map((a, i) => {
        const p = points[i];
        return p ? <SwarmNode key={a.label} x={p.x} y={p.y} item={a} active={a.view === current} order={i} /> : null;
      })}
    </svg>
  );
}

function SwarmNode({ x, y, item, big = false, active, order }: { x: number; y: number; item: NavItem; big?: boolean; active: boolean; order: number }) {
  const r = big ? 13 : 10;
  return (
    <g className={`swarm__node swarm__node--${item.status}${active ? ' is-active' : ''}`} style={{ ['--i' as string]: order }}>
      {active && <circle cx={x} cy={y} r={r + 5} className="swarm__ring" />}
      <circle cx={x} cy={y} r={r} className="swarm__disc" />
      <text x={x} y={y + 3.6} textAnchor="middle">
        {item.step}
      </text>
      {item.count ? <circle cx={x + r - 1} cy={y - r + 1} r="4" className="swarm__alert" /> : null}
    </g>
  );
}
