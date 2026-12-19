#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { cp, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const output = path.join(root, 'aurora.mcpb')
execFileSync('pnpm', ['build'], { cwd: root, stdio: 'inherit' })

// A directory inside the checkout inherits its pnpm workspace. A production
// install there prunes the developer's tools and leaves the bundle empty.
const staging = await mkdtemp(path.join(tmpdir(), 'aurora-mcpb-'))
try {
  await cp(path.join(root, 'mcpb/manifest.json'), path.join(staging, 'manifest.json'))
  for (const name of ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'LICENSE', 'NOTICE', 'dist']) {
    await cp(path.join(root, name), path.join(staging, name), { recursive: true })
  }
  // Keep the archive portable without pnpm store links.
  execFileSync('pnpm', ['install', '--prod', '--frozen-lockfile', '--ignore-scripts', '--node-linker=hoisted'], {
    cwd: staging,
    stdio: 'inherit',
    env: { ...process.env, NODE_ENV: 'production' },
  })
  execFileSync(process.execPath, ['--input-type=module', '-e', "await import('./dist/server.js'); await import('./dist/http.js')"], { cwd: staging })
  await rm(output, { force: true })
  execFileSync('zip', ['-r', '-q', output, 'manifest.json', 'package.json', 'LICENSE', 'NOTICE', 'dist', 'node_modules'], {
    cwd: staging,
    stdio: 'inherit',
  })
} finally {
  await rm(staging, { recursive: true, force: true })
}
process.stderr.write(`Wrote ${output}\n`)
