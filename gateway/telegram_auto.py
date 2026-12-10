"""Telegram-only always-Auto model and synchronized reasoning effort router.

When a turn originates from Telegram (``Platform.TELEGRAM``), this module
enforces:
1. Auto Model selection restricted strictly to models from the configured
   OpenUncensored provider (``custom:openuncensored`` / ``openuncensored``).
2. Synchronized Auto Effort resolved jointly from prompt intent, conversation
   history, and session continuity, then clamped onto the chosen model's
   supported reasoning levels.

All non-Telegram platforms bypass this router completely.
"""

from __future__ import annotations

import logging
import math
import re
import threading
from collections import OrderedDict
from dataclasses import dataclass, field
from typing import Any, Optional, Sequence
from urllib.parse import urlparse

from agent.reasoning_effort import (
    EFFORT_LADDER,
    OPENAI_COMPAT_WIRE_EFFORTS,
    clamp_effort,
    declared_route_efforts,
    route_effort_overrides,
    route_supported_efforts,
)
from gateway.config import Platform
from hermes_cli.config import get_compatible_custom_providers, load_config_readonly
from hermes_cli.providers import custom_provider_slug

logger = logging.getLogger("gateway.telegram_auto")

_MAX_SESSION_STATES = 512
_STATE_LOCK = threading.Lock()
_SESSION_STATES: OrderedDict[str, TelegramAutoState] = OrderedDict()

# Pre-compiled heuristic matchers (mirrors apps/desktop/src/lib/auto-model.ts and auto-effort.ts)
_SMALL_TALK_RE = re.compile(
    r"^(hi|hey|hello|yo|sup|thanks|thank you|thx|ty|cheers|nice|cool|great|awesome|perfect|lol|haha|good (?:morning|afternoon|evening|night)|bye|goodbye|np|no problem)[\s!.,:)]*$",
    re.IGNORECASE,
)
_CONTINUATION_RE = re.compile(
    r"^(ok(?:ay)?|k|yes|yep|yeah|sure|go|go ahead|go on|do it|continue|keep going|proceed|next|carry on|sounds good|lgtm|ship it|resume|try again)[\s!.,]*$",
    re.IGNORECASE,
)
_FOLLOW_UP_CUE_RE = re.compile(
    r"\b(fix (?:that|this|it|line\b)|now (?:add|update|do|fix|test|run)|also (?:add|update|check)|what about|why did (?:that|this|it)|make (?:it|that)|change (?:it|that)|do the same|still (?:failing|broken|happening)|didn'?t work|push it|commit it|test it|run it|use (?:that|this))\b",
    re.IGNORECASE,
)
_DEPTH_REQUEST_RE = re.compile(
    r"\b(make no mistakes|no mistakes|be (?:very |extra )?careful|carefully|thorough(?:ly)?|deep[- ]dive|in depth|in-depth|think (?:hard|deeply|carefully)|step[- ]by[- ]step|double[- ]check|rigorous(?:ly)?|exhaustive(?:ly)?)\b",
    re.IGNORECASE,
)
_MAX_DEPTH_REQUEST_RE = re.compile(
    r"\b(ultrathink|think (?:really|very) hard|think as hard as you can|maximum effort|max effort)\b",
    re.IGNORECASE,
)
_HEAVY_TASK_RE = re.compile(
    r"\b(refactor(?:ing)?|re-?architect|architecture|architectural|system design|design (?:a|an|the) (?:system|api|schema|architecture)|migrat(?:e|ion|ing)|rewrite|root[- ]cause|race condition|deadlock|concurren(?:t|cy)|memory leak|security (?:audit|review)|vulnerab(?:le|ility|ilities)|threat model|algorithm|complexity analysis|prove|proof|distributed|scalab(?:le|ility)|end[- ]to[- ]end|from scratch|across the (?:codebase|repo|project))\b",
    re.IGNORECASE,
)
_TASK_RE = re.compile(
    r"\b(debug(?:ging)?|fix(?:ing)?|bug|broken|error|exception|crash(?:es|ing)?|fail(?:s|ing|ure)?|regression|implement(?:ing|ation)?|build|optimi[sz]e|performance|slow|investigate|analy[sz]e|analysis|compare|trade-?offs?|design|review|test(?:s|ing)?|explain|why|how (?:does|do|can|should|would)|what if|plan|strategy|edge cases?)\b",
    re.IGNORECASE,
)
_LIGHT_TASK_RE = re.compile(
    r"\b(quick(?:ly)?|simple|small|tiny|minor|just|typo|rename|reword|rephrase|translate|summari[sz]e|tl;?dr|format|spell(?:ing)?|what(?:'s| is) the|remind me|list)\b",
    re.IGNORECASE,
)

_FENCED_CODE_RE = re.compile(r"```")
_INLINE_CODE_SYNTAX_RE = re.compile(r"`[^`]+(?:\(\)|=>|::|\.[a-z_]\w*|=)[^`]*`", re.IGNORECASE)
_ERROR_OUTPUT_RE = re.compile(
    r"(Traceback \(most recent call last\)|^\s+at \S+ \(?\S+:\d+(?::\d+)?\)?$|\b\w*(?:Error|Exception):\s|\b(?:TypeError|ReferenceError|SyntaxError|RangeError|NullPointerException)\b|\berror TS\d+|\bE\d{4}\b|panicked at|Segmentation fault|\bHTTP\s+[45]\d\d\b|\bexit code\s+[1-9]\d*|\b(?:ENOENT|EPERM|EBUSY|ECONNREFUSED)\b)",
    re.MULTILINE,
)
_CODE_FILE_RE = re.compile(
    r"(?:@file:|@image:|(?:^|[\s`'\"(])(?:\.{0,2}/)?(?:[\w.-]+/)+[\w.-]+\.[a-z]{1,5}\b|\b[\w-]+\.(?:ts|tsx|js|jsx|mjs|cjs|py|rs|go|java|kt|rb|php|cs|cpp|cc|c|h|hpp|swift|sql|sh|ps1|css|scss|html|vue|svelte|lua|dart|scala|toml|ya?ml|json|md)\b)",
    re.IGNORECASE,
)
_CODE_WORDS_RE = re.compile(
    r"\b(code|coding|function|method|class|interface|type|refactor(?:ing)?|compile[sd]?|compiler|build (?:error|fails?)|stack ?trace|bug|debug(?:ging)?|unit tests?|test suite|vitest|pytest|jest|lint(?:er)?|oxlint|typescript|javascript|python|rust|golang|java|c\+\+|c#|kotlin|swift|sql|regex|api|endpoint|schema|migration|repo(?:sitory)?|git|commit|pull request|\bpr\b|branch|merge|npm|pnpm|pip|cargo|docker(?:file)?|script|snippet|implement(?:ation)?|codebase|variable|null pointer|segfault|async|promise|hook|component|store|ipc|electron)\b",
    re.IGNORECASE,
)
_HEAVY_CODING_WORDS_RE = re.compile(
    r"\b(refactor(?:ing)?|re-?architect|architecture|system design|migrat(?:e|ion|ing)|rewrite|root[- ]cause|race condition|deadlock|concurren(?:t|cy)|memory leak|security (?:audit|review)|vulnerab(?:le|ility)|distributed|across the (?:codebase|repo|project)|end[- ]to[- ]end)\b",
    re.IGNORECASE,
)
_LIGHT_CODING_WORDS_RE = re.compile(
    r"\b(typo|rename|reword|format|lint fix|one[- ]liner|comment|docstring)\b",
    re.IGNORECASE,
)
_REASONING_WORDS_RE = re.compile(
    r"\b(prove|proof|derive|theorem|lemma|equation|integral|probability|statistic(?:s|al)?|calculate|compute|math(?:s|ematics)?|logic(?:al)?|puzzle|riddle|trade-?offs?|pros and cons|compare|analy[sz]e|analysis|evaluate|strategy|plan(?:ning)?|decide|decision|why does|why do|why is|what if|reason(?:ing)? (?:about|through)|step[- ]by[- ]step|think (?:hard|carefully|deeply)|make no mistakes|ultrathink)\b",
    re.IGNORECASE,
)
_CREATIVE_WORDS_RE = re.compile(
    r"\b(story|short story|poem|poetry|essay|blog post|article|newsletter|cover letter|speech|script|dialogue|fiction|narrative|rewrite (?:this|my) (?:email|post|article|paragraph|draft)|draft (?:an? )?(?:email|letter|post|announcement)|brainstorm|creative|tagline|slogan|roleplay|role-?play|persona|character)\b",
    re.IGNORECASE,
)
_LIST_ITEM_RE = re.compile(r"^\s*(?:\d+[.)]|[-*•])\s+\S", re.MULTILINE)
_INLINE_IMAGE_MARKER_RE = re.compile(r"(?:@image:|\[Attached image|\bSent image\b|\[Image\b)", re.IGNORECASE)
_INLINE_FILE_MARKER_RE = re.compile(r"(?:@file:|\[Attached file|\[Document\b|\[Attached document)", re.IGNORECASE)

_LONG_CONTEXT_WORDS = 1200
_LONG_CONTEXT_FILES = 3
_LONG_CONTEXT_TOKENS = 60_000

# Model ID capability/tier matchers tailored to OpenUncensored + general OSS naming conventions.
_THINKING_HINT_RE = re.compile(
    r"(?:^|[-_/.:])(thinking|reasoner|reasoning|r1)(?:[-_/.:]|$)",
    re.IGNORECASE,
)
_FLAGSHIP_HINT_RE = re.compile(
    r"(kimi-k3\.1-pro|hermes-4-405b|abliterated-large-v2|(?:^|[-_/.:])(?:opus|pro|max|ultra|405b|70b|72b|235b)(?:[-_/.:]|$))",
    re.IGNORECASE,
)
_MID_STRONG_HINT_RE = re.compile(
    r"(glm-5\.[0-9]|deepseek-v4\.[0-9]|deepseek-v4|qwen4|qwen3\.[68]|kimi-k3|gemma-4-(?:26b|31b)|mimo-v2\.6|abliterated-large|(?:^|[-_/.:])(?:36b|35b|32b|31b|27b|24b)(?:[-_/.:]|$))",
    re.IGNORECASE,
)
_SMALL_FAST_HINT_RE = re.compile(
    r"(?:^|[-_/.:])(flash|fast|mini|nano|micro|lite|light|small|tiny|turbo|instant|8b|9b|12b|13b)(?:[-_/.:]|$)",
    re.IGNORECASE,
)
_ULTRA_TINY_HINT_RE = re.compile(
    r"(?:^|[-_/.:])(8b|9b|12b|13b|mini)(?:[-_/.:]|$)",
    re.IGNORECASE,
)
_CODE_HINT_RE = re.compile(r"(code|coder|codex|codestral|devstral|deepseek-v4|glm-5|kimi-k3|qwen4|qwen3\.8)", re.IGNORECASE)
_CREATIVE_RP_HINT_RE = re.compile(
    r"(venice-uncensored|role-?play|(?:-|^)rp(?:-|$)|magnum|euryale|cydonia|skyfall|mythomax|remm|lunaris|unslopnemo|weaver|aion|abliterated-large-v2|glm-5\.3-uncensored)",
    re.IGNORECASE,
)
_VISION_HINT_RE = re.compile(
    r"(?:^|[-_/.:])(vision|vl|pixtral|llava|gemma-4|qwen4|qwen3\.8|glm-5|kimi-k3|mimo-v2\.6)(?:[-_/.:]|$)",
    re.IGNORECASE,
)
_TEXT_ONLY_HINT_RE = re.compile(
    r"(?:deepseek-r1-distill|mythomax|remm|l3-lunaris|l3\.1-euryale|neuraldaredevil|aion-rp|cydonia|unslopnemo|skyfall|magnum-v4|hermes-4-405b|text-only)",
    re.IGNORECASE,
)

# Family priors for quality within OpenUncensored's catalog when multiple candidates tie on general tier.
_MODERN_FAMILY_BONUS: tuple[tuple[re.Pattern[str], float], ...] = (
    (re.compile(r"kimi-k3\.1-pro", re.IGNORECASE), 8.0),
    (re.compile(r"glm-5\.3", re.IGNORECASE), 7.5),
    (re.compile(r"deepseek-v4\.1", re.IGNORECASE), 7.0),
    (re.compile(r"qwen4", re.IGNORECASE), 6.5),
    (re.compile(r"qwen3\.8", re.IGNORECASE), 6.0),
    (re.compile(r"mimo-v2\.6", re.IGNORECASE), 5.0),
    (re.compile(r"gemma-4-(?:31b|26b)", re.IGNORECASE), 4.5),
    (re.compile(r"abliterated-large-v2|abliterated-large-flash", re.IGNORECASE), 4.0),
)


@dataclass(frozen=True)
class OpenUncensoredCandidate:
    model: str
    provider: str
    base_url: str = ""
    capabilities: dict[str, Any] = field(default_factory=dict)
    reasoning_efforts: tuple[str, ...] = ()
    context_length: Optional[int] = None
    supports_vision: Optional[bool] = None
    supports_reasoning: Optional[bool] = None


@dataclass(frozen=True)
class TelegramAutoState:
    model: str
    provider: str
    task_kind: str
    complexity: str
    effort: Optional[str]
    reasons: tuple[str, ...] = ()


@dataclass(frozen=True)
class TelegramAutoSignals:
    text: str
    images: int = 0
    files: int = 0
    user_turns: int = 0
    recent_tool_calls: int = 0
    estimated_conversation_tokens: int = 0
    recent_coding_context: bool = False
    previous_kind: Optional[str] = None
    previous_complexity: Optional[str] = None
    previous_effort: Optional[str] = None
    previous_model: Optional[str] = None


@dataclass(frozen=True)
class AutoEffortDecision:
    level: str
    score: int
    reasons: tuple[str, ...]


@dataclass(frozen=True)
class AutoTaskDecision:
    kind: str
    complexity: str
    reasons: tuple[str, ...]
    secondary_kind: Optional[str] = None


@dataclass(frozen=True)
class RankedCandidate:
    candidate: OpenUncensoredCandidate
    score: float


@dataclass(frozen=True)
class TelegramAutoRoute:
    model: str
    provider: str
    runtime_kwargs: dict[str, Any]
    reasoning_config: Optional[dict[str, Any]]
    effort: Optional[str]
    task_kind: str
    complexity: str
    reasons: tuple[str, ...]
    candidate_count: int


def is_telegram_source(source: Any) -> bool:
    """Return True strictly when *source* represents a Telegram session."""
    return source is not None and getattr(source, "platform", None) == Platform.TELEGRAM


def get_telegram_auto_state(session_key: Optional[str]) -> Optional[TelegramAutoState]:
    """Return cached continuity state for *session_key*, if present."""
    if not session_key:
        return None
    with _STATE_LOCK:
        state = _SESSION_STATES.get(session_key)
        if state is not None:
            _SESSION_STATES.move_to_end(session_key)
        return state


def record_telegram_auto_state(session_key: Optional[str], state: TelegramAutoState) -> None:
    """Persist continuity state for *session_key* with bounded LRU eviction."""
    if not session_key:
        return
    with _STATE_LOCK:
        _SESSION_STATES[session_key] = state
        _SESSION_STATES.move_to_end(session_key)
        while len(_SESSION_STATES) > _MAX_SESSION_STATES:
            _SESSION_STATES.popitem(last=False)


def clear_telegram_auto_state(session_key: Optional[str]) -> None:
    """Clear continuity state for *session_key* (e.g. on /new or /reset)."""
    if not session_key:
        return
    with _STATE_LOCK:
        _SESSION_STATES.pop(session_key, None)


def _normalize_token(value: str) -> str:
    return re.sub(r"[^a-z0-9]", "", value.strip().lower())


def is_openuncensored_entry(entry: Any) -> bool:
    """True when a custom provider config dict describes the OpenUncensored provider."""
    if not isinstance(entry, dict):
        return False
    name = str(entry.get("name") or "")
    provider_key = str(entry.get("provider_key") or "")
    if _normalize_token(name) == "openuncensored" or _normalize_token(provider_key) == "openuncensored":
        return True
    if name and custom_provider_slug(name) == "custom:openuncensored":
        return True
    base_url = str(entry.get("base_url") or entry.get("url") or "").strip()
    if base_url:
        try:
            host = (urlparse(base_url).hostname or "").lower()
            if host == "openuncensored.com" or host.endswith(".openuncensored.com"):
                return True
        except ValueError:
            pass
    return False


def _parse_bool_flag(value: Any) -> Optional[bool]:
    if isinstance(value, bool):
        return value
    return None


def _parse_positive_int(value: Any) -> Optional[int]:
    if isinstance(value, bool):
        return None
    try:
        parsed = int(value)
        return parsed if parsed > 0 else None
    except (TypeError, ValueError):
        return None


def _parse_efforts_tuple(raw: Any) -> tuple[str, ...]:
    if not isinstance(raw, (list, tuple)):
        return ()
    seen: list[str] = []
    for item in raw:
        if not isinstance(item, str):
            continue
        lvl = item.strip().lower()
        if lvl in OPENAI_COMPAT_WIRE_EFFORTS and lvl not in seen:
            seen.append(lvl)
    return tuple(seen)


def _extract_candidates_from_entry(
    entry: dict[str, Any],
    provider_slug: str,
    base_url: str,
) -> list[OpenUncensoredCandidate]:
    raw_models = entry.get("models")
    candidates: list[OpenUncensoredCandidate] = []
    seen_models: set[str] = set()

    def _add(model_id: str, meta: Optional[dict[str, Any]] = None) -> None:
        cleaned = model_id.strip()
        if not cleaned or cleaned == "__discovered_model_catalog__" or cleaned in seen_models:
            return
        meta_dict = meta if isinstance(meta, dict) else {}
        if meta_dict.get("disabled") is True or meta_dict.get("enabled") is False:
            return
        seen_models.add(cleaned)
        caps = meta_dict.get("capabilities") if isinstance(meta_dict.get("capabilities"), dict) else {}
        supports_vision = _parse_bool_flag(meta_dict.get("supports_vision"))
        if supports_vision is None:
            supports_vision = _parse_bool_flag(caps.get("vision"))
        supports_reasoning = _parse_bool_flag(meta_dict.get("supports_reasoning"))
        if supports_reasoning is None:
            supports_reasoning = _parse_bool_flag(caps.get("reasoning"))
        context_length = _parse_positive_int(
            meta_dict.get("context_length") or caps.get("context_length")
        )
        efforts = _parse_efforts_tuple(
            meta_dict.get("reasoning_efforts") or caps.get("reasoning_efforts")
        )
        candidates.append(
            OpenUncensoredCandidate(
                model=cleaned,
                provider=provider_slug,
                base_url=base_url,
                capabilities=dict(caps),
                reasoning_efforts=efforts,
                context_length=context_length,
                supports_vision=supports_vision,
                supports_reasoning=supports_reasoning,
            )
        )

    if isinstance(raw_models, dict):
        for model_key, model_val in raw_models.items():
            if isinstance(model_key, str):
                _add(model_key, model_val if isinstance(model_val, dict) else None)
    elif isinstance(raw_models, list):
        for item in raw_models:
            if isinstance(item, str):
                _add(item)
            elif isinstance(item, dict):
                mid = item.get("id") or item.get("model") or item.get("name")
                if isinstance(mid, str):
                    _add(mid, item)

    return candidates


def _cached_openuncensored_models(provider_slug: str, base_url: str) -> list[OpenUncensoredCandidate]:
    """Read-only fallback to cached provider models if entry.models is empty (zero network I/O)."""
    try:
        from hermes_cli.models import _load_provider_models_cache

        cache = _load_provider_models_cache()
        if not isinstance(cache, dict):
            return []
        for key in (provider_slug, "custom:openuncensored", "openuncensored"):
            row = cache.get(key)
            if isinstance(row, dict):
                models = row.get("models")
                if isinstance(models, list) and models:
                    return [
                        OpenUncensoredCandidate(
                            model=str(m).strip(),
                            provider=provider_slug,
                            base_url=base_url,
                        )
                        for m in models
                        if isinstance(m, str) and m.strip()
                    ]
    except Exception:
        logger.debug("telegram_auto: cache lookup failed", exc_info=True)
    return []


def list_openuncensored_candidates(
    user_config: Optional[dict[str, Any]] = None,
) -> tuple[Optional[str], list[OpenUncensoredCandidate]]:
    """Return ``(provider_slug, candidates)`` strictly for the OpenUncensored provider."""
    try:
        if isinstance(user_config, dict):
            cfg = user_config
        else:
            cfg = load_config_readonly()
    except Exception:
        logger.debug("telegram_auto: failed reading config", exc_info=True)
        cfg = user_config if isinstance(user_config, dict) else {}

    entries = get_compatible_custom_providers(cfg)
    matched = next((entry for entry in entries if is_openuncensored_entry(entry)), None)
    if not isinstance(matched, dict):
        return None, []

    name = str(matched.get("name") or "openuncensored").strip()
    provider_slug = custom_provider_slug(name) if name else "custom:openuncensored"
    base_url = str(matched.get("base_url") or matched.get("url") or "").strip()

    candidates = _extract_candidates_from_entry(matched, provider_slug, base_url)
    if not candidates:
        candidates = _cached_openuncensored_models(provider_slug, base_url)
    if not candidates:
        return provider_slug, []
    return provider_slug, candidates


def _count_words(text: str) -> int:
    return len([tok for tok in text.split() if tok])


def _extract_message_text(msg: dict[str, Any]) -> str:
    content = msg.get("content")
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts: list[str] = []
        for item in content:
            if isinstance(item, dict) and isinstance(item.get("text"), str):
                parts.append(item["text"])
        return "\n".join(parts)
    return ""


def extract_telegram_turn_signals(
    message: str,
    history: Any = None,
    *,
    image_count: int = 0,
    file_count: int = 0,
    previous_state: Optional[TelegramAutoState] = None,
) -> TelegramAutoSignals:
    """Derive prompt, attachment, and conversation history signals synchronously."""
    text = (message or "").strip()
    inferred_images = image_count
    inferred_files = file_count
    if inferred_images <= 0 and _INLINE_IMAGE_MARKER_RE.search(text):
        inferred_images = max(1, len(_INLINE_IMAGE_MARKER_RE.findall(text)))
    if inferred_files <= 0 and _INLINE_FILE_MARKER_RE.search(text):
        inferred_files = max(1, len(_INLINE_FILE_MARKER_RE.findall(text)))

    user_turns = 1
    recent_tool_calls = 0
    total_chars = len(text)
    recent_coding_context = False
    assistant_seen = 0

    if isinstance(history, list):
        for msg in reversed(history):
            if not isinstance(msg, dict):
                continue
            role = str(msg.get("role") or "").lower()
            msg_text = _extract_message_text(msg)
            total_chars += len(msg_text)
            if role == "user":
                user_turns += 1
            elif role == "assistant":
                tool_calls = msg.get("tool_calls")
                tc_len = len(tool_calls) if isinstance(tool_calls, list) else 0
                if assistant_seen < 4:
                    recent_tool_calls += tc_len
                    if tc_len >= 2 or _FENCED_CODE_RE.search(msg_text):
                        recent_coding_context = True
                total_chars += tc_len * 120
                assistant_seen += 1

    return TelegramAutoSignals(
        text=text,
        images=max(0, inferred_images),
        files=max(0, inferred_files),
        user_turns=user_turns,
        recent_tool_calls=recent_tool_calls,
        estimated_conversation_tokens=math.ceil(total_chars / 4) if total_chars > 0 else 0,
        recent_coding_context=recent_coding_context,
        previous_kind=previous_state.task_kind if previous_state else None,
        previous_complexity=previous_state.complexity if previous_state else None,
        previous_effort=previous_state.effort if previous_state else None,
        previous_model=previous_state.model if previous_state else None,
    )


def level_for_score(score: int) -> str:
    """Map an integer difficulty score onto the Hermes reasoning effort ladder."""
    if score <= -2:
        return "minimal"
    if score <= -1:
        return "low"
    if score <= 1:
        return "medium"
    if score <= 3:
        return "high"
    if score <= 5:
        return "xhigh"
    if score <= 7:
        return "max"
    return "ultra"


def classify_task_difficulty(signals: TelegramAutoSignals) -> AutoEffortDecision:
    """Judge task difficulty and pick an effort level synchronously."""
    text = (signals.text or "").strip()
    attachments = max(0, signals.images) + max(0, signals.files)
    reasons: list[str] = []

    if attachments == 0 and _SMALL_TALK_RE.match(text):
        return AutoEffortDecision(level="minimal", score=-4, reasons=("small-talk",))

    if (
        attachments == 0
        and _CONTINUATION_RE.match(text)
        and signals.previous_effort
        and signals.previous_effort in EFFORT_LADDER
    ):
        return AutoEffortDecision(
            level=signals.previous_effort,
            score=0,
            reasons=("continuation",),
        )

    score = 0
    word_count = _count_words(text)
    file_refs = len(_CODE_FILE_RE.findall(text))
    list_items = len(_LIST_ITEM_RE.findall(text))

    if word_count <= 4 and attachments == 0:
        score -= 1
        reasons.append("terse")
    elif word_count >= 250:
        score += 2
        reasons.append("very-long-prompt")
    elif word_count >= 80:
        score += 1
        reasons.append("long-prompt")

    if _LIGHT_TASK_RE.search(text) and word_count <= 20:
        score -= 1
        reasons.append("light-cue")

    if _MAX_DEPTH_REQUEST_RE.search(text):
        score += 4
        reasons.append("max-depth-cue")
    elif _DEPTH_REQUEST_RE.search(text):
        score += 2
        reasons.append("depth-cue")

    if _HEAVY_TASK_RE.search(text):
        score += 2
        reasons.append("heavy-task")
    elif _TASK_RE.search(text):
        score += 1
        reasons.append("task")

    if _FENCED_CODE_RE.search(text):
        score += 1
        reasons.append("code-block")

    if _ERROR_OUTPUT_RE.search(text):
        score += 1
        reasons.append("error-output")

    if file_refs >= 3 or list_items >= 4:
        score += 1
        reasons.append("multi-item")

    if attachments >= 2:
        score += 1
        reasons.append("attachments")

    if signals.recent_tool_calls >= 3:
        score += 1
        reasons.append("tool-run")

    if signals.user_turns >= 6 and word_count <= 15 and not _LIGHT_TASK_RE.search(text):
        score += 1
        reasons.append("deep-thread")

    return AutoEffortDecision(level=level_for_score(score), score=score, reasons=tuple(reasons))


def _estimate_turn_tokens(text: str, files: int, conversation_tokens: int) -> int:
    return math.ceil(len(text) / 4) + max(0, files) * 2500 + max(0, conversation_tokens)


def classify_task_kind(
    signals: TelegramAutoSignals,
    difficulty: AutoEffortDecision,
) -> AutoTaskDecision:
    """Classify task intent and complexity tier without latency or side effects."""
    text = (signals.text or "").strip()
    files = max(0, signals.files)
    images = max(0, signals.images)
    word_count = _count_words(text)
    reasons: list[str] = []

    if files == 0 and images == 0 and _SMALL_TALK_RE.match(text):
        return AutoTaskDecision(kind="chat", complexity="light", reasons=("small-talk",))

    if files == 0 and images == 0 and _CONTINUATION_RE.match(text) and signals.previous_kind:
        return AutoTaskDecision(
            kind=signals.previous_kind,
            complexity=signals.previous_complexity or "standard",
            reasons=("continuation",),
        )

    coding_score = 0
    if _FENCED_CODE_RE.search(text):
        coding_score += 2
        reasons.append("code-block")
    if _ERROR_OUTPUT_RE.search(text):
        coding_score += 2
        reasons.append("error-output")
    if _CODE_FILE_RE.search(text):
        coding_score += 1
        reasons.append("code-file")
    if _INLINE_CODE_SYNTAX_RE.search(text):
        coding_score += 1
        reasons.append("inline-code")
    if _CODE_WORDS_RE.search(text):
        coding_score += 1
        reasons.append("code-words")
    if signals.recent_tool_calls >= 3:
        coding_score += 1
        reasons.append("tool-run")

    heavy_coding = bool(_HEAVY_CODING_WORDS_RE.search(text))
    light_coding = (
        not heavy_coding
        and coding_score > 0
        and word_count <= 14
        and bool(_LIGHT_CODING_WORDS_RE.search(text))
        and not _ERROR_OUTPUT_RE.search(text)
    )
    is_coding = coding_score >= 2 or (
        coding_score >= 1 and (word_count > 6 or signals.recent_coding_context)
    )
    hard_difficulty = difficulty.level in ("high", "xhigh", "max", "ultra")
    reasoning_prompt = bool(_REASONING_WORDS_RE.search(text)) and difficulty.score >= 0

    if images > 0:
        secondary: Optional[str] = (
            "coding" if is_coding else ("reasoning" if (reasoning_prompt or hard_difficulty) else None)
        )
        complexity = (
            "heavy" if (heavy_coding or coding_score >= 2 or hard_difficulty or images >= 2) else "standard"
        )
        reasons.append("vision")
        return AutoTaskDecision(
            kind="vision",
            complexity=complexity,
            reasons=tuple(reasons),
            secondary_kind=secondary,
        )

    total_tokens = _estimate_turn_tokens(text, files, signals.estimated_conversation_tokens)
    if (
        word_count >= _LONG_CONTEXT_WORDS
        or len(text) >= _LONG_CONTEXT_WORDS * 6
        or files >= _LONG_CONTEXT_FILES
        or total_tokens >= _LONG_CONTEXT_TOKENS
    ):
        long_reason = (
            "long-text"
            if (word_count >= _LONG_CONTEXT_WORDS or len(text) >= _LONG_CONTEXT_WORDS * 6)
            else ("many-files" if files >= _LONG_CONTEXT_FILES else "deep-context")
        )
        secondary = (
            "coding" if is_coding else ("reasoning" if (reasoning_prompt or hard_difficulty) else None)
        )
        complexity = "heavy" if (secondary or heavy_coding or total_tokens >= 120_000) else "standard"
        reasons.append(long_reason)
        return AutoTaskDecision(
            kind="long-context",
            complexity=complexity,
            reasons=tuple(reasons),
            secondary_kind=secondary,
        )

    if (
        files == 0
        and word_count <= 14
        and signals.previous_kind
        and signals.previous_kind != "chat"
        and _FOLLOW_UP_CUE_RE.search(text)
        and not _CREATIVE_WORDS_RE.search(text)
    ):
        reasons.append("follow-up")
        return AutoTaskDecision(
            kind=signals.previous_kind,
            complexity=signals.previous_complexity or "standard",
            reasons=tuple(reasons),
        )

    if is_coding:
        if light_coding:
            complexity = "light"
        elif heavy_coding or hard_difficulty or (coding_score >= 3 and signals.recent_tool_calls >= 2):
            complexity = "heavy"
        else:
            complexity = "standard"
        return AutoTaskDecision(kind="coding", complexity=complexity, reasons=tuple(reasons))

    if word_count >= 5 and _CREATIVE_WORDS_RE.search(text) and not reasoning_prompt:
        complexity = "standard" if (word_count >= 80 or difficulty.score >= 1) else "light"
        reasons.append("creative")
        return AutoTaskDecision(kind="creative", complexity=complexity, reasons=tuple(reasons))

    if reasoning_prompt or hard_difficulty:
        complexity = "heavy" if (heavy_coding or hard_difficulty or difficulty.score >= 3) else "standard"
        reasons.append("reasoning-words" if reasoning_prompt else f"difficulty-{difficulty.level}")
        return AutoTaskDecision(kind="reasoning", complexity=complexity, reasons=tuple(reasons))

    chat_complexity = "light" if (word_count <= 14 and difficulty.score <= 0) else "standard"
    reasons.append("light")
    return AutoTaskDecision(kind="chat", complexity=chat_complexity, reasons=tuple(reasons))


def _family_prior(model_id: str) -> float:
    for pattern, bonus in _MODERN_FAMILY_BONUS:
        if pattern.search(model_id):
            return bonus
    return 0.0


def _candidate_supports_vision(candidate: OpenUncensoredCandidate) -> bool:
    if candidate.supports_vision is True:
        return True
    if candidate.supports_vision is False:
        return False
    return bool(_VISION_HINT_RE.search(candidate.model)) and not bool(
        _TEXT_ONLY_HINT_RE.search(candidate.model)
    )


def _candidate_supports_reasoning(candidate: OpenUncensoredCandidate) -> bool:
    if candidate.supports_reasoning is True:
        return True
    if candidate.supports_reasoning is False:
        return False
    return bool(_THINKING_HINT_RE.search(candidate.model))


def _fails_hard_requirement(
    kind: str,
    candidate: OpenUncensoredCandidate,
    estimated_tokens: int = 0,
) -> bool:
    if candidate.context_length is not None and estimated_tokens > 0:
        if candidate.context_length < estimated_tokens * 0.9:
            return True
    if kind == "vision":
        if candidate.supports_vision is False:
            return True
        if _TEXT_ONLY_HINT_RE.search(candidate.model) and not candidate.supports_vision:
            return True
    return False


def _score_kind_affinity(
    kind: str,
    complexity: str,
    candidate: OpenUncensoredCandidate,
    *,
    estimated_tokens: int = 0,
) -> float:
    mid = candidate.model.lower()
    is_small = bool(_SMALL_FAST_HINT_RE.search(mid))
    is_ultra_tiny = bool(_ULTRA_TINY_HINT_RE.search(mid))
    is_flagship = bool(_FLAGSHIP_HINT_RE.search(mid))
    is_mid = bool(_MID_STRONG_HINT_RE.search(mid))
    is_thinking = _candidate_supports_reasoning(candidate)
    is_code = bool(_CODE_HINT_RE.search(mid))
    is_creative_rp = bool(_CREATIVE_RP_HINT_RE.search(mid))
    is_vision = _candidate_supports_vision(candidate)
    family = _family_prior(mid)

    score = 0.0

    if kind == "vision":
        if is_vision:
            score += 46.0
        elif not _TEXT_ONLY_HINT_RE.search(mid):
            score += 4.0
        else:
            score -= 80.0
        if complexity == "heavy":
            if is_flagship:
                score += 18.0
            elif is_mid:
                score += 14.0
        else:
            if is_mid or is_small:
                score += 10.0
        score += family * 0.6

    elif kind == "long-context":
        ctx = candidate.context_length
        if ctx is not None:
            if ctx >= max(estimated_tokens, 200_000):
                score += 36.0
            elif ctx >= 100_000:
                score += 24.0
            elif ctx < max(estimated_tokens, 64_000):
                score -= 70.0
        if is_flagship:
            score += 22.0
        elif is_mid:
            score += 18.0
        if is_thinking:
            score += 6.0 if complexity == "heavy" else 2.0
        if is_ultra_tiny:
            score -= 22.0
        score += family

    elif kind == "coding":
        if is_code:
            score += 14.0
        if complexity == "heavy":
            if is_flagship:
                score += 34.0
            elif is_mid:
                score += 24.0
            if is_thinking:
                score += 26.0
            if is_ultra_tiny:
                score -= 36.0
            elif is_small and not is_thinking:
                score -= 10.0
            if is_creative_rp and not is_mid and not is_flagship:
                score -= 18.0
        elif complexity == "light":
            if is_small:
                score += 26.0
            if is_mid:
                score += 16.0
            if is_flagship:
                score -= 10.0
            if is_thinking:
                score -= 6.0
        else:  # standard
            if is_mid:
                score += 26.0
            if is_flagship:
                score += 22.0
            if is_thinking:
                score += 14.0
            if is_ultra_tiny:
                score -= 24.0
            elif is_small and not is_mid:
                score -= 8.0
        score += family

    elif kind == "reasoning":
        if is_thinking:
            score += 38.0
        if complexity == "heavy":
            if is_flagship:
                score += 32.0
            elif is_mid:
                score += 22.0
            if is_ultra_tiny:
                score -= 36.0
        else:
            if is_mid:
                score += 24.0
            if is_flagship:
                score += 20.0
            if is_ultra_tiny:
                score -= 24.0
        if is_creative_rp and not is_thinking and not is_mid:
            score -= 14.0
        score += family

    elif kind == "creative":
        if is_creative_rp:
            score += 30.0
        if complexity == "light":
            if is_small:
                score += 18.0
            if is_mid:
                score += 16.0
        else:
            if is_flagship:
                score += 24.0
            elif is_mid:
                score += 22.0
        if "distill" in mid or is_ultra_tiny:
            score -= 18.0
        if is_thinking and "creative" not in mid:
            score -= 6.0
        score += family * 0.7

    else:  # chat
        if complexity == "light":
            if is_small:
                score += 34.0
            if is_mid and not is_flagship:
                score += 12.0
            if is_flagship:
                score -= 26.0
            if is_thinking:
                score -= 22.0
            if "405b" in mid:
                score -= 20.0
        else:
            if is_mid:
                score += 24.0
            if is_small:
                score += 16.0
            if is_flagship:
                score += 6.0
            if is_thinking:
                score -= 4.0
        score += family * 0.8

    return score


def score_openuncensored_candidate(
    task: AutoTaskDecision,
    candidate: OpenUncensoredCandidate,
    *,
    estimated_tokens: int = 0,
    previous_model: Optional[str] = None,
) -> float:
    """Compute a deterministic fitness score for one OpenUncensored model candidate."""
    if _fails_hard_requirement(task.kind, candidate, estimated_tokens):
        return -1e6

    score = _score_kind_affinity(
        task.kind,
        task.complexity,
        candidate,
        estimated_tokens=estimated_tokens,
    )
    if task.secondary_kind:
        score += 0.45 * _score_kind_affinity(
            task.secondary_kind,
            task.complexity,
            candidate,
            estimated_tokens=estimated_tokens,
        )

    if previous_model and candidate.model == previous_model:
        # Stickiness avoids ping-ponging across closely scored variants without overriding task fit.
        mid = candidate.model.lower()
        light_chat_mismatch = task.kind == "chat" and task.complexity == "light" and (
            _candidate_supports_reasoning(candidate) or bool(_FLAGSHIP_HINT_RE.search(mid))
        )
        heavy_mismatch = (
            task.kind in ("coding", "reasoning")
            and task.complexity == "heavy"
            and bool(_ULTRA_TINY_HINT_RE.search(mid))
        )
        if not light_chat_mismatch and not heavy_mismatch:
            score += 4.0

    return score


def rank_openuncensored_candidates(
    task: AutoTaskDecision,
    candidates: Sequence[OpenUncensoredCandidate],
    *,
    estimated_tokens: int = 0,
    previous_model: Optional[str] = None,
) -> list[RankedCandidate]:
    """Rank OpenUncensored candidates highest-fitness-first with deterministic tie-breaking."""
    ranked = [
        RankedCandidate(
            candidate=cand,
            score=score_openuncensored_candidate(
                task,
                cand,
                estimated_tokens=estimated_tokens,
                previous_model=previous_model,
            ),
        )
        for cand in candidates
    ]
    ranked.sort(key=lambda item: (-item.score, item.candidate.model))
    return ranked


def _clamp_floor_to_minimum(level: str, minimum: str) -> str:
    if level in EFFORT_LADDER and minimum in EFFORT_LADDER:
        if EFFORT_LADDER.index(level) < EFFORT_LADDER.index(minimum):
            return minimum
    return level


def _clamp_ceiling_to_maximum(level: str, maximum: str) -> str:
    if level in EFFORT_LADDER and maximum in EFFORT_LADDER:
        if EFFORT_LADDER.index(level) > EFFORT_LADDER.index(maximum):
            return maximum
    return level


def sync_auto_effort_for_candidate(
    difficulty: AutoEffortDecision,
    task: AutoTaskDecision,
    candidate: OpenUncensoredCandidate,
    *,
    user_config: Optional[dict[str, Any]] = None,
) -> tuple[Optional[dict[str, Any]], Optional[str]]:
    """Synchronize Auto Effort with *task* and clamp onto *candidate*'s wire levels."""
    if candidate.supports_reasoning is False:
        return None, None

    level = difficulty.level
    if task.kind == "chat" and task.complexity == "light":
        level = "minimal" if "small-talk" in task.reasons else _clamp_ceiling_to_maximum(level, "low")
    elif task.kind in ("coding", "reasoning") and task.complexity == "heavy":
        level = _clamp_floor_to_minimum(level, "high")
    elif task.kind in ("coding", "reasoning") and task.complexity == "standard":
        level = _clamp_floor_to_minimum(level, "medium")
    elif task.kind == "creative" and task.complexity == "light":
        level = _clamp_ceiling_to_maximum(level, "low")
    elif task.kind in ("vision", "long-context") and task.complexity == "heavy":
        min_level = "high" if task.secondary_kind in ("coding", "reasoning") else "medium"
        level = _clamp_floor_to_minimum(level, min_level)

    supported = candidate.reasoning_efforts
    if not supported and isinstance(user_config, dict):
        supported = declared_route_efforts(
            candidate.provider,
            candidate.model,
            base_url=candidate.base_url or None,
            config=user_config,
        )
    if not supported:
        supported = route_supported_efforts(
            candidate.provider,
            candidate.model,
            base_url=candidate.base_url or None,
        )

    overrides = route_effort_overrides(
        candidate.provider,
        candidate.model,
        base_url=candidate.base_url or None,
    )
    clamped = clamp_effort(level, supported, overrides) or level

    if clamped == "none":
        return {"enabled": False}, "none"
    return {"enabled": True, "effort": clamped}, clamped


def resolve_telegram_auto_route(
    *,
    source: Any,
    session_key: Optional[str],
    message: str,
    history: Any = None,
    user_config: Optional[dict[str, Any]] = None,
    image_count: int = 0,
    file_count: int = 0,
) -> Optional[TelegramAutoRoute]:
    """Resolve an OpenUncensored Auto-Model + Auto-Effort route for a Telegram turn.

    Returns ``None`` immediately for non-Telegram sources or when no OpenUncensored
    provider/models are configured.
    """
    if not is_telegram_source(source):
        return None

    provider_slug, candidates = list_openuncensored_candidates(user_config)
    if not provider_slug or not candidates:
        logger.warning(
            "Telegram auto-mode active, but no OpenUncensored provider models are configured; "
            "falling back to standard route resolution."
        )
        return None

    previous_state = get_telegram_auto_state(session_key)
    signals = extract_telegram_turn_signals(
        message,
        history,
        image_count=image_count,
        file_count=file_count,
        previous_state=previous_state,
    )
    difficulty = classify_task_difficulty(signals)
    task = classify_task_kind(signals, difficulty)
    estimated_tokens = _estimate_turn_tokens(
        signals.text, signals.files, signals.estimated_conversation_tokens
    )
    ranked = rank_openuncensored_candidates(
        task,
        candidates,
        estimated_tokens=estimated_tokens,
        previous_model=signals.previous_model,
    )
    picked = ranked[0].candidate

    from gateway.run import _resolve_runtime_agent_kwargs_for_provider

    runtime_kwargs = dict(
        _resolve_runtime_agent_kwargs_for_provider(provider_slug, target_model=picked.model) or {}
    )
    runtime_kwargs.pop("model", None)
    caps = dict(runtime_kwargs.get("capabilities") or {})
    if picked.capabilities:
        caps.update(picked.capabilities)
    if picked.context_length is not None and "context_length" not in caps:
        caps["context_length"] = picked.context_length
    if picked.supports_vision is not None and "vision" not in caps:
        caps["vision"] = picked.supports_vision
    runtime_kwargs["capabilities"] = caps

    reasoning_config, resolved_effort = sync_auto_effort_for_candidate(
        difficulty,
        task,
        picked,
        user_config=user_config,
    )
    combined_reasons = tuple(dict.fromkeys([*task.reasons, *difficulty.reasons]))
    record_telegram_auto_state(
        session_key,
        TelegramAutoState(
            model=picked.model,
            provider=provider_slug,
            task_kind=task.kind,
            complexity=task.complexity,
            effort=resolved_effort,
            reasons=combined_reasons,
        ),
    )
    return TelegramAutoRoute(
        model=picked.model,
        provider=provider_slug,
        runtime_kwargs=runtime_kwargs,
        reasoning_config=reasoning_config,
        effort=resolved_effort,
        task_kind=task.kind,
        complexity=task.complexity,
        reasons=combined_reasons,
        candidate_count=len(candidates),
    )
