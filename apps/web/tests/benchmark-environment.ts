import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { dataRoot } from './settings'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const project = 'mediaflow-release-test'

export function switchIsolatedApi(settings: Record<string, string>) {
  execFileSync('docker', ['compose', '--file', 'deploy/compose.yml', '--env-file', join(dataRoot, `${project}.env`),
    '--project-name', project, '--profile', 'studio', 'up', '--detach', '--no-build', '--no-deps', '--wait',
    '--wait-timeout', '45', 'api'], {
    cwd: root, windowsHide: true, timeout: 60_000, env: { ...process.env, ...settings },
  })
}

export function benchmarkImages(services: string[]) {
  return Object.fromEntries(services.map(service => [service, execFileSync('docker', ['inspect', '--format', '{{.Image}}',
    `${project}-${service}-1`], { encoding: 'utf8', windowsHide: true, timeout: 10_000 }).trim()]))
}

export function benchmarkHost() {
  return execFileSync('docker', ['info', '--format', '{{.ServerVersion}} / {{.Architecture}} / {{.NCPU}} CPUs / {{.MemTotal}} bytes'], {
    encoding: 'utf8', windowsHide: true, timeout: 10_000,
  }).trim()
}
