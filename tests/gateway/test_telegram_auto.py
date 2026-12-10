"""Tests for Telegram-only always-Auto (OpenUncensored) model + Auto effort routing."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from gateway.config import Platform
from gateway.platforms.base import MessageEvent, MessageType
from gateway.session import SessionSource
from gateway.telegram_auto import (
    clear_telegram_auto_state,
    get_telegram_auto_state,
    list_openuncensored_candidates,
    resolve_telegram_auto_route,
)


def _sample_user_config() -> dict:
    return {
        "model": {"default": "openai/gpt-5", "provider": "openai"},
        "providers": {
            "openai": {
                "base_url": "https://api.openai.com/v1",
                "models": {"gpt-5": {}, "gpt-5-mini": {}},
            },
            "inferhub": {
                "base_url": "https://api.inferhub.dev/v1",
                "models": {"ag/claude-opus-5-5": {}, "ag/gemini-4-hydrogen": {}},
            },
            "openuncensored": {
                "base_url": "https://api.openuncensored.com/v1",
                "models": {
                    "abliterated-large-flash": {},
                    "abliterated-large-v2": {},
                    "deepseek-r1-distill-qwen-32b-abliterated": {"supports_vision": False},
                    "deepseek-v4.1-flash-1017-uncensored": {},
                    "deepseek-v4.1-flash-1017-uncensored-thinking": {},
                    "gemma-4-31b-gembrain-uncensored-heretic": {"supports_vision": True},
                    "glm-5.3-flash-uncensored": {},
                    "glm-5.3-uncensored": {},
                    "hermes-4-405b": {},
                    "kimi-k3.1-pro-uncensored": {"context_length": 262144},
                    "qwen3.8-27b-uncensored-fast": {},
                    "qwen4-35b-a3b-uncensored-thinking": {"reasoning_efforts": ["low", "high"]},
                    "venice-uncensored": {},
                },
            },
        },
    }


def _tg_source(chat_id: str = "12345") -> SessionSource:
    return SessionSource(platform=Platform.TELEGRAM, chat_id=chat_id, user_id="u1")


def _fake_runtime_for_provider(provider: str, target_model: str | None = None) -> dict:
    return {
        "provider": "custom",
        "requested_provider": provider,
        "base_url": "https://api.openuncensored.com/v1",
        "api_key": "test-openuncensored-key",
        "api_mode": "chat_completions",
        "request_overrides": {},
        "capabilities": {},
    }


def test_non_telegram_platforms_return_none():
    cfg = _sample_user_config()
    for plat in (Platform.LOCAL, Platform.DISCORD, Platform.SLACK, Platform.WHATSAPP):
        src = SessionSource(platform=plat, chat_id="c1", user_id="u1")
        assert (
            resolve_telegram_auto_route(
                source=src,
                session_key=f"{plat.value}:c1",
                message="refactor this python module",
                user_config=cfg,
            )
            is None
        )
    assert resolve_telegram_auto_route(source=None, session_key=None, message="hi", user_config=cfg) is None


def test_list_openuncensored_candidates_excludes_other_providers():
    cfg = _sample_user_config()
    provider_slug, candidates = list_openuncensored_candidates(cfg)
    assert provider_slug == "custom:openuncensored"
    model_ids = {c.model for c in candidates}
    assert "glm-5.3-uncensored" in model_ids
    assert "kimi-k3.1-pro-uncensored" in model_ids
    assert "gpt-5" not in model_ids
    assert "ag/claude-opus-5-5" not in model_ids


def test_missing_openuncensored_provider_returns_none_gracefully():
    cfg = {
        "providers": {
            "inferhub": {
                "base_url": "https://api.inferhub.dev/v1",
                "models": {"ag/claude-opus-5-5": {}},
            }
        }
    }
    provider_slug, candidates = list_openuncensored_candidates(cfg)
    assert provider_slug is None
    assert candidates == []
    with patch("gateway.run._resolve_runtime_agent_kwargs_for_provider", side_effect=_fake_runtime_for_provider):
        route = resolve_telegram_auto_route(
            source=_tg_source(),
            session_key="telegram:missing-ou",
            message="hello",
            user_config=cfg,
        )
    assert route is None


def test_telegram_auto_routing_matrix_and_continuity():
    cfg = _sample_user_config()
    skey = "telegram:matrix-test"
    clear_telegram_auto_state(skey)
    allowed_models = {c.model for c in list_openuncensored_candidates(cfg)[1]}

    with patch("gateway.run._resolve_runtime_agent_kwargs_for_provider", side_effect=_fake_runtime_for_provider):
        # 1. Small talk -> fast non-thinking OpenUncensored model + minimal effort
        greet = resolve_telegram_auto_route(
            source=_tg_source(),
            session_key=skey,
            message="hi!",
            user_config=cfg,
        )
        assert greet is not None
        assert greet.model in allowed_models
        assert "thinking" not in greet.model
        assert greet.task_kind == "chat"
        assert greet.complexity == "light"
        assert greet.effort == "minimal"
        assert greet.reasoning_config == {"enabled": True, "effort": "minimal"}

        # 2. Heavy coding/debugging -> flagship/thinking OpenUncensored model + high+ effort
        heavy_code = resolve_telegram_auto_route(
            source=_tg_source(),
            session_key=skey,
            message="Refactor this race condition carefully step-by-step:\n```python\nTraceback (most recent call last):\nRuntimeError: deadlock\n```",
            user_config=cfg,
        )
        assert heavy_code is not None
        assert heavy_code.model in allowed_models
        assert heavy_code.task_kind == "coding"
        assert heavy_code.complexity == "heavy"
        assert heavy_code.effort in ("high", "xhigh", "max")

        # 3. Follow-up continuation inherits coding tier & elevated effort
        followup = resolve_telegram_auto_route(
            source=_tg_source(),
            session_key=skey,
            message="do it",
            user_config=cfg,
        )
        assert followup is not None
        assert followup.model in allowed_models
        assert followup.task_kind == "coding"
        assert followup.complexity == "heavy"
        assert followup.effort == heavy_code.effort

        # 4. Vision turn selects multimodal-compatible OpenUncensored model
        vision = resolve_telegram_auto_route(
            source=_tg_source(),
            session_key=skey,
            message="what error is shown in this screenshot?",
            image_count=1,
            user_config=cfg,
        )
        assert vision is not None
        assert vision.model in allowed_models
        assert vision.task_kind == "vision"
        assert vision.model != "deepseek-r1-distill-qwen-32b-abliterated"
        assert vision.model != "hermes-4-405b"

        # 5. Creative turn favors creative OpenUncensored model
        creative = resolve_telegram_auto_route(
            source=_tg_source(),
            session_key=skey,
            message="Write a dramatic short story with vivid dialogue between two detectives.",
            user_config=cfg,
        )
        assert creative is not None
        assert creative.model in allowed_models
        assert creative.task_kind == "creative"

        # 6. Return to small talk resets down smoothly to fast/minimal
        bye = resolve_telegram_auto_route(
            source=_tg_source(),
            session_key=skey,
            message="thanks!",
            user_config=cfg,
        )
        assert bye is not None
        assert bye.task_kind == "chat"
        assert bye.effort == "minimal"

    clear_telegram_auto_state(skey)
    assert get_telegram_auto_state(skey) is None


def test_effort_clamping_and_non_reasoning_model():
    cfg = {
        "providers": {
            "openuncensored": {
                "base_url": "https://api.openuncensored.com/v1",
                "models": {
                    "qwen4-35b-a3b-uncensored-thinking": {
                        "reasoning_efforts": ["low", "high"],
                    },
                },
            }
        }
    }
    skey = "telegram:clamp-test"
    clear_telegram_auto_state(skey)
    with patch("gateway.run._resolve_runtime_agent_kwargs_for_provider", side_effect=_fake_runtime_for_provider):
        route = resolve_telegram_auto_route(
            source=_tg_source(),
            session_key=skey,
            message="hi",
            user_config=cfg,
        )
    assert route is not None
    assert route.model == "qwen4-35b-a3b-uncensored-thinking"
    # "minimal" clamps onto ["low", "high"] -> weakest supported "low"
    assert route.effort == "low"
    assert route.reasoning_config == {"enabled": True, "effort": "low"}

    cfg_no_reasoning = {
        "providers": {
            "openuncensored": {
                "base_url": "https://api.openuncensored.com/v1",
                "models": {
                    "venice-uncensored": {"supports_reasoning": False},
                },
            }
        }
    }
    clear_telegram_auto_state(skey)
    with patch("gateway.run._resolve_runtime_agent_kwargs_for_provider", side_effect=_fake_runtime_for_provider):
        route_off = resolve_telegram_auto_route(
            source=_tg_source(),
            session_key=skey,
            message="prove this theorem carefully",
            user_config=cfg_no_reasoning,
        )
    assert route_off is not None
    assert route_off.reasoning_config is None
    assert route_off.effort is None
    clear_telegram_auto_state(skey)


def test_turn_runner_overrides_telegram_but_leaves_local_untouched():
    from gateway.run_turn_runner import TurnRunner
    from gateway.turn_context import TurnContext

    cfg = _sample_user_config()

    def _run_case(source: SessionSource) -> tuple[str, str | None, dict | None]:
        runner = MagicMock()
        runner._peek_session_state.return_value = None
        runner._provider_routing = {}
        runner._resolve_session_agent_runtime.return_value = (
            "openai/gpt-5",
            {"provider": "openai", "api_key": "openai-key", "base_url": "https://api.openai.com/v1"},
        )
        runner._resolve_session_reasoning_config.return_value = {"enabled": True, "effort": "medium"}
        runner._resolve_session_service_tier.return_value = None

        captured: dict = {}

        def _fake_turn_route(message, model, runtime_kwargs, tier=None):
            captured["model"] = model
            captured["requested_provider"] = runtime_kwargs.get("requested_provider") or runtime_kwargs.get("provider")
            return {"model": model, "runtime": runtime_kwargs, "service_tier": tier, "signature": (model,)}

        runner._resolve_turn_agent_config.side_effect = _fake_turn_route
        runner._consume_pending_turn_sidecar_notes.return_value = []

        ctx = TurnContext(
            source=source,
            session_key=f"{source.platform.value}:c99",
            session_id="sid-1",
            message="Refactor this Python function with a deadlock bug:\n```python\nTraceback (most recent call last):\nRuntimeError: lock\n```",
            history=[],
            user_config=cfg,
        )
        turn = TurnRunner(runner, ctx)
        turn._combined_ephemeral_prompt = MagicMock(return_value="")
        turn._setup_stream_consumer = MagicMock(return_value=(None, None, None, False))
        turn._resolve_turn_agent = MagicMock(return_value=(MagicMock(), False))
        turn._wire_turn_agent_callbacks = MagicMock()
        turn._load_turn_history = MagicMock(return_value=([], None, []))
        turn._prepare_turn_message = MagicMock(return_value=("msg", 1.0))
        turn._run_conversation_with_approval = MagicMock(
            return_value={"final_response": "done", "messages": [], "api_calls": 1}
        )
        turn._finish_stream_consumer = MagicMock()
        turn._sync_session_after_run = MagicMock(return_value=(False, "sid-1", 0))
        turn._build_agent_run_result = MagicMock(return_value={"final_response": "done"})

        with patch("gateway.run._resolve_runtime_agent_kwargs_for_provider", side_effect=_fake_runtime_for_provider):
            with patch("gateway.run._current_max_iterations", return_value=20):
                turn.run_sync()

        return captured["model"], captured["requested_provider"], runner._reasoning_config

    tg_key = "telegram:c99"
    clear_telegram_auto_state(tg_key)
    tg_model, tg_provider, tg_reasoning = _run_case(_tg_source("c99"))
    assert tg_provider == "custom:openuncensored"
    assert tg_model in {c.model for c in list_openuncensored_candidates(cfg)[1]}
    assert tg_reasoning is not None and tg_reasoning["effort"] in ("high", "xhigh", "max")
    clear_telegram_auto_state(tg_key)

    local_model, local_provider, local_reasoning = _run_case(
        SessionSource(platform=Platform.LOCAL, chat_id="desktop", user_id="u1")
    )
    assert local_model == "openai/gpt-5"
    assert local_provider == "openai"
    assert local_reasoning == {"enabled": True, "effort": "medium"}


def test_telegram_model_and_reasoning_commands_locked_to_auto():
    from gateway.slash_commands_model import GatewayModelCommandsMixin

    class _DummyCommands(GatewayModelCommandsMixin):
        def _session_key_for_source(self, source):
            return f"{source.platform.value}:{source.chat_id}"

        def _parse_reasoning_command_args(self, raw: str):
            return raw.strip().lower(), False

        async def _handle_codex_runtime_command(self, event, args=None):
            return "codex"

    dummy = _DummyCommands()
    tg_src = _tg_source("777")
    clear_telegram_auto_state("telegram:777")

    model_event = MessageEvent(
        text="/model openai/gpt-5",
        message_type=MessageType.TEXT,
        source=tg_src,
    )
    reasoning_event = MessageEvent(
        text="/reasoning low",
        message_type=MessageType.TEXT,
        source=tg_src,
    )

    with patch("gateway.run._load_gateway_config", return_value=_sample_user_config()):
        model_reply = asyncio.run(dummy._handle_model_command(model_event))
        reasoning_reply = asyncio.run(dummy._handle_reasoning_command(reasoning_event))

    assert "Auto mode" in (model_reply or "")
    assert "OpenUncensored" in (model_reply or "")
    assert "Auto mode" in (reasoning_reply or "")
    assert "OpenUncensored" in (reasoning_reply or "")

    with patch("gateway.run._load_gateway_config", return_value={}):
        assert dummy._telegram_auto_locked_reply(model_event, command_name="model") is None
