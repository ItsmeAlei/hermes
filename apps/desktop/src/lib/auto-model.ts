import type { ModelCapabilities, ModelPricing } from '@hermes/shared'

import { type AutoEffortSignals, classifyTaskDifficulty } from '@/lib/auto-effort'

/**
 * Auto model: a desktop pick that chooses which of the person's own models runs
 * each message, from what kind of task the message is. Like Auto effort it is
 * plain heuristics, synchronous and model-call free, so routing adds no wait.
 *
 * Two pure steps, kept separate so each is testable on its own:
 *  1. classifyTaskKind: what the message asks for (coding, quick chat, long
 *     context, reasoning).
 *  2. rankModelsForTask: which candidate fits that kind best, judged only from
 *     what the catalog says about each model (capabilities, context window,
 *     price) and generic size/speed hints in its id.
 */
export type AutoTaskKind = 'chat' | 'coding' | 'long-context' | 'reasoning'

export interface AutoTaskDecision {
  kind: AutoTaskKind
  /** Short machine-readable tags for what decided the kind (tests, debugging). */
  reasons: string[]
}

export interface AutoModelSignals extends AutoEffortSignals {
  /** The kind Auto chose for the previous message in this chat, if any. */
  previousKind?: AutoTaskKind | null
}

const CONTINUATION =
  /^(ok(ay)?|k|yes|yep|yeah|sure|go|go ahead|go on|do it|continue|keep going|proceed|next|carry on|sounds good|lgtm|ship it)[\s!.,]*$/i

const FENCED_CODE = /```/

const ERROR_OUTPUT =
  /(Traceback \(most recent call last\)|^\s+at \S+ \(?\S+:\d+(:\d+)?\)?$|\b\w*(Error|Exception):\s|\berror TS\d+|panicked at|Segmentation fault)/m

const CODE_FILE =
  /\b[\w-]+\.(ts|tsx|js|jsx|mjs|cjs|py|rs|go|java|kt|rb|php|cs|cpp|cc|c|h|hpp|swift|sql|sh|ps1|css|scss|html|vue|svelte|lua|dart|scala)\b/i

const CODE_WORDS =
  /\b(code|coding|function|method|class|interface|refactor|compile[sd]?|compiler|build (error|fails?)|stack ?trace|bug|debug(ging)?|unit tests?|test suite|lint(er)?|typescript|javascript|python|rust|golang|java|c\+\+|c#|kotlin|swift|sql|regex|api|endpoint|repo(sitory)?|git|commit|pull request|\bpr\b|branch|merge|npm|pnpm|pip|cargo|dockerfile|script|snippet|implement(ation)?|codebase|variable|null pointer|segfault)\b/i

const REASONING_WORDS =
  /\b(prove|proof|derive|theorem|lemma|equation|integral|probability|statistic(s|al)?|calculate|compute|math(s|ematics)?|logic(al)?|puzzle|riddle|trade-?offs?|pros and cons|compare|analy[sz]e|analysis|evaluate|strategy|plan(ning)?|decide|decision|why does|why do|why is|what if|reason(ing)? (about|through)|step[- ]by[- ]step|think (hard|carefully|deeply))\b/i

const words = (text: string): number => text.split(/\s+/).filter(Boolean).length

/** Long-context thresholds: past these the window matters more than anything else. */
export const LONG_CONTEXT_WORDS = 2500
export const LONG_CONTEXT_FILES = 3

/** What kind of task one message is. Pure and synchronous. */
export function classifyTaskKind(signals: AutoModelSignals): AutoTaskDecision {
  const text = (signals.text ?? '').trim()
  const files = Math.max(0, signals.files ?? 0)
  const images = Math.max(0, signals.images ?? 0)

  if (!files && !images && CONTINUATION.test(text) && signals.previousKind) {
    return { kind: signals.previousKind, reasons: ['continuation'] }
  }

  const count = words(text)

  if (count >= LONG_CONTEXT_WORDS || text.length >= LONG_CONTEXT_WORDS * 6) {
    return { kind: 'long-context', reasons: ['long-text'] }
  }

  if (files >= LONG_CONTEXT_FILES) {
    return { kind: 'long-context', reasons: ['many-files'] }
  }

  const reasons: string[] = []
  let coding = 0

  if (FENCED_CODE.test(text)) {
    coding += 2
    reasons.push('code-block')
  }

  if (ERROR_OUTPUT.test(text)) {
    coding += 2
    reasons.push('error-output')
  }

  if (CODE_FILE.test(text) || /@file:/.test(text)) {
    coding += 1
    reasons.push('code-file')
  }

  if (CODE_WORDS.test(text)) {
    coding += 1
    reasons.push('code-words')
  }

  // A tool-heavy run is mid-task in the workspace: keep it on a coding model.
  if ((signals.recentToolCalls ?? 0) >= 3) {
    coding += 1
    reasons.push('tool-run')
  }

  if (coding >= 2 || (coding >= 1 && count > 6)) {
    return { kind: 'coding', reasons }
  }

  const difficulty = classifyTaskDifficulty(signals)
  const hard = ['high', 'xhigh', 'max', 'ultra'].includes(difficulty.level)

  if (REASONING_WORDS.test(text) && difficulty.score >= 0) {
    return { kind: 'reasoning', reasons: [...reasons, 'reasoning-words'] }
  }

  if (hard) {
    return { kind: 'reasoning', reasons: [...reasons, `difficulty-${difficulty.level}`] }
  }

  return { kind: 'chat', reasons: [...reasons, 'light'] }
}

export interface AutoModelCandidate {
  model: string
  provider: string
  capabilities?: ModelCapabilities | null
  pricing?: ModelPricing | null
}

export interface RankedModel {
  candidate: AutoModelCandidate
  score: number
}

// Generic size/speed hints that labs put in model ids. Capability, not content.
const SMALL_HINT =
  /(^|[-_/.:])(mini|nano|micro|flash|lite|light|haiku|small|tiny|air|instant|turbo|8b|7b|3b|1b)([-_/.:]|$)/i
const LARGE_HINT = /(^|[-_/.:])(opus|pro|max|ultra|large|405b|plus|heavy)([-_/.:]|$)/i
const CODE_HINT = /(code|coder|codex|codestral|devstral)/i
const THINKING_HINT = /(thinking|reason(er|ing)?|(^|[-_/])r1([-_/.]|$)|(^|[-_/])o[134]([-_/.]|$))/i

const inputPrice = (pricing?: ModelPricing | null): null | number => {
  if (!pricing) {
    return null
  }

  if (pricing.free) {
    return 0
  }

  const value = Number.parseFloat(String(pricing.input ?? '').replace(/[^0-9.]/g, ''))

  return Number.isFinite(value) ? value : null
}

/** How well one candidate fits a task kind. Higher is better. */
export function scoreModelForTask(kind: AutoTaskKind, candidate: AutoModelCandidate): number {
  const id = candidate.model
  const caps = candidate.capabilities
  const small = SMALL_HINT.test(id)
  const large = LARGE_HINT.test(id)
  const thinking = THINKING_HINT.test(id) || caps?.reasoning === true
  const context = caps?.context_window ?? 0
  const price = inputPrice(candidate.pricing)
  let score = 0

  switch (kind) {
    case 'chat':
      score += small ? 3 : 0
      score += caps?.fast ? 1 : 0
      score -= large ? 2 : 0
      score -= THINKING_HINT.test(id) ? 1 : 0

      if (price !== null) {
        score += price <= 0.5 ? 1 : price >= 5 ? -1 : 0
      }

      break
    case 'coding':
      score += CODE_HINT.test(id) ? 3 : 0
      score += large ? 2 : 0
      score += thinking ? 1 : 0
      score -= small ? 2 : 0
      score += context >= 200_000 ? 1 : 0
      break
    case 'reasoning':
      score += thinking ? 3 : 0
      score += large ? 2 : 0
      score -= small ? 2 : 0
      break
    case 'long-context':
      // log2 steps over 32k: 64k=1, 128k=2, 256k=3, 1M=5. Unknown windows score 0.
      score += context > 32_000 ? Math.log2(context / 32_000) * 1.5 : 0
      score -= context > 0 && context < 32_000 ? 3 : 0
      score += large ? 0.5 : 0
      break
  }

  return score
}

/** Stickiness for the model the session already runs: staying keeps the prompt
 *  cache warm and avoids a switch, so another model must beat it clearly. */
export const CURRENT_MODEL_BONUS = 1.5

/** Rank candidates for a task kind, best first. Ties keep catalog order (the
 *  person's own favorites order when the pool came from Favorites). */
export function rankModelsForTask(
  kind: AutoTaskKind,
  candidates: readonly AutoModelCandidate[],
  current?: { model: string; provider: string } | null
): RankedModel[] {
  return candidates
    .map((candidate, index) => {
      const isCurrent =
        !!current &&
        candidate.provider === current.provider &&
        candidate.model.replace(/-fast$/, '') === current.model.replace(/-fast$/, '')

      return {
        candidate,
        index,
        score: scoreModelForTask(kind, candidate) + (isCurrent ? CURRENT_MODEL_BONUS : 0)
      }
    })
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map(({ candidate, score }) => ({ candidate, score }))
}
