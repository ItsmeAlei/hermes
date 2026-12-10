import type { ModelCapabilities, ModelPricing, ReasoningEffort } from '@hermes/shared'
import { REASONING_EFFORTS } from '@hermes/shared'

import { type AutoEffortDecision, type AutoEffortSignals, classifyTaskDifficulty } from '@/lib/auto-effort'
import type { ChatMessage } from '@/lib/chat-messages'

/**
 * Auto model + effort routing engine: synchronous, zero-latency heuristics that
 * classify prompt intent, conversation continuity, and hard capability/health
 * requirements to pick both the optimal model AND matching reasoning effort.
 */
export type AutoTaskKind = 'chat' | 'coding' | 'creative' | 'long-context' | 'reasoning' | 'vision'

export type AutoTaskComplexity = 'heavy' | 'light' | 'standard'

export interface AutoTaskDecision {
  kind: AutoTaskKind
  complexity: AutoTaskComplexity
  /** Short machine-readable tags explaining the routing choice. */
  reasons: string[]
  /** Secondary signal (e.g. coding error inside a vision screenshot or long-context paste). */
  secondaryKind?: AutoTaskKind
}

export interface AutoModelSignals extends AutoEffortSignals {
  /** The kind Auto chose for the previous message in this chat, if any. */
  previousKind?: AutoTaskKind | null
  /** Complexity of the previous message in this chat, if any. */
  previousComplexity?: AutoTaskComplexity | null
  /** Rough token estimate for existing visible conversation history. */
  estimatedConversationTokens?: number
  /** True when recent turns in this chat involved code or tool execution. */
  recentCodingContext?: boolean
}

export interface AutoModelCandidate {
  model: string
  provider: string
  capabilities?: ModelCapabilities | null
  pricing?: ModelPricing | null
  /** Optional penalty derived from near-exhausted provider quotas/limits. */
  healthPenalty?: number
  /** True when starred in Favorites inside OpenUncensored (light tie-break boost). */
  favorite?: boolean
}

type ModelCapabilitiesWithVision = ModelCapabilities & { vision?: boolean }

function normalizeProviderToken(value: string): string {
  return value.trim().toLowerCase().replace(/^custom:/, '').replace(/[\s_-]+/g, '')
}

/** Strict OpenUncensored provider identity matcher (`openuncensored`, `custom:openuncensored`,
 *  display name `"OpenUncensored"`, or matching aliases). Never matches OpenRouter, OpenAI, etc. */
export function isOpenUncensoredProvider(
  provider:
    | string
    | {
        aliases?: readonly string[] | null
        name?: string | null
        slug?: string | null
      }
    | null
    | undefined
): boolean {
  if (!provider) {
    return false
  }

  const tokens =
    typeof provider === 'string'
      ? [provider]
      : [provider.slug ?? '', provider.name ?? '', ...(provider.aliases ?? [])]

  return tokens.some(token => {
    const normalized = normalizeProviderToken(token)

    return normalized === 'openuncensored' || normalized.startsWith('openuncensored')
  })
}

export interface AutoModelRankOptions {
  complexity?: AutoTaskComplexity
  estimatedTokens?: number
  secondaryKind?: AutoTaskKind
}

export interface RankedModel {
  candidate: AutoModelCandidate
  score: number
}

const SMALL_TALK =
  /^(hi|hey|hello|yo|sup|thanks|thank you|thx|ty|cheers|nice|cool|great|awesome|perfect|lol|haha|good (morning|afternoon|evening|night)|bye|goodbye|np|no problem)[\s!.,:)]*$/i

const CONTINUATION =
  /^(ok(ay)?|k|yes|yep|yeah|sure|go|go ahead|go on|do it|continue|keep going|proceed|next|carry on|sounds good|lgtm|ship it|resume|try again)[\s!.,]*$/i

const FOLLOW_UP_CUE =
  /\b(fix (that|this|it|line\b)|now (add|update|do|fix|test|run)|also (add|update|check)|what about( edge cases| errors| tests| performance)?|why did (that|this|it)|explain (that|this|why)|show (me )?(the )?diff|try option \d+|do the next (one|step|part)|make (it|that)|change (it|that)|do the same|still (failing|broken|happening)|didn'?t work|push it|commit it|test it|run it|use (that|this))\b|^why\??$/i

const FENCED_CODE = /```/
const INLINE_CODE_SYNTAX = /`[^`]+(?:\(\)|=>|::|\.[a-z_]\w*|=)[^`]*`/i

const ERROR_OUTPUT =
  /(Traceback \(most recent call last\)|^\s+at \S+ \(?\S+:\d+(:\d+)?\)?$|\b\w*(Error|Exception):\s|\b(TypeError|ReferenceError|SyntaxError|RangeError|NullPointerException)\b|\berror TS\d+|\bE\d{4}\b|panicked at|Segmentation fault|\bHTTP\s+[45]\d\d\b|\bexit code\s+[1-9]\d*|\b(ENOENT|EPERM|EBUSY|ECONNREFUSED)\b)/m

const CODE_FILE =
  /\b[\w-]+\.(ts|tsx|js|jsx|mjs|cjs|py|rs|go|java|kt|rb|php|cs|cpp|cc|c|h|hpp|swift|sql|sh|ps1|css|scss|html|vue|svelte|lua|dart|scala|toml|ya?ml|json)\b/i

const CODE_WORDS =
  /\b(code|coding|function|method|class|interface|type|refactor(ing)?|compile[sd]?|compiler|build (error|fails?)|stack ?trace|bug|debug(ging)?|unit tests?|test suite|vitest|pytest|jest|lint(er)?|oxlint|typescript|javascript|python|rust|golang|java|c\+\+|c#|kotlin|swift|sql|regex|api|endpoint|schema|migration|repo(sitory)?|git|commit|pull request|\bpr\b|branch|merge|npm|pnpm|pip|cargo|docker(file)?|script|snippet|implement(ation)?|codebase|variable|null pointer|segfault|async|promise|hook|component|store|ipc|electron)\b/i

const AGENTIC_CUE =
  /\b(run (the )?(tests?|suite|build|lint|script|command)|git (diff|rebase|bisect|log|status|cherry-pick)|codebase audit|repo(sitory)? audit|multi-step|step[- ]by[- ]step (fix|plan|workflow|execution)|inspect (the )?(files|logs|repo)|fix and verify|search the codebase)\b/i

const STRUCTURED_CODE_CUE =
  /\b(sql (query|migration|join|schema)|regex(p)?|regular expression|jq|awk|sed|json schema|zod schema|pydantic|dataclass)\b/i

const STRUCTURED_EXTRACT_CUE =
  /\b(extract|parse|normali[sz]e|convert|format|transform|tabular|csv|tsv|yaml|toml|xml|json|markdown table|key[- ]value|summari[sz]e (into|as))\b/i

const HEAVY_CODING_WORDS =
  /\b(refactor(ing)?|re-?architect|architecture|system design|migrat(e|ion|ing)|rewrite|root[- ]cause|race condition|deadlock|concurren(t|cy)|memory leak|security (audit|review)|vulnerab(le|ility)|distributed|across the (codebase|repo|project)|end[- ]to[- ]end)\b/i

const LIGHT_CODING_WORDS = /\b(typo|rename|reword|format|lint fix|one[- ]liner|comment|docstring)\b/i

const REASONING_WORDS =
  /\b(prove|proof|derive|theorem|lemma|equation|integral|probability|statistic(s|al)?|calculate|compute|math(s|ematics)?|logic(al)?|puzzle|riddle|trade-?offs?|pros and cons|compare|analy[sz]e|analysis|evaluate|strategy|plan(ning)?|decide|decision|why does|why do|why is|what if|reason(ing)? (about|through)|step[- ]by[- ]step|think (hard|carefully|deeply)|make no mistakes|ultrathink)\b/i

const CREATIVE_WORDS =
  /\b(story|short story|poem|poetry|essay|blog post|article|newsletter|cover letter|speech|script|screenplay|dialogue|fiction|narrative|roleplay|\brp\b|character (sheet|profile|voice|backstory)|persona|worldbuilding|lore|rewrite (this|my|it) (email|post|article|draft|in the style)|copywriting|tagline|slogan|brainstorm)\b/i

const ATTACK_MODE_EXIT =
  /\b((end|exit|stop|leave|disable|deactivate|turn\s+off|cancel|quit)\s+attack\s+mode|attack\s+mode\s+(off|over|done|ended|disabled)|stand\s+down|go\s+quiet|normal\s+mode|(no|not|without|outside|don'?t\s+(use|run|enable))\s+attack\s+mode)\b/i

const ATTACK_MODE_TRIGGER = /\b(attack\s+mode|go\s+loud)\b/i

const ATTACK_OSINT_CUE =
  /\b(attack\s+mode|go\s+loud|osint|vulnerability\s+sweep|pentest|penetration\s+test|dossier|threat\s+model|recon(naissance)?)\b/i

/** True when user text explicitly ends or declines Attack Mode. */
export function isAttackModeExit(text: string): boolean {
  return ATTACK_MODE_EXIT.test(text)
}

/** True when user text activates Attack Mode (unless it is an exit/negation phrase). */
export function isAttackModeTrigger(text: string): boolean {
  return !ATTACK_MODE_EXIT.test(text) && ATTACK_MODE_TRIGGER.test(text)
}

/** Replay visible user messages (and optional pending prompt) in order to determine
 *  whether Attack Mode is currently active in a session. */
export function detectAttackModeFromHistory(
  messages: readonly ChatMessage[],
  currentText?: string
): boolean {
  let active = false

  for (const message of messages) {
    if (message.hidden || message.role !== 'user') {
      continue
    }

    const msgText = message.parts
      .filter(part => part.type === 'text' && typeof part.text === 'string')
      .map(part => (part.type === 'text' ? part.text : ''))
      .join('\n')
      .trim()

    if (!msgText) {
      continue
    }

    if (isAttackModeExit(msgText)) {
      active = false
    } else if (isAttackModeTrigger(msgText)) {
      active = true
    }
  }

  const trimmedCurrent = (currentText ?? '').trim()

  if (trimmedCurrent) {
    if (isAttackModeExit(trimmedCurrent)) {
      active = false
    } else if (isAttackModeTrigger(trimmedCurrent)) {
      active = true
    }
  }

  return active
}

const words = (text: string): number => text.split(/\s+/).filter(Boolean).length

/** Long-context thresholds: past these the window matters more than anything else. */
export const LONG_CONTEXT_WORDS = 1500
export const LONG_CONTEXT_FILES = 3
export const LONG_CONTEXT_TOKENS = 48_000

/** Estimate total token pressure from prompt text, attached files, and history. */
export function estimateTurnTokens(
  text: string,
  files = 0,
  estimatedConversationTokens = 0
): number {
  const safeFiles = Math.max(0, files)
  const promptTokens = Math.ceil(text.length / 4) + safeFiles * 4000

  return promptTokens + Math.max(0, estimatedConversationTokens)
}

/** Extract conversation token footprint and coding history without altering
 *  `conversationSignals`'s return shape. */
export function conversationContextSignals(
  messages: readonly ChatMessage[],
  window = 4
): { estimatedConversationTokens: number; recentCodingContext: boolean } {
  let chars = 0
  let recentCodingContext = false
  let assistantSeen = 0

  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i]

    if (message.hidden) {
      continue
    }

    let toolCallsInMsg = 0

    for (const part of message.parts) {
      if (part.type === 'text' && typeof part.text === 'string') {
        chars += part.text.length

        if (message.role === 'assistant' && assistantSeen < window && FENCED_CODE.test(part.text)) {
          recentCodingContext = true
        }
      } else if (part.type === 'tool-call') {
        toolCallsInMsg += 1
        chars += 120
      }
    }

    if (message.role === 'assistant') {
      if (assistantSeen < window && toolCallsInMsg >= 2) {
        recentCodingContext = true
      }

      assistantSeen += 1
    }
  }

  return {
    estimatedConversationTokens: Math.ceil(chars / 4),
    recentCodingContext
  }
}

/** What kind of task and complexity one message represents. Pure and synchronous. */
export function classifyTaskKind(signals: AutoModelSignals): AutoTaskDecision {
  const text = (signals.text ?? '').trim()
  const files = Math.max(0, signals.files ?? 0)
  const images = Math.max(0, signals.images ?? 0)
  const count = words(text)
  const reasons: string[] = []

  if (!files && !images && SMALL_TALK.test(text)) {
    return { complexity: 'light', kind: 'chat', reasons: ['small-talk'] }
  }

  if (!files && !images && CONTINUATION.test(text) && signals.previousKind) {
    return {
      complexity: signals.previousComplexity ?? 'standard',
      kind: signals.previousKind,
      reasons: ['continuation']
    }
  }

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

  if (INLINE_CODE_SYNTAX.test(text)) {
    coding += 1
    reasons.push('inline-code')
  }

  if (CODE_WORDS.test(text)) {
    coding += 1
    reasons.push('code-words')
  }

  const agentic = AGENTIC_CUE.test(text)

  if (agentic) {
    coding += 2
    reasons.push('agentic-workflow')
  }

  if (STRUCTURED_CODE_CUE.test(text)) {
    coding += 1
    reasons.push('structured-code')
  }

  if ((signals.recentToolCalls ?? 0) >= 3) {
    coding += 1
    reasons.push('tool-run')
  }

  const heavyCoding = HEAVY_CODING_WORDS.test(text) || agentic
  const lightCoding =
    !heavyCoding && coding > 0 && count <= 14 && LIGHT_CODING_WORDS.test(text) && !ERROR_OUTPUT.test(text)
  const isCoding = coding >= 2 || (coding >= 1 && (count > 6 || files >= 1 || signals.recentCodingContext === true))
  const difficulty = classifyTaskDifficulty(signals)
  const hardDifficulty = ['high', 'xhigh', 'max', 'ultra'].includes(difficulty.level)
  const reasoningPrompt = (REASONING_WORDS.test(text) && difficulty.score >= 0) || ATTACK_OSINT_CUE.test(text)
  const structuredExtract = STRUCTURED_EXTRACT_CUE.test(text)

  // Multimodal images require a vision-capable model first; attach coding/reasoning context as secondaryKind.
  if (images > 0) {
    const secondaryKind: AutoTaskKind | undefined = isCoding
      ? 'coding'
      : reasoningPrompt || hardDifficulty
        ? 'reasoning'
        : undefined
    const complexity: AutoTaskComplexity =
      heavyCoding || coding >= 2 || hardDifficulty || images >= 2 ? 'heavy' : 'standard'

    return {
      complexity,
      kind: 'vision',
      reasons: [...reasons, 'vision'],
      ...(secondaryKind ? { secondaryKind } : {})
    }
  }

  const totalTokens = estimateTurnTokens(text, files, signals.estimatedConversationTokens)

  if (
    count >= LONG_CONTEXT_WORDS ||
    text.length >= LONG_CONTEXT_WORDS * 6 ||
    files >= LONG_CONTEXT_FILES ||
    totalTokens >= LONG_CONTEXT_TOKENS ||
    (count >= 900 && files >= 1)
  ) {
    const longReason =
      count >= LONG_CONTEXT_WORDS || text.length >= LONG_CONTEXT_WORDS * 6
        ? 'long-text'
        : files >= LONG_CONTEXT_FILES
          ? 'many-files'
          : 'deep-context'
    const secondaryKind: AutoTaskKind | undefined = isCoding
      ? 'coding'
      : reasoningPrompt || hardDifficulty
        ? 'reasoning'
        : undefined
    const complexity: AutoTaskComplexity = secondaryKind || heavyCoding || totalTokens >= 120_000 ? 'heavy' : 'standard'

    return {
      complexity,
      kind: 'long-context',
      reasons: [...reasons, longReason],
      ...(secondaryKind ? { secondaryKind } : {})
    }
  }

  // Contextual short follow-ups & active coding/reasoning continuity prevent jarring downgrades mid-task.
  if (
    !files &&
    count <= 18 &&
    signals.previousKind &&
    signals.previousKind !== 'chat' &&
    !CREATIVE_WORDS.test(text) &&
    FOLLOW_UP_CUE.test(text)
  ) {
    return {
      complexity: signals.previousComplexity ?? 'standard',
      kind: signals.previousKind,
      reasons: [...reasons, 'follow-up-continuity']
    }
  }

  if (isCoding) {
    const complexity: AutoTaskComplexity = lightCoding
      ? 'light'
      : heavyCoding || hardDifficulty || (coding >= 3 && (signals.recentToolCalls ?? 0) >= 2)
        ? 'heavy'
        : 'standard'

    return { complexity, kind: 'coding', reasons }
  }

  if (count >= 5 && CREATIVE_WORDS.test(text) && !reasoningPrompt) {
    const complexity: AutoTaskComplexity = count >= 80 || difficulty.score >= 1 ? 'standard' : 'light'

    return { complexity, kind: 'creative', reasons: [...reasons, 'creative'] }
  }

  if (reasoningPrompt || hardDifficulty) {
    const complexity: AutoTaskComplexity =
      heavyCoding || hardDifficulty || difficulty.score >= 3 ? 'heavy' : 'standard'

    return {
      complexity,
      kind: 'reasoning',
      reasons: [...reasons, reasoningPrompt ? 'reasoning-words' : `difficulty-${difficulty.level}`]
    }
  }

  if (
    !files &&
    count <= 18 &&
    signals.recentCodingContext === true &&
    (signals.previousKind === 'coding' || signals.previousKind === 'reasoning') &&
    !CREATIVE_WORDS.test(text) &&
    !structuredExtract
  ) {
    return {
      complexity: signals.previousComplexity ?? 'standard',
      kind: signals.previousKind,
      reasons: [...reasons, 'follow-up-continuity']
    }
  }

  if (structuredExtract) {
    return { complexity: 'standard', kind: 'chat', reasons: [...reasons, 'structured'] }
  }

  const chatComplexity: AutoTaskComplexity =
    files === 0 && count <= 14 && difficulty.score <= 0 ? 'light' : 'standard'

  return { complexity: chatComplexity, kind: 'chat', reasons: [...reasons, chatComplexity] }
}

// Generic capability/tier/modality hints extracted from catalog model IDs.
const SMALL_HINT =
  /(^|[-_/.:])(mini|nano|micro|flash|lite|light|haiku|small|tiny|air|instant|turbo|8b|7b|4b|3b|1b)([-_/.:]|$)/i
const LARGE_HINT = /(^|[-_/.:])(opus|pro|max|ultra|large|405b|plus|heavy|flagship)([-_/.:]|$)/i
const MID_STRONG_HINT =
  /(^|[-_/.:])(sonnet|gpt-5|gpt-4\.1|gpt-4o|gemini-2\.5|gemini-3|deepseek-v[34]|qwen3|glm-[45]|kimi|grok-[34]|70b|72b|235b)([-_/.:]|$)/i
const CODE_HINT = /(code|coder|codex|codestral|devstral)/i
const THINKING_HINT = /(thinking|reason(er|ing)?|(^|[-_/])r1([-_/.]|$)|(^|[-_/])o[134]([-_/.]|$))/i
const VISION_HINT =
  /(^|[-_/.:])(vision|vl|pixtral|llava|gpt-4o|gpt-4\.1|gpt-5|claude-(3|4|sonnet|opus|haiku)|gemini|qwen[^/]*vl|grok-[234]|pix)([-_/.:]|$)/i
const TEXT_ONLY_HINT =
  /(^|[-_/.:])(codestral|devstral|coder-only|deepseek-coder|deepseek-r1-distill|text-only|completion)([-_/.:]|$)/i

// OpenUncensored model-family heuristics aligned with gateway/telegram_auto.py while
// staying resilient to new or renamed catalog slugs.
const OPENUNCENSORED_VISION_HINT =
  /(gemma[-_]?4|qwen[-_]?4|qwen[-_]?3\.8|glm[-_]?5|kimi[-_]?k3|mimo[-_]?v2\.6|pixtral|llava|internvl|minicpm[-_]?v|molmo)/i
const OPENUNCENSORED_TEXT_ONLY_HINT =
  /(deepseek[-_]?r1|distill|mythomax|remm|cydonia|magnum|hermes[-_]?4[-_]?405b)/i
const OPENUNCENSORED_CREATIVE_HINT =
  /(abliterated|venice|uncensored|mythomax|remm|cydonia|magnum|hermes[-_]?4|gemma[-_]?4|roleplay|\brp\b)/i
const OPENUNCENSORED_FRONTIER_HINT =
  /(kimi[-_]?k3\.1[-_]?pro|glm[-_]?5\.3|deepseek[-_]?v4\.1|qwen[-_]?4|qwen[-_]?3\.8|mimo[-_]?v2\.6)/i
const OPENUNCENSORED_FAST_HINT =
  /(flash|lite|mini|nano|haiku|small|instant|fast|gemma[-_]?4[-_]?e?4b|gemma[-_]?4[-_]?12b|\b[3478]b\b)/i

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

/** True when a candidate clearly fails a hard requirement (context overflow, non-vision,
 *  or fast/non-thinking model during a heavy coding/reasoning turn). */
function failsHardRequirement(
  kind: AutoTaskKind,
  candidate: AutoModelCandidate,
  options?: AutoModelRankOptions
): boolean {
  const caps = candidate.capabilities as ModelCapabilitiesWithVision | null | undefined
  const context = caps?.context_window ?? 0
  const needed = options?.estimatedTokens ?? 0

  if (needed > 0 && context > 0 && context < needed * 1.15) {
    return true
  }

  if (kind === 'vision') {
    if (caps?.vision === false) {
      return true
    }

    if (
      caps?.vision !== true &&
      (TEXT_ONLY_HINT.test(candidate.model) || OPENUNCENSORED_TEXT_ONLY_HINT.test(candidate.model)) &&
      !VISION_HINT.test(candidate.model)
    ) {
      return true
    }
  }

  if (
    (kind === 'coding' || kind === 'reasoning') &&
    options?.complexity === 'heavy' &&
    caps?.fast === true &&
    caps?.reasoning === false
  ) {
    return true
  }

  return false
}

/** How well one candidate fits a task kind & complexity. Higher is better. */
export function scoreModelForTask(
  kind: AutoTaskKind,
  candidate: AutoModelCandidate,
  options?: AutoModelRankOptions
): number {
  const id = candidate.model
  const caps = candidate.capabilities as ModelCapabilitiesWithVision | null | undefined
  const small = SMALL_HINT.test(id) || OPENUNCENSORED_FAST_HINT.test(id)
  const large = LARGE_HINT.test(id)
  const midStrong = MID_STRONG_HINT.test(id)
  const codeSpecialized = CODE_HINT.test(id)
  const thinking = THINKING_HINT.test(id) || caps?.reasoning === true
  const frontier = OPENUNCENSORED_FRONTIER_HINT.test(id)
  const creativeFamily = OPENUNCENSORED_CREATIVE_HINT.test(id)
  const context = caps?.context_window ?? 0
  const price = inputPrice(candidate.pricing)
  const complexity = options?.complexity ?? 'standard'
  let score = 0

  if (options?.estimatedTokens && context > 0 && context < options.estimatedTokens * 1.15) {
    score -= 8
  }

  switch (kind) {
    case 'chat':
      score += small ? 3 : 0
      score += caps?.fast ? 1 : 0
      score -= large ? 2 : 0
      score -= frontier && !small ? 1 : 0
      score -= THINKING_HINT.test(id) ? 1 : 0

      if (price !== null) {
        score += price <= 0.5 ? 1 : price >= 5 ? -1 : 0
      }

      break
    case 'coding':
      score += codeSpecialized ? (complexity === 'heavy' ? 3.5 : 3) : 0
      score += large ? (complexity === 'heavy' ? 3 : 2) : 0
      score += frontier ? (complexity === 'heavy' ? 1.5 : 1) : 0
      score += !large && !small && midStrong ? 1.25 : 0
      score += thinking ? (complexity === 'heavy' ? 1.5 : 1) : 0
      score -= small ? (complexity === 'light' ? 0.5 : complexity === 'heavy' ? 3 : 2) : 0
      score += context >= 200_000 ? 1 : 0
      break
    case 'reasoning':
      score += thinking ? (complexity === 'heavy' ? 3.5 : 3) : 0
      score += large ? (complexity === 'heavy' ? 3 : 2) : 0
      score += frontier ? (complexity === 'heavy' ? 1.5 : 1) : 0
      score += !large && !small && midStrong ? 1 : 0
      score -= small ? (complexity === 'heavy' ? 3 : 2) : 0
      break
    case 'creative':
      score += large ? 2.5 : 0
      score += creativeFamily ? 3 : 0
      score += !large && !small && midStrong ? 2 : 0
      score -= codeSpecialized ? 1.5 : 0
      score -= small ? 1.5 : 0
      break
    case 'vision': {
      if (caps?.vision === true) {
        score += 4
      } else if (caps?.vision === false) {
        score -= 6
      } else {
        const visionCapable = VISION_HINT.test(id) || OPENUNCENSORED_VISION_HINT.test(id)
        const textOnly =
          (TEXT_ONLY_HINT.test(id) || OPENUNCENSORED_TEXT_ONLY_HINT.test(id)) && !VISION_HINT.test(id)

        score += visionCapable ? 4 : 0
        score -= textOnly ? 6 : 0
      }

      score += large ? 1.5 : midStrong ? 1 : 0
      score += frontier ? 0.75 : 0
      score -= small ? 1 : 0

      if (options?.secondaryKind === 'coding') {
        score += codeSpecialized ? 1.5 : 0
        score += thinking ? 0.75 : 0
      } else if (options?.secondaryKind === 'reasoning') {
        score += thinking ? 1.5 : 0
      }

      break
    }
    case 'long-context':
      // log2 steps over 32k: 64k=1, 128k=2, 256k=3, 1M=5. Unknown windows score 0.
      score += context > 32_000 ? Math.log2(context / 32_000) * 1.5 : 0
      score -= context > 0 && context < 32_000 ? 3 : 0
      score += large ? 0.5 : 0
      score += frontier ? 0.5 : 0

      if (options?.secondaryKind === 'coding') {
        score += codeSpecialized ? 1.5 : 0
      } else if (options?.secondaryKind === 'reasoning') {
        score += thinking ? 1 : 0
      }

      break
  }

  // Light tie-break preference for starred OpenUncensored models within the same tier.
  if (candidate.favorite) {
    score += 0.5
  }

  score -= candidate.healthPenalty ?? 0

  return score
}

/** Stickiness for the model the session already runs: staying keeps the prompt
 *  cache warm and avoids a switch, so another model must beat it clearly. */
export const CURRENT_MODEL_BONUS = 1.5

/** Rank candidates for a task kind, best first. Ties keep catalog order.
 *  Stickiness is withheld if the active model fails a hard capability check. */
export function rankModelsForTask(
  kind: AutoTaskKind,
  candidates: readonly AutoModelCandidate[],
  current?: { model: string; provider: string } | null,
  options?: AutoModelRankOptions
): RankedModel[] {
  return candidates
    .map((candidate, index) => {
      const isCurrent =
        !!current &&
        candidate.provider === current.provider &&
        candidate.model.replace(/-fast$/, '') === current.model.replace(/-fast$/, '')
      const allowStickiness = isCurrent && !failsHardRequirement(kind, candidate, options)

      return {
        candidate,
        index,
        score: scoreModelForTask(kind, candidate, options) + (allowStickiness ? CURRENT_MODEL_BONUS : 0)
      }
    })
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map(({ candidate, score }) => ({ candidate, score }))
}

const minEffort = (a: ReasoningEffort, b: ReasoningEffort): ReasoningEffort =>
  REASONING_EFFORTS.indexOf(a) <= REASONING_EFFORTS.indexOf(b) ? a : b

const maxEffort = (a: ReasoningEffort, b: ReasoningEffort): ReasoningEffort =>
  REASONING_EFFORTS.indexOf(a) >= REASONING_EFFORTS.indexOf(b) ? a : b

/** Synchronize Auto-Effort with the Auto-Model task classification so model tier
 *  and reasoning effort never contradict (e.g. light chat never runs high/max
 *  effort; heavy coding never drops to minimal/low). */
export function syncAutoEffortWithTask(
  difficulty: AutoEffortDecision,
  task: AutoTaskDecision
): AutoEffortDecision {
  if (difficulty.reasons.includes('small-talk') || task.reasons.includes('small-talk')) {
    return { level: 'minimal', score: -4, reasons: ['small-talk'] }
  }

  if (difficulty.reasons.includes('continuation') || task.reasons.includes('continuation')) {
    return difficulty
  }

  const explicitDepth =
    difficulty.reasons.includes('depth-request') || difficulty.reasons.includes('max-depth-request')
  let level = difficulty.level
  const reasons = [...difficulty.reasons]

  switch (task.kind) {
    case 'chat':
      if (!explicitDepth) {
        const cap: ReasoningEffort =
          task.complexity === 'light' ? (difficulty.score <= -1 ? 'minimal' : 'low') : 'medium'

        level = minEffort(level, cap)
        reasons.push(`sync-chat-${cap}`)
      }

      break
    case 'coding':
      if (task.complexity === 'heavy') {
        const heavyFloor: ReasoningEffort =
          difficulty.reasons.includes('max-depth-request') || difficulty.score >= 5 ? 'max' : 'high'

        level = maxEffort(level, heavyFloor)
        reasons.push(`sync-coding-${heavyFloor}`)
      } else if (task.complexity === 'standard') {
        level = maxEffort(level, 'medium')
        reasons.push('sync-coding-standard')
      } else {
        level = maxEffort(level, 'low')
        reasons.push('sync-coding-light')
      }

      break
    case 'reasoning': {
      const floor: ReasoningEffort =
        task.complexity === 'heavy'
          ? difficulty.reasons.includes('max-depth-request') || difficulty.score >= 5
            ? 'max'
            : 'high'
          : 'medium'

      level = maxEffort(level, floor)
      reasons.push(`sync-reasoning-${floor}`)
      break
    }
    case 'vision':
      level = maxEffort(
        level,
        task.secondaryKind === 'coding' || task.secondaryKind === 'reasoning' || task.complexity === 'heavy'
          ? 'high'
          : 'medium'
      )
      reasons.push('sync-vision')
      break
    case 'long-context':
      level = maxEffort(level, task.secondaryKind ? 'high' : 'medium')
      reasons.push('sync-long-context')
      break
    case 'creative':
      level = maxEffort(level, 'medium')

      if (!explicitDepth) {
        level = minEffort(level, 'high')
      }

      reasons.push('sync-creative')
      break
  }

  return { level, score: difficulty.score, reasons }
}
