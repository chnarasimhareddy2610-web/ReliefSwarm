import { useEffect, useState } from 'react';

const KEY = 'reliefswarm.theme';

function initial(): boolean {
  try {
    return localStorage.getItem(KEY) === 'war-room';
  } catch {
    return false;
  }
}

/** Full tactical dark theme for projectors and night shifts; remembered per browser. */
export function useWarRoom(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(initial);
  useEffect(() => {
    document.documentElement.dataset.theme = on ? 'war-room' : 'light';
    try {
      localStorage.setItem(KEY, on ? 'war-room' : 'light');
    } catch {
      /* private mode: just not remembered */
    }
  }, [on]);
  return [on, setOn];
}
