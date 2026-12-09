import { describe, expect, it } from 'vitest'

import { type AutoModelCandidate, classifyTaskKind, rankModelsForTask } from './auto-model'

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
})
