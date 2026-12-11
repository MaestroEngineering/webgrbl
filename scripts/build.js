// Copies src/ to dist/ and stamps a version file. No bundler needed yet.
import { cp, rm, mkdir, writeFile, readFile } from 'node:fs/promises';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
let sha = process.env.GIT_SHA || '';
if (!sha) { try { sha = execSync('git rev-parse --short HEAD', { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch { sha = 'nogit'; } }

const dist = path.join(root, 'dist');
await rm(dist, { recursive: true, force: true });
await mkdir(dist, { recursive: true });
await cp(path.join(root, 'src'), dist, { recursive: true });
await writeFile(path.join(dist, 'version.js'), `window.__WEBGRBL_VERSION__ = ${JSON.stringify(`${pkg.version}+${sha}`)};\n`);
console.log(`built dist/ (${pkg.version}+${sha})`);
