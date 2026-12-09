import { describe, expect, it } from 'vitest'

import {
  type AutoModelCandidate,
  classifyTaskKind,
  conversationContextSignals,
  rankModelsForTask,
  syncAutoEffortWithTask
} from './auto-model'

const cand = (model: string, extra: Partial<AutoModelCandidate> = {}): AutoModelCandidate => ({
  model,
  provider: 'p',
  ...extra
})

describe('classifyTaskKind', () => {
  it('reads small talk as quick chat', () => {
    expect(classifyTaskKind({ text: 'hey thanks!' }).kind).toBe('chat')
    expect(classifyTaskKind({ text: 'what is the capital of France?' }).kind).toBe('chat')
  })

  it('reads code, errors and files as coding', () => {
    expect(classifyTaskKind({ text: 'Fix this:\n```ts\nconst a: number = "x"\n```' }).kind).toBe('coding')
    expect(
      classifyTaskKind({ text: 'TypeError: cannot read properties of undefined\n    at run (src/app.ts:12:3)' }).kind
    ).toBe('coding')
    expect(classifyTaskKind({ text: 'refactor the submit function in submit.ts to drop the retry loop' }).kind).toBe(
      'coding'
    )
  })

  it('reads proofs, analysis and trade-offs as reasoning', () => {
    expect(classifyTaskKind({ text: 'Prove that the square root of 2 is irrational, step by step.' }).kind).toBe(
      'reasoning'
    )
    expect(
      classifyTaskKind({ text: 'Compare the trade-offs of renting versus buying a house over ten years' }).kind
    ).toBe('reasoning')
  })

  it('reads huge pastes and many files as long context', () => {
    expect(classifyTaskKind({ text: 'word '.repeat(3000) }).kind).toBe('long-context')
    expect(classifyTaskKind({ text: 'summarize these', files: 4 }).kind).toBe('long-context')
  })

  it('keeps the previous kind for a bare go-ahead', () => {
    expect(classifyTaskKind({ text: 'go ahead', previousKind: 'coding' }).kind).toBe('coding')
  })
})

describe('rankModelsForTask', () => {
  const pool = [
    cand('gpt-x-mini', { pricing: { input: '$0.15', output: '$0.60', free: false } }),
    cand('big-pro', { capabilities: { fast: false, reasoning: true, context_window: 200_000 } }),
    cand('qwen-coder-plus', { capabilities: { fast: false, reasoning: false, context_window: 256_000 } }),
    cand('long-1m', { capabilities: { fast: false, reasoning: false, context_window: 1_000_000 } })
  ]

  const top = (kind: Parameters<typeof rankModelsForTask>[0], current?: { model: string; provider: string }) =>
    rankModelsForTask(kind, pool, current)[0]?.candidate.model

  it('sends quick chat to a small, cheap model', () => {
    expect(top('chat')).toBe('gpt-x-mini')
  })

  it('sends coding to a coding model', () => {
    expect(top('coding')).toBe('qwen-coder-plus')
  })

  it('sends reasoning to a large thinking model', () => {
    expect(top('reasoning')).toBe('big-pro')
  })

  it('sends long context to the widest window', () => {
    expect(top('long-context')).toBe('long-1m')
  })

  it('stays on the current model when it is close to the best', () => {
    const close = [cand('a', { capabilities: { fast: true, reasoning: false } }), cand('b')]

    expect(rankModelsForTask('chat', close)[0]?.candidate.model).toBe('a')
    expect(rankModelsForTask('chat', close, { model: 'b', provider: 'p' })[0]?.candidate.model).toBe('b')
  })

  it('keeps pool order on ties', () => {
    expect(rankModelsForTask('chat', [cand('a'), cand('b')])[0]?.candidate.model).toBe('a')
  })

  it('bypasses stickiness when the active model fails vision or context-window requirements', () => {
    const models = [
      cand('codestral-latest', { capabilities: { context_window: 32_000, fast: false, reasoning: false } }),
      cand('claude-sonnet-4', { capabilities: { context_window: 200_000, fast: false, reasoning: true } })
    ]

    expect(
      rankModelsForTask('vision', models, { model: 'codestral-latest', provider: 'p' })[0]?.candidate.model
    ).toBe('claude-sonnet-4')

    expect(
      rankModelsForTask('long-context', models, { model: 'codestral-latest', provider: 'p' }, { estimatedTokens: 80_000 })[0]
        ?.candidate.model
    ).toBe('claude-sonnet-4')
  })

  it('penalizes near-exhausted providers when a healthy sibling exists', () => {
    const models = [
      cand('claude-sonnet-4', { healthPenalty: 2, provider: 'limited' }),
      cand('claude-sonnet-4', { provider: 'healthy' })
    ]

    expect(rankModelsForTask('coding', models)[0]?.candidate.provider).toBe('healthy')
  })
})

describe('smart classification, continuity, and joint effort sync', () => {
  it('routes image attachments to vision and tags coding secondary context', () => {
    expect(classifyTaskKind({ text: 'what is in this screenshot?', images: 1 })).toMatchObject({
      kind: 'vision',
      complexity: 'standard'
    })

    expect(
      classifyTaskKind({
        text: 'TypeError in SettingsPanel (src/panel.tsx:12) shown in screenshot',
        images: 1
      })
    ).toMatchObject({
      kind: 'vision',
      secondaryKind: 'coding',
      complexity: 'heavy'
    })
  })

  it('keeps contextual follow-ups on the active tier while letting small talk drop cleanly', () => {
    expect(
      classifyTaskKind({
        text: 'fix line 42 and re-run it',
        previousComplexity: 'heavy',
        previousKind: 'coding'
      })
    ).toMatchObject({ kind: 'coding', complexity: 'heavy' })

    expect(
      classifyTaskKind({
        text: 'thanks!',
        previousComplexity: 'heavy',
        previousKind: 'coding'
      })
    ).toMatchObject({ kind: 'chat', complexity: 'light' })
  })

  it('routes long-form writing to creative rather than mini chat models', () => {
    const decision = classifyTaskKind({
      text: 'Write a compelling blog post and short story about distributed teams collaborating across time zones'
    })

    expect(decision.kind).toBe('creative')
    const ranked = rankModelsForTask(
      decision.kind,
      [cand('gpt-4o-mini'), cand('claude-sonnet-4'), cand('qwen-coder-plus')],
      null,
      { complexity: decision.complexity }
    )

    expect(ranked[0]?.candidate.model).toBe('claude-sonnet-4')
  })

  it('extracts conversation token footprint and recent coding context', () => {
    const ctx = conversationContextSignals([
      {
        id: 'a1',
        role: 'assistant',
        parts: [{ type: 'text', text: '```ts\nconst ok = true\n```' + 'a'.repeat(400) }]
      }
    ])

    expect(ctx.recentCodingContext).toBe(true)
    expect(ctx.estimatedConversationTokens).toBeGreaterThan(100)
  })

  it('synchronizes effort with task kind so chat stays low and heavy coding reaches high+', () => {
    const highRaw = { level: 'high' as const, score: 2, reasons: ['long'] }
    const lowRaw = { level: 'low' as const, score: -1, reasons: ['short'] }

    expect(syncAutoEffortWithTask(highRaw, { complexity: 'light', kind: 'chat', reasons: ['light'] }).level).toBe('low')
    expect(syncAutoEffortWithTask(lowRaw, { complexity: 'heavy', kind: 'coding', reasons: ['code-block'] }).level).toBe(
      'high'
    )
    expect(syncAutoEffortWithTask(lowRaw, { complexity: 'standard', kind: 'vision', reasons: ['vision'] }).level).toBe(
      'medium'
    )
  })
})
