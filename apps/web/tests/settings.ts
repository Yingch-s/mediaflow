import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const dataRoot = process.env.MEDIAFLOW_DATA_ROOT ?? fileURLToPath(new URL('../../../.mediaflow-data/', import.meta.url))
export const fixture = (name: string) => join(dataRoot, 'studio-fixtures', name)

const env = new Map(readFileSync(join(dataRoot, 'mediaflow-release-test.env'), 'utf-8').replace(/^\uFEFF/, '')
  .split(/\r?\n/)
  .filter((line) => line.includes('=') && !line.startsWith('#'))
  .map((line) => {
    const separator = line.indexOf('=')
    return [line.slice(0, separator), line.slice(separator + 1)]
  }))

function setting(name: string): string {
  const value = env.get(name)
  if (!value) throw new Error(`Missing ${name} in the studio test environment.`)
  return value
}

export const baseURL = `http://127.0.0.1:${setting('MEDIAFLOW_WEB_PORT')}`
export const apiURL = `http://127.0.0.1:${setting('MEDIAFLOW_API_PORT')}`
export const monitoringURL = `http://127.0.0.1:${env.get('MEDIAFLOW_PROMETHEUS_PORT') ?? '19111'}`
export const minioOrigin = `http://127.0.0.1:${setting('MEDIAFLOW_MINIO_PORT')}`
export const password = (account: 'creator' | 'viewer' | 'admin') => setting(`MEDIAFLOW_${account.toUpperCase()}_PASSWORD`)
