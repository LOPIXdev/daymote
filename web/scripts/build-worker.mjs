import { createHash } from 'node:crypto'
import { readFile, readdir, writeFile } from 'node:fs/promises'

// Vite has already emitted content-hashed public assets. Pin the shell and worker
// logic to the same version so an interrupted upgrade leaves the old shell usable.
const dist = new URL('../dist/', import.meta.url)
const assets = (await readdir(new URL('assets/', dist))).filter(name => /\.(js|css|webp|woff2)$/.test(name)).sort()
const shell = ['index.html', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png', ...assets.map(name => 'assets/' + name)]
const worker = await readFile(new URL('worker.js', import.meta.url), 'utf8')
const hash = createHash('sha256').update(worker)
for (const path of shell) hash.update(path).update(await readFile(new URL(path, dist)))
const version = hash.digest('hex').slice(0, 16)
await writeFile(new URL('sw.js', dist), 'const CACHE = "daymote-shell-' + version + '"\nconst SHELL = ' + JSON.stringify(shell.map(path => '/' + path)) + '\n' + worker)
