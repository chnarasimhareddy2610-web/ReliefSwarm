// Creates solver/.venv and installs Google OR-Tools into it (no account or key needed).
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const venv = path.join(root, 'solver/.venv');
const python = process.env.PYTHON ?? (process.platform === 'win32' ? 'python' : 'python3');
execFileSync(python, ['-m', 'venv', venv], { stdio: 'inherit' });
const pip = path.join(venv, process.platform === 'win32' ? 'Scripts/pip' : 'bin/pip');
execFileSync(pip, ['install', '-r', path.join(root, 'solver/requirements.txt')], { stdio: 'inherit' });
console.log('OR-Tools installed in solver/.venv — the backend will use it automatically.');
