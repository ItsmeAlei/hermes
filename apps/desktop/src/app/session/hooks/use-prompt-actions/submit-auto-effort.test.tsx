import { cleanup } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { $autoEffortPicks } from '@/store/auto-effort'
import { $modelPresets, setModelPreset } from '@/store/model-presets'
import { setActiveSessionId, setCurrentModel, setCurrentProvider, setCurrentReasoningEffort } from '@/store/session'

import { actRender, Harness, type HarnessHandle, RUNTIME_SESSION_ID } from './index-test-utils'
import { clearStoredJournal } from './prepared-submissions-test-utils'
import { clearSingleFlightSessionResumeState } from './single-flight-resume'

vi.mock('@/hermes', () => ({
  getLatestSessionMessages: vi.fn(async () => ({ messages: [], session_id: 'session' })),
  getProfiles: vi.fn(async () => ({ profiles: [] })),
  getSession: vi.fn(),
  PROMPT_SUBMIT_REQUEST_TIMEOUT_MS: 1_800_000,
  setApiRequestProfile: vi.fn(),
  transcribeAudio: vi.fn()
}))

vi.mock('@/store/gateway', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  requestGatewayForAgent: vi.fn()
}))

type Call = { method: string; params?: Record<string, unknown> }

function gateway(options: { failReasoning?: boolean } = {}) {
  const calls: Call[] = []

  const requestGateway = vi.fn(async (method: string, params?: Record<string, unknown>) => {
    calls.push({ method, params })

    if (method === 'config.set' && params?.key === 'reasoning' && options.failReasoning) {
      throw new Error('config.set failed')
    }

    if (method === 'prompt.submit') {
      return {
        admission_id: 'server-admission',
        session_id: params?.session_id,
        status: 'queued',
        submission_id: params?.submission_id
      } as never
    }

    return { value: params?.value } as never
  })

  return { calls, requestGateway }
}

async function harness(requestGateway: ReturnType<typeof gateway>['requestGateway']): Promise<HarnessHandle> {
  let handle: HarnessHandle | null = null

  await actRender(
    <Harness
      onReady={h => (handle = h)}
      rawAdmissionReceipts
      refreshSessions={async () => undefined}
      requestGateway={requestGateway}
    />
  )

  return handle!
}

const methods = (calls: Call[]) =>
  calls.map(call => (call.method === 'config.set' ? `config.set:${call.params?.key}` : call.method))

beforeEach(() => {
  clearSingleFlightSessionResumeState()
  clearStoredJournal()
  window.localStorage.removeItem('hermes.desktop.composerQueue.v1')
  $modelPresets.set({})
  $autoEffortPicks.set({})
  // The primary chat's route: the harness's session is the active one.
  setActiveSessionId(RUNTIME_SESSION_ID)
  setCurrentProvider('anthropic')
  setCurrentModel('claude-x')
  setCurrentReasoningEffort('medium')
})

afterEach(() => {
  cleanup()
  setActiveSessionId(null)
})

describe('submit with Auto effort', () => {
  it('sets the chosen level on the session before prompt.submit', async () => {
    setModelPreset('anthropic', 'claude-x', { effort: 'auto' })
    const { calls, requestGateway } = gateway()
    const handle = await harness(requestGateway)

    expect(await handle.submitText('Refactor the reconnect loop and find the root cause of the race condition')).toBe(
      true
    )

    const order = methods(calls)
    const reasoning = calls.find(call => call.method === 'config.set' && call.params?.key === 'reasoning')

    expect(order.indexOf('config.set:reasoning')).toBeGreaterThanOrEqual(0)
    expect(order.indexOf('config.set:reasoning')).toBeLessThan(order.indexOf('prompt.submit'))
    expect(reasoning?.params).toMatchObject({ session_id: RUNTIME_SESSION_ID })
    expect(['high', 'xhigh', 'max', 'ultra']).toContain(reasoning?.params?.value)
    expect($autoEffortPicks.get()[RUNTIME_SESSION_ID]).toBe(reasoning?.params?.value)
  })

  it('sends no reasoning write when the model is not on Auto', async () => {
    setModelPreset('anthropic', 'claude-x', { effort: 'high' })
    const { calls, requestGateway } = gateway()
    const handle = await harness(requestGateway)

    expect(await handle.submitText('Refactor the reconnect loop')).toBe(true)
    expect(methods(calls)).not.toContain('config.set:reasoning')
    expect(methods(calls)).toContain('prompt.submit')
  })

  it('still sends the message when the level cannot be set', async () => {
    setModelPreset('anthropic', 'claude-x', { effort: 'auto' })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { calls, requestGateway } = gateway({ failReasoning: true })
    const handle = await harness(requestGateway)

    expect(await handle.submitText('thanks!')).toBe(true)
    expect(methods(calls)).toEqual(expect.arrayContaining(['config.set:reasoning', 'prompt.submit']))
  })
})
