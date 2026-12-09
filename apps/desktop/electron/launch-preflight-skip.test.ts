import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import {
  isLoopbackOrigin,
  localGatewayAlreadyUp,
  probeLoopbackHealth,
  readLaunchGatewayRecord,
  writeLaunchGatewayRecord
} from './launch-preflight-skip'

const record = { profile: 'default', api_origin: 'http://127.0.0.1:9119' }

describe('launch preflight skip', () => {
  const servers: http.Server[] = []

  afterEach(async () => {
    await Promise.all(servers.splice(0).map(server => new Promise(resolve => server.close(resolve))))
  })

  function serve(handler: http.RequestListener): Promise<string> {
    const server = http.createServer(handler)
    servers.push(server)

    return new Promise(resolve =>
      server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`))
    )
  }

  it('probes only loopback http origins', () => {
    expect(isLoopbackOrigin('http://127.0.0.1:9119')).toBe(true)
    expect(isLoopbackOrigin('http://localhost:9119')).toBe(true)
    expect(isLoopbackOrigin('http://[::1]:9119')).toBe(true)
    expect(isLoopbackOrigin('https://127.0.0.1:9119')).toBe(false)
    expect(isLoopbackOrigin('http://example.com')).toBe(false)
    expect(isLoopbackOrigin('not a url')).toBe(false)
  })

  it('round-trips the record and rejects a malformed one', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'launch-skip-')), 'nested', 'record.json')

    expect(readLaunchGatewayRecord(file)).toBeNull()
    writeLaunchGatewayRecord(file, record)
    expect(readLaunchGatewayRecord(file)).toEqual(record)
    fs.writeFileSync(file, '{"profile": 3}')
    expect(readLaunchGatewayRecord(file)).toBeNull()
  })

  it('is up only when the same profile’s loopback origin answers ok', async () => {
    const urls: string[] = []

    const probe = async (url: string) => {
      urls.push(url)

      return { ok: true }
    }

    expect(await localGatewayAlreadyUp(record, 'default', { probe })).toBe(true)
    expect(urls).toEqual(['http://127.0.0.1:9119/api/health'])
    expect(await localGatewayAlreadyUp(null, 'default', { probe })).toBe(false)
    expect(await localGatewayAlreadyUp(record, 'work', { probe })).toBe(false)
    expect(await localGatewayAlreadyUp({ ...record, api_origin: 'http://10.0.0.2:9119' }, 'default', { probe })).toBe(
      false
    )
    expect(await localGatewayAlreadyUp(record, 'default', { probe: async () => ({ ok: false }) })).toBe(false)
    expect(
      await localGatewayAlreadyUp(record, 'default', { probe: async () => Promise.reject(new Error('refused')) })
    ).toBe(false)
    expect(urls).toHaveLength(1)
  })

  it('reads a live health answer and fails fast on refusal, errors and timeouts', async () => {
    const healthy = await serve((_req, res) => res.end(JSON.stringify({ ok: true })))
    const failing = await serve((_req, res) => res.writeHead(503).end('{}'))
    const hanging = await serve(() => undefined)

    expect(await localGatewayAlreadyUp({ profile: 'default', api_origin: healthy }, 'default')).toBe(true)
    await expect(probeLoopbackHealth(`${failing}/api/health`, 500)).rejects.toThrow('503')

    const started = Date.now()
    await expect(probeLoopbackHealth(`${hanging}/api/health`, 200)).rejects.toThrow('timed out')
    expect(Date.now() - started).toBeLessThan(2_000)

    const closed = await serve(() => undefined)
    await new Promise(resolve => servers.pop()!.close(resolve))
    expect(await localGatewayAlreadyUp({ profile: 'default', api_origin: closed }, 'default')).toBe(false)
  })
})
