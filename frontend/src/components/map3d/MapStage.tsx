import { lazy, Suspense, useState, type ReactNode } from 'react';
import type { SceneInput } from './scene';
import { supportsWebGL } from './scene';

// Loaded on demand: the 3D engine is only downloaded when a 3D map is shown.
const Map3D = lazy(() => import('./Map3D'));

type Mode = '3d' | 'flat';
const PREF_KEY = 'reliefswarm.map-mode';

function initialMode(): Mode {
  if (!supportsWebGL()) return 'flat';
  try {
    return localStorage.getItem(PREF_KEY) === 'flat' ? 'flat' : '3d';
  } catch {
    return '3d';
  }
}

interface MapStageProps extends SceneInput {
  height: number;
  onSelect?: (siteId: string) => void;
  onSelectVehicle?: (vehicleId: string | null) => void;
  followVehicleId?: string | null;
  hud?: ReactNode;
  /** The flat (2D) map: used when the reader picks it, when WebGL is missing, or if the 3D basemap fails. */
  flat: ReactNode;
}

/**
 * One map slot with two renderings: the 3D command view (default where the
 * browser supports WebGL) and the flat 2D map. The switch is a pair of
 * toggle buttons; the choice is remembered per browser.
 */
export function MapStage({ height, flat, ...scene }: MapStageProps) {
  const [capable] = useState(supportsWebGL);
  const [mode, setMode] = useState<Mode>(initialMode);
  const [failure, setFailure] = useState<string | null>(null);
  const show3d = capable && mode === '3d' && !failure;

  const choose = (next: Mode) => {
    setMode(next);
    if (next === '3d') setFailure(null);
    try {
      localStorage.setItem(PREF_KEY, next);
    } catch {
      /* private mode: preference just isn't remembered */
    }
  };

  return (
    <div className="map-stage">
      {capable && (
        <div className="map-stage__switch" role="group" aria-label="Map style">
          <button type="button" aria-pressed={show3d} onClick={() => choose('3d')}>
            3D
          </button>
          <button type="button" aria-pressed={!show3d} onClick={() => choose('flat')}>
            Flat
          </button>
        </div>
      )}
      {show3d ? (
        <Suspense fallback={<div className="map3d map3d--loading" style={{ height }} />}>
          <Map3D height={height} onFail={setFailure} {...scene} />
        </Suspense>
      ) : (
        flat
      )}
      {failure && mode === '3d' && <p className="field-hint">3D view unavailable ({failure}); showing the flat map.</p>}
    </div>
  );
}
