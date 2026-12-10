import { REASONING_EFFORTS, type ReasoningEffort } from '@hermes/shared'
import { describe, expect, it } from 'vitest'

import type { ChatMessage } from '@/lib/chat-messages'

import {
  AUTO_EFFORT,
  clampEffortToSupported,
  classifyTaskDifficulty,
  conversationSignals,
  isAutoEffort,
  levelForScore
} from './auto-effort'

const level = (text: string, extra: Partial<Parameters<typeof classifyTaskDifficulty>[0]> = {}) =>
  classifyTaskDifficulty({ text, ...extra }).level

const rank = (value: ReasoningEffort) => REASONING_EFFORTS.indexOf(value)

describe('isAutoEffort', () => {
  it('matches only auto, case and spacing ignored', () => {
    expect(AUTO_EFFORT).toBe('auto')
    expect(isAutoEffort('auto')).toBe(true)
    expect(isAutoEffort(' AUTO ')).toBe(true)
    expect(isAutoEffort('high')).toBe(false)
    expect(isAutoEffort('')).toBe(false)
    expect(isAutoEffort(undefined)).toBe(false)
    expect(isAutoEffort(null)).toBe(false)
  })
})

describe('levelForScore', () => {
  it('maps every score onto the ladder in ascending order', () => {
    const scores = [-10, -2, -1, 0, 1, 2, 3, 4, 5, 6, 7, 8, 20]
    const levels = scores.map(levelForScore)

    expect(levels).toEqual([
      'minimal',
      'minimal',
      'low',
      'medium',
      'medium',
      'high',
      'high',
      'xhigh',
      'xhigh',
      'max',
      'max',
      'ultra',
      'ultra'
    ])

    for (let i = 1; i < levels.length; i += 1) {
      expect(rank(levels[i])).toBeGreaterThanOrEqual(rank(levels[i - 1]))
    }
  })
})

describe('classifyTaskDifficulty', () => {
  it('gives small talk the minimal level', () => {
    for (const text of ['hi', 'Thanks!', 'thank you', 'good morning', 'cool', 'lol']) {
      expect(classifyTaskDifficulty({ text })).toMatchObject({ level: 'minimal', reasons: ['small-talk'] })
    }
  })

  it('never treats an attachment as small talk', () => {
    expect(level('thanks', { images: 1 })).not.toBe('minimal')
  })

  it('keeps a bare go-ahead at the level the previous message ran at', () => {
    expect(level('continue', { previousPick: 'xhigh' })).toBe('xhigh')
    expect(level('yes', { previousPick: 'high' })).toBe('high')
    expect(level('go ahead.', { previousPick: 'max' })).toBe('max')
    expect(level('ok', { previousPick: 'minimal' })).toBe('minimal')
  })

  it('gives a go-ahead with no history a low level', () => {
    expect(level('continue')).toBe('low')
    expect(level('do it', { previousPick: null })).toBe('low')
  })

  it('puts short simple asks below medium', () => {
    expect(level('what is 2+2')).toBe('minimal')
    expect(level('rename this variable to count please')).toBe('minimal')
    expect(level('fix the typo in the readme heading')).toBe('low')
  })

  it('puts an ordinary question at medium', () => {
    expect(level('Can you explain how the session cache decides when to evict an entry from memory?')).toBe('medium')
  })

  it('raises debugging work with a pasted stack trace', () => {
    const text = [
      'The build fails when I open settings, can you debug it?',
      'TypeError: Cannot read properties of undefined (reading "map")',
      '    at SettingsPanel (src/app/settings/panel.tsx:42:13)'
    ].join('\n')

    const decision = classifyTaskDifficulty({ text })

    expect(decision.reasons).toEqual(expect.arrayContaining(['error-output', 'file-reference', 'task']))
    expect(rank(decision.level)).toBeGreaterThanOrEqual(rank('high'))
  })

  it('treats a fenced code block as a harder message', () => {
    const plain = classifyTaskDifficulty({ text: 'why does this loop never stop running for me' })
    const withCode = classifyTaskDifficulty({
      text: 'why does this loop never stop running for me\n```ts\nwhile (i < n) { step() }\n```'
    })

    expect(withCode.reasons).toContain('code-block')
    expect(withCode.score).toBeGreaterThan(plain.score)
  })

  it('treats wide engineering work as heavy', () => {
    expect(
      rank(level('Refactor the session store so tiles and the primary chat share one cache'))
    ).toBeGreaterThanOrEqual(rank('high'))
    expect(rank(level('Find the root cause of the race condition in the reconnect loop'))).toBeGreaterThanOrEqual(
      rank('high')
    )
    expect(rank(level('Design the architecture for syncing drafts across devices'))).toBeGreaterThanOrEqual(
      rank('high')
    )
  })

  it('does not let a light word lower a heavy task', () => {
    const decision = classifyTaskDifficulty({ text: 'just refactor the whole billing module to the new architecture' })

    expect(decision.reasons).not.toContain('light-task')
    expect(decision.reasons).toContain('heavy-task')
  })

  it('lowers a task that is explicitly small', () => {
    const small = classifyTaskDifficulty({ text: 'quick fix: the button label in the footer is wrong' })
    const normal = classifyTaskDifficulty({ text: 'fix: the button label in the footer is wrong' })

    expect(small.reasons).toContain('light-task')
    expect(small.score).toBe(normal.score - 1)
  })

  it('honors an explicit request for care', () => {
    const careful = classifyTaskDifficulty({ text: 'Add a retry to the upload helper. Make no mistakes.' })
    const plain = classifyTaskDifficulty({ text: 'Add a retry to the upload helper.' })

    expect(careful.reasons).toContain('depth-request')
    expect(careful.score).toBe(plain.score + 2)
  })

  it('reaches the expensive tiers only when many signals agree', () => {
    const text = [
      'ultrathink: migrate the gateway to the new protocol end to end.',
      'Files: gateway/session_controls.py, gateway/session_config.py, apps/desktop/src/api/client.ts',
      '1. keep old clients working',
      '2. cover the reconnect path',
      '3. update the docs'
    ].join('\n')

    expect(rank(level(text))).toBeGreaterThanOrEqual(rank('max'))
    // One heavy word alone stays well below them.
    expect(rank(level('migrate the config loader'))).toBeLessThan(rank('max'))
  })

  it('scales with message length', () => {
    const filler = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(' ')

    expect(classifyTaskDifficulty({ text: filler(20) }).score).toBe(0)
    expect(classifyTaskDifficulty({ text: filler(60) }).reasons).toContain('medium-length')
    expect(classifyTaskDifficulty({ text: filler(200) }).reasons).toContain('long')
    expect(classifyTaskDifficulty({ text: filler(400) }).reasons).toContain('very-long')
  })

  it('counts attachments', () => {
    const base = classifyTaskDifficulty({ text: 'look at this and tell me what you think of it' }).score

    expect(classifyTaskDifficulty({ text: 'look at this and tell me what you think of it', images: 1 }).score).toBe(
      base + 1
    )
    expect(classifyTaskDifficulty({ text: 'look at this and tell me what you think of it', files: 1 }).score).toBe(
      base + 1
    )
    expect(classifyTaskDifficulty({ text: 'look at this and tell me what you think of it', files: 4 }).score).toBe(
      base + 2
    )
  })

  it('reads an image with no text as a task, not small talk', () => {
    expect(classifyTaskDifficulty({ text: '', images: 1 }).reasons).toContain('image')
  })

  it('counts several file references more than one', () => {
    const one = classifyTaskDifficulty({ text: 'update src/app/main.tsx so the window opens maximised again' })
    const many = classifyTaskDifficulty({
      text: 'update src/app/main.tsx, src/app/window.ts and electron/main.ts so the window opens maximised again'
    })

    expect(one.reasons).toContain('file-reference')
    expect(many.reasons).toContain('many-files')
  })

  it('raises a deep or tool-heavy conversation', () => {
    const text = 'now do the same for the other two panels'
    const base = classifyTaskDifficulty({ text }).score

    expect(classifyTaskDifficulty({ text, userTurns: 12 }).score).toBe(base + 1)
    expect(classifyTaskDifficulty({ text, recentToolCalls: 5 }).score).toBe(base + 1)
    expect(classifyTaskDifficulty({ text, recentToolCalls: 15 }).score).toBe(base + 2)
    expect(classifyTaskDifficulty({ text, userTurns: 11, recentToolCalls: 4 }).score).toBe(base)
  })

  it('treats negative counts as none', () => {
    expect(classifyTaskDifficulty({ text: 'hi', images: -3, files: -1 }).level).toBe('minimal')
  })

  it('always returns a real level', () => {
    const samples = ['', ' ', '?', 'x'.repeat(5000), 'why?'.repeat(50), '```', '1. a\n2. b\n3. c']

    for (const text of samples) {
      expect(REASONING_EFFORTS).toContain(level(text))
    }
  })

  it('is deterministic', () => {
    const text = 'Investigate why the sidebar flickers when a session is renamed'

    expect(classifyTaskDifficulty({ text })).toEqual(classifyTaskDifficulty({ text }))
  })
})

describe('clampEffortToSupported', () => {
  it('keeps any level when the model declares none', () => {
    for (const value of REASONING_EFFORTS) {
      expect(clampEffortToSupported(value)).toBe(value)
      expect(clampEffortToSupported(value, null)).toBe(value)
      expect(clampEffortToSupported(value, [])).toBe(value)
    }
  })

  it('keeps a declared level', () => {
    expect(clampEffortToSupported('high', ['low', 'medium', 'high'])).toBe('high')
  })

  it('moves to the nearest declared level', () => {
    expect(clampEffortToSupported('ultra', ['low', 'medium', 'high'])).toBe('high')
    expect(clampEffortToSupported('minimal', ['low', 'medium', 'high'])).toBe('low')
    expect(clampEffortToSupported('xhigh', ['minimal', 'max'])).toBe('max')
  })

  it('breaks a tie toward the weaker level, as the backend clamps', () => {
    expect(clampEffortToSupported('medium', ['low', 'high'])).toBe('low')
    expect(clampEffortToSupported('xhigh', ['high', 'max'])).toBe('high')
  })

  it('ignores unknown entries and case', () => {
    expect(clampEffortToSupported('max', ['LOW', 'High', 'turbo'])).toBe('high')
    expect(clampEffortToSupported('max', ['turbo', 'none'])).toBe('max')
  })
})

describe('conversationSignals', () => {
  const msg = (role: ChatMessage['role'], tools = 0, hidden = false): ChatMessage => ({
    id: Math.random().toString(36),
    role,
    hidden,
    parts: [
      { type: 'text', text: 'x' },
      ...Array.from({ length: tools }, (_, i) => ({
        type: 'tool-call' as const,
        toolCallId: `t${i}`,
        toolName: 'terminal',
        args: {},
        argsText: '{}'
      }))
    ]
  })

  it('counts visible user turns', () => {
    expect(conversationSignals([msg('user'), msg('assistant'), msg('user'), msg('user', 0, true)]).userTurns).toBe(2)
  })

  it('counts tool calls only in the last few assistant replies', () => {
    const messages = [msg('assistant', 9), msg('user'), msg('assistant', 1), msg('assistant', 2), msg('assistant', 3)]

    expect(conversationSignals(messages).recentToolCalls).toBe(6)
    expect(conversationSignals(messages, 4).recentToolCalls).toBe(15)
  })

  it('is empty for an empty chat', () => {
    expect(conversationSignals([])).toEqual({ recentToolCalls: 0, userTurns: 0 })
  })
})

describe('precision and efficiency refinements', () => {
  it('keeps short simple factual lookups below medium to save reasoning tokens', () => {
    expect(rank(level('how do I exit vim?'))).toBeLessThanOrEqual(rank('low'))
    expect(rank(level('difference between let and const'))).toBeLessThanOrEqual(rank('low'))
  })

  it('raises OSINT/Attack Mode and HTTP/exit-code failures cleanly', () => {
    expect(
      rank(level('Attack mode on target.example — run OSINT & threat model correlation across subdomains'))
    ).toBeGreaterThanOrEqual(rank('high'))
    expect(
      rank(level('Investigate HTTP 502 error output and exit code 2 when running build in src/api/client.ts'))
    ).toBeGreaterThanOrEqual(rank('high'))
  })

  it('keeps high-effort continuity on short debugging follow-ups without inflating small talk', () => {
    expect(rank(level('why did that fail?', { previousPick: 'high' }))).toBeGreaterThanOrEqual(rank('medium'))
    expect(level('got it', { previousPick: 'max' })).toBe('minimal')
  })
})
