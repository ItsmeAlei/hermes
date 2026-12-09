import { JsonRpcGatewayError } from '@hermes/shared'
import { describe, expect, it, vi } from 'vitest'

import { interruptForStop } from './stop-turn'

describe('interruptForStop', () => {
  it("asks the gateway to undo the stopped turn's file edits", async () => {
    const request = vi.fn(async () => ({ status: 'interrupted' }))

    await interruptForStop(request, 'rt-1', [])

    expect(request).toHaveBeenCalledTimes(1)
    expect(request).toHaveBeenCalledWith('session.interrupt', { session_id: 'rt-1', revert_changes: true })
  })

  it('re-sends the Stop without the undo when a legacy backend refuses the key (4000)', async () => {
    const request = vi
      .fn()
      .mockRejectedValueOnce(
        new JsonRpcGatewayError(
          'invalid params for session.interrupt: revert_changes: Extra inputs are not permitted',
          {
            code: 4000
          }
        )
      )
      .mockResolvedValueOnce({ status: 'interrupted' })

    await interruptForStop(request, 'rt-1', [])

    expect(request.mock.calls).toEqual([
      ['session.interrupt', { session_id: 'rt-1', revert_changes: true }],
      ['session.interrupt', { session_id: 'rt-1' }]
    ])
  })

  it('re-sends the Stop without the undo when an older canonical owner refuses it (4001 fields)', async () => {
    const request = vi
      .fn()
      .mockRejectedValueOnce(
        new JsonRpcGatewayError('invalid_params', {
          code: 4001,
          data: { reason: 'invalid_params', fields: ['revert_changes'] }
        })
      )
      .mockResolvedValueOnce({})

    await interruptForStop(request, 'rt-1', [])

    expect(request).toHaveBeenLastCalledWith('session.interrupt', { session_id: 'rt-1' })
  })

  it('does not retry any other failure: the Stop reads as refused', async () => {
    const request = vi.fn().mockRejectedValue(new Error('gateway unreachable'))

    await expect(interruptForStop(request, 'rt-1', [])).rejects.toThrow('gateway unreachable')
    expect(request).toHaveBeenCalledTimes(1)
  })
})
