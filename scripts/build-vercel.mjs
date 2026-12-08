// Builds a Vercel deployment with the Build Output API (v3):
//   .vercel/output/static            → the React UI (Vite build)
//   .vercel/output/functions/api.func → the Express API + agents, bundled into one ESM file
// Usage: node scripts/build-vercel.mjs   (then: vercel deploy --prebuilt)
import { execSync } from 'node:child_process';
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const out = path.join(root, '.vercel/output');
const func = path.join(out, 'functions/api.func');
const run = (cmd, cwd) => execSync(cmd, { cwd, stdio: 'inherit' });

rmSync(out, { recursive: true, force: true });

// 1. Frontend: type-check and build.
run('npm run build', path.join(root, 'frontend'));
cpSync(path.join(root, 'frontend/dist'), path.join(out, 'static'), { recursive: true });

// 2. Backend: one self-contained ESM bundle (CommonJS dependencies get a real `require`).
const esbuild = createRequire(path.join(root, 'backend/package.json'))('esbuild');
await esbuild.build({
  entryPoints: [path.join(root, 'backend/src/serverless.ts')],
  outfile: path.join(func, 'index.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  minify: false,
  sourcemap: false,
  legalComments: 'none',
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  logLevel: 'warning',
});
cpSync(path.join(root, 'data/datasets/reliefaid/Kartal_A1.json'), path.join(func, 'data/reliefaid/Kartal_A1.json'));
writeFileSync(
  path.join(func, '.vc-config.json'),
  JSON.stringify(
    { runtime: 'nodejs22.x', handler: 'index.mjs', launcherType: 'Nodejs', shouldAddHelpers: false, supportsResponseStreaming: true, maxDuration: 300 },
    null,
    2,
  ),
);

// 3. Routing: API and health to the function, hashed assets cached forever, SPA fallback.
const { cspHeaderValue } = await import('../backend/src/http/csp.ts');
const securityHeaders = {
  'Content-Security-Policy': cspHeaderValue(),
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'Cross-Origin-Opener-Policy': 'same-origin',
  // Push-to-talk needs the microphone on this origin only; nothing else is used.
  'Permissions-Policy': 'microphone=(self), camera=(), geolocation=(), payment=(), usb=()',
};
writeFileSync(
  path.join(out, 'config.json'),
  JSON.stringify(
    {
      version: 3,
      routes: [
        { src: '^/(api(?:/.*)?|health)$', dest: '/api' },
        { src: '^/assets/(.*)$', headers: { 'Cache-Control': 'public, max-age=31536000, immutable', ...securityHeaders }, continue: true },
        { src: '^/(.*)$', headers: securityHeaders, continue: true },
        { handle: 'filesystem' },
        { src: '^/(.*)$', dest: '/index.html' },
      ],
    },
    null,
    2,
  ),
);
mkdirSync(out, { recursive: true });
console.log(`Vercel output ready in ${path.relative(root, out)}`);
