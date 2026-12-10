import { REASONING_EFFORTS, type ReasoningEffort } from '@hermes/shared'

import type { ChatMessage } from '@/lib/chat-messages'
import { normalize } from '@/lib/text'

/**
 * Auto effort: a desktop pick (stored in the model's preset like any level) that
 * chooses a real level for each message from how hard that message looks. The
 * gateway never sees `auto`; each send writes the chosen level onto the session
 * first, through the same `config.set key=reasoning` the menu uses.
 *
 * The classifier is plain heuristics, synchronous and allocation-light, so a send
 * pays no model call and no measurable latency.
 */
export const AUTO_EFFORT = 'auto'

export const isAutoEffort = (value: string | null | undefined): boolean => normalize(value ?? '') === AUTO_EFFORT

export interface AutoEffortSignals {
  /** The text the user typed (attachment refs excluded). */
  text: string
  /** Images attached to this message. */
  images?: number
  /** Files (non-image) attached to this message. */
  files?: number
  /** User messages in the conversation (the one being sent may already be among them). */
  userTurns?: number
  /** Tool calls in the last few assistant replies: a tool-heavy run is mid-task. */
  recentToolCalls?: number
  /** The level Auto picked for the previous message in this chat, if any. */
  previousPick?: ReasoningEffort | null
}

export interface AutoEffortDecision {
  level: ReasoningEffort
  score: number
  /** Short machine-readable tags for what moved the score (tests, debugging). */
  reasons: string[]
}

// Messages that carry no task at all: a greeting or a thank-you never needs thought.
const SMALL_TALK =
  /^(hi|hey|hello|yo|sup|thanks|thank you|thx|ty|cheers|nice|cool|great|awesome|perfect|lol|haha|good (morning|afternoon|evening|night)|bye|goodbye|np|no problem|got it)[\s!.,:)]*$/i

// A bare go-ahead continues whatever the last message started, at that message's level.
const CONTINUATION =
  /^(ok(ay)?|k|yes|yep|yeah|sure|go|go ahead|go on|do it|continue|keep going|proceed|next|carry on|sounds good|lgtm|ship it|resume|try again)[\s!.,]*$/i

// Asking for depth outright. Weighted high on purpose: the person is telling us.
const DEPTH_REQUEST =
  /\b(make no mistakes|no mistakes|be (very |extra )?careful|carefully|thorough(ly)?|deep[- ]dive|in depth|in-depth|think (hard|deeply|carefully)|step[- ]by[- ]step|double[- ]check|rigorous(ly)?|exhaustive(ly)?)\b/i

const MAX_DEPTH_REQUEST =
  /\b(ultrathink|think (really|very) hard|think as hard as you can|maximum effort|max effort)\b/i

// Work that is hard by nature: wide changes, systems reasoning, security/OSINT, correctness proofs.
const HEAVY_TASK =
  /\b(refactor(ing)?|re-?architect|architecture|architectural|system design|design (a|an|the) (system|api|schema|architecture)|migrat(e|ion|ing)|rewrite|root[- ]cause|race condition|deadlock|concurren(t|cy)|memory leak|security (audit|review)|vulnerab(le|ility|ilities)|threat model|algorithm|complexity analysis|prove|proof|distributed|scalab(le|ility)|end[- ]to[- ]end|from scratch|across the (codebase|repo|project)|osint|vulnerability sweep|attack mode|pentest|penetration test|reverse[- ]engineer|exploit|correlat(e|ing|ion)|dossier|forensic|cryptograph(y|ic)|formal verification)\b/i

// Ordinary engineering and reasoning work.
const TASK =
  /\b(debug(ging)?|fix(ing)?|bug|broken|error|exception|crash(es|ing)?|fail(s|ing|ure)?|regression|implement(ing|ation)?|build|optimi[sz]e|performance|slow|investigate|analy[sz]e|analysis|compare|trade-?offs?|design|review|test(s|ing)?|explain|why|how (does|do|can|should|would)|what if|plan|strategy|edge cases?)\b/i

// Explicitly small asks.
const LIGHT_TASK =
  /\b(quick(ly)?|simple|small|tiny|minor|just|typo|rename|reword|rephrase|translate|summari[sz]e|tl;?dr|format|spell(ing)?|what('s| is) the|remind me|list)\b/i

// Short factual/syntax lookups that should not over-spend reasoning tokens.
const TRIVIAL_LOOKUP =
  /^(what('s| is| are)|who (is|was|invented|created)|when (was|did)|where is|how (do i|to)|define|meaning of|difference between)\b/i

// Short follow-ups during high-effort work that would otherwise look "short" on their own.
const EFFORT_FOLLOW_UP =
  /\b(fix (that|this|it|line\b)|why did (that|this|it)|still (failing|broken|happening)|didn'?t work|show (me )?(the )?diff|try option \d+|what about edge cases)\b|^why\??$/i

const FENCED_CODE = /```/
// Stack traces, compiler errors, HTTP/exit failures: a pasted failure is a debugging task.
const ERROR_OUTPUT =
  /(Traceback \(most recent call last\)|^\s+at \S+ \(?\S+:\d+(:\d+)?\)?$|\b\w*(Error|Exception):\s|\b(TypeError|ReferenceError|SyntaxError|RangeError|NullPointerException)\b|\berror TS\d+|\bE\d{4}\b|panicked at|Segmentation fault|\bHTTP\s+[45]\d\d\b|\bexit code\s+[1-9]\d*|\b(ENOENT|EPERM|EBUSY|ECONNREFUSED)\b)/m
const FILE_REFERENCE =
  /(@file:|@image:|(?:^|[\s`'"(])(?:\.{0,2}\/)?(?:[\w.-]+\/)+[\w.-]+\.[a-z]{1,5}\b|\b[\w-]+\.(ts|tsx|js|jsx|mjs|cjs|py|rs|go|java|kt|rb|php|cs|cpp|cc|c|h|hpp|swift|sql|ya?ml|toml|json|md|sh|ps1|css|scss|html|vue|svelte)\b)/gi
const LIST_ITEM = /^\s*(\d+[.)]|[-*•])\s+\S/gm

const words = (text: string): number => text.split(/\s+/).filter(Boolean).length

const countMatches = (text: string, pattern: RegExp): number => text.match(pattern)?.length ?? 0

/** Score → level. Each band is two points wide above medium so one signal alone
 *  never jumps more than one level, and the expensive tiers need several. */
export function levelForScore(score: number): ReasoningEffort {
  if (score <= -2) {
    return 'minimal'
  }

  if (score <= -1) {
    return 'low'
  }

  if (score <= 1) {
    return 'medium'
  }

  if (score <= 3) {
    return 'high'
  }

  if (score <= 5) {
    return 'xhigh'
  }

  if (score <= 7) {
    return 'max'
  }

  return 'ultra'
}

/** Judge how hard one message is and pick its level. Pure and synchronous. */
export function classifyTaskDifficulty(signals: AutoEffortSignals): AutoEffortDecision {
  const text = (signals.text ?? '').trim()
  const images = Math.max(0, signals.images ?? 0)
  const files = Math.max(0, signals.files ?? 0)
  const attachments = images + files
  const reasons: string[] = []

  if (!attachments && SMALL_TALK.test(text)) {
    return { level: 'minimal', score: -4, reasons: ['small-talk'] }
  }

  if (!attachments && CONTINUATION.test(text)) {
    return signals.previousPick
      ? { level: signals.previousPick, score: 0, reasons: ['continuation'] }
      : { level: 'low', score: -1, reasons: ['continuation'] }
  }

  let score = 0
  const add = (points: number, reason: string) => {
    score += points
    reasons.push(reason)
  }

  const count = words(text)

  if (count <= 3) {
    add(-2, 'very-short')
  } else if (count <= 12) {
    add(-1, 'short')
  } else if (count > 300) {
    add(3, 'very-long')
  } else if (count > 120) {
    add(2, 'long')
  } else if (count > 40) {
    add(1, 'medium-length')
  }

  if (FENCED_CODE.test(text)) {
    add(2, 'code-block')
  }

  if (ERROR_OUTPUT.test(text)) {
    add(2, 'error-output')
  }

  const fileRefs = countMatches(text, FILE_REFERENCE)

  if (fileRefs >= 3) {
    add(2, 'many-files')
  } else if (fileRefs > 0) {
    add(1, 'file-reference')
  }

  if (MAX_DEPTH_REQUEST.test(text)) {
    add(5, 'max-depth-request')
  } else if (DEPTH_REQUEST.test(text)) {
    add(2, 'depth-request')
  }

  const heavy = HEAVY_TASK.test(text)

  if (heavy) {
    add(3, 'heavy-task')
  } else if (TASK.test(text)) {
    add(1, 'task')
  }

  // "Just a typo" lowers a task; it never lowers one that is heavy by nature.
  if (!heavy && LIGHT_TASK.test(text)) {
    add(-1, 'light-task')
  } else if (
    !heavy &&
    !FENCED_CODE.test(text) &&
    !ERROR_OUTPUT.test(text) &&
    fileRefs === 0 &&
    attachments === 0 &&
    count <= 10 &&
    TRIVIAL_LOOKUP.test(text)
  ) {
    add(-1, 'simple-lookup')
  }

  // Keep short debugging/technical follow-ups from collapsing during heavy work.
  if (
    !attachments &&
    count <= 12 &&
    signals.previousPick &&
    REASONING_EFFORTS.indexOf(signals.previousPick) >= REASONING_EFFORTS.indexOf('high') &&
    EFFORT_FOLLOW_UP.test(text)
  ) {
    add(2, 'follow-up-continuity')
  }

  if (countMatches(text, LIST_ITEM) >= 3) {
    add(1, 'multi-step')
  }

  if (countMatches(text, /\?/g) >= 3) {
    add(1, 'many-questions')
  }

  if (images) {
    add(1, 'image')
  }

  if (files >= 3) {
    add(2, 'many-attachments')
  } else if (files) {
    add(1, 'attachment')
  }

  if ((signals.userTurns ?? 0) >= 12) {
    add(1, 'deep-conversation')
  }

  const tools = signals.recentToolCalls ?? 0

  if (tools >= 15) {
    add(2, 'tool-heavy')
  } else if (tools >= 5) {
    add(1, 'tool-active')
  }

  return { level: levelForScore(score), score, reasons }
}

/** The nearest level the model declares; a tie goes to the weaker one, the same
 *  way the backend clamps (agent/reasoning_effort.py `clamp_effort`). No declared
 *  list (or none recognised) means every level is accepted. */
export function clampEffortToSupported(level: ReasoningEffort, supported?: readonly string[] | null): ReasoningEffort {
  const declared = REASONING_EFFORTS.filter(value => supported?.some(entry => normalize(entry) === value))

  if (!declared.length || declared.includes(level)) {
    return level
  }

  const at = REASONING_EFFORTS.indexOf(level)
  let best = declared[0]

  for (const candidate of declared) {
    const distance = Math.abs(REASONING_EFFORTS.indexOf(candidate) - at)
    const bestDistance = Math.abs(REASONING_EFFORTS.indexOf(best) - at)

    if (distance < bestDistance || (distance === bestDistance && REASONING_EFFORTS.indexOf(candidate) < at)) {
      best = candidate
    }
  }

  return best
}

/** How far into a task the chat already is: its user turns, and tool calls in
 *  the last few assistant replies (a run that keeps calling tools is mid-task). */
export function conversationSignals(
  messages: readonly ChatMessage[],
  window = 3
): { recentToolCalls: number; userTurns: number } {
  let userTurns = 0
  let recentToolCalls = 0
  let assistantSeen = 0

  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i]

    if (message.hidden) {
      continue
    }

    if (message.role === 'user') {
      userTurns += 1
    } else if (message.role === 'assistant' && assistantSeen < window) {
      assistantSeen += 1
      recentToolCalls += message.parts.filter(part => part.type === 'tool-call').length
    }
  }

  return { recentToolCalls, userTurns }
}
