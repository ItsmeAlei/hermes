/**
 * Skip the launch-time default-plugins preflight when the local gateway is already up.
 *
 * The preflight is a whole Python start (`-m hermes_cli.default_plugins ensure`), awaited before
 * `hermes gateway ensure`, so on Windows it adds seconds to every launch. It only matters for a
 * gateway that is about to START: the defaults it installs load at gateway boot. A gateway that
 * outlived the last app run already loaded its plugins, and `gateway ensure` simply attaches to it.
 * A stale owner's restart still runs the preflight (its own `recheck` call), so an updated runtime
 * never boots without its defaults.
 *
 * "Already up" is judged without Python: the loopback origin the last launch attached to answers
 * `/api/health` (public, cheap) within a short deadline. Anything else (no record, another profile,
 * a non-loopback origin, a refusal, a timeout, a bad answer) runs the preflight as before.
 */

import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'

export const LAUNCH_GATEWAY_RECORD_FILE = 'last-local-gateway.json'
export const LAUNCH_HEALTH_PROBE_TIMEOUT_MS = 1_500

export interface LaunchGatewayRecord {
  profile: string
  api_origin: string
}

type ProbeHealth = (url: string, timeoutMs: number) => Promise<unknown>

/** Only this machine's loopback gateway is ever probed. */
export function isLoopbackOrigin(origin: string): boolean {
  try {
    const url = new URL(origin)

    return url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
  } catch {
    return false
  }
}

export function readLaunchGatewayRecord(file: string, readFile = fs.readFileSync): LaunchGatewayRecord | null {
  try {
    const parsed = JSON.parse(String(readFile(file, 'utf8')))

    return typeof parsed?.profile === 'string' && typeof parsed?.api_origin === 'string'
      ? { profile: parsed.profile, api_origin: parsed.api_origin }
      : null
  } catch {
    return null
  }
}

/** Best effort: a failed write only means the next launch runs the preflight. */
export function writeLaunchGatewayRecord(file: string, record: LaunchGatewayRecord): void {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify(record))
  } catch {
    // ignore
  }
}

/** One GET with no retry: a refused or slow origin must cost at most `timeoutMs`. */
export function probeLoopbackHealth(url: string, timeoutMs: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const request = http.get(url, { timeout: timeoutMs }, response => {
      let body = ''

      response.setEncoding('utf8')
      response.on('data', chunk => {
        body += chunk

        if (body.length > 65_536) {
          request.destroy(new Error('health response too large'))
        }
      })
      response.on('end', () => {
        if (response.statusCode !== 200) {
          reject(new Error(`health answered ${response.statusCode}`))

          return
        }

        try {
          resolve(JSON.parse(body))
        } catch (error) {
          reject(error)
        }
      })
    })

    request.on('timeout', () => request.destroy(new Error('health probe timed out')))
    request.on('error', reject)
  })
}

/** Whether the gateway `profile` attached to last launch is still answering. */
export async function localGatewayAlreadyUp(
  record: LaunchGatewayRecord | null,
  profile: string,
  {
    probe = probeLoopbackHealth,
    timeoutMs = LAUNCH_HEALTH_PROBE_TIMEOUT_MS
  }: { probe?: ProbeHealth; timeoutMs?: number } = {}
): Promise<boolean> {
  if (!record || record.profile !== profile || !isLoopbackOrigin(record.api_origin)) {
    return false
  }

  try {
    const health = (await probe(`${record.api_origin.replace(/\/+$/, '')}/api/health`, timeoutMs)) as {
      ok?: unknown
    } | null

    return health?.ok === true
  } catch {
    return false
  }
}
