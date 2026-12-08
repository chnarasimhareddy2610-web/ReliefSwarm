/** Content Security Policy for the bundled UI: own origin plus Google Maps, OSM raster tiles and OpenFreeMap vector tiles (3D view). */
export const CSP_DIRECTIVES = {
  defaultSrc: ["'self'"],
  scriptSrc: ["'self'", 'https://maps.googleapis.com'],
  styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
  fontSrc: ["'self'", 'https://fonts.gstatic.com'],
  imgSrc: [
    "'self'",
    'data:',
    'blob:',
    'https://tile.openstreetmap.org',
    'https://tiles.openfreemap.org',
    'https://*.googleapis.com',
    'https://*.gstatic.com',
    'https://*.ggpht.com',
  ],
  connectSrc: ["'self'", 'https://tiles.openfreemap.org', 'https://maps.googleapis.com', 'https://*.googleapis.com'],
  workerSrc: ["'self'", 'blob:'],
  frameAncestors: ["'none'"],
  objectSrc: ["'none'"],
};

const kebab = (key: string) => key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

/** The same policy as one header value, for hosts that serve the UI without Express (Vercel static output). */
export function cspHeaderValue(): string {
  return Object.entries(CSP_DIRECTIVES)
    .map(([key, values]) => `${kebab(key)} ${values.join(' ')}`)
    .join('; ');
}
