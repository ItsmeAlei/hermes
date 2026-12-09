"""Telegram home channel: one status message (Online / Offline / Working); each new status deletes the last."""

import json
from unittest.mock import AsyncMock

import pytest

import gateway.home_status_message as home_status
import gateway.run as gateway_run
from gateway.config import HomeChannel, Platform, PlatformConfig
from gateway.platforms.base import SendResult
from tests.gateway.restart_test_helpers import make_restart_runner

pytestmark = pytest.mark.home_status_message


def _runner(tmp_path, monkeypatch, prefix="m"):
    monkeypatch.setattr(gateway_run, "_hermes_home", tmp_path)
    monkeypatch.setattr(home_status, "_store_path", lambda: tmp_path / "home_status_message.json")
    runner, adapter = make_restart_runner()
    runner.config.platforms[Platform.TELEGRAM].home_channel = HomeChannel(
        platform=Platform.TELEGRAM, chat_id="home-42", name="Home")
    ids = iter(f"{prefix}{i}" for i in range(1, 100))
    adapter.send = AsyncMock(side_effect=lambda *a, **k: SendResult(success=True, message_id=next(ids)))
    adapter.delete_message = AsyncMock(return_value=True)
    return runner, adapter


def _texts(adapter):
    return [c.args[1] for c in adapter.send.await_args_list]


def test_status_message_is_telegram_only_and_can_be_turned_off():
    tg = PlatformConfig(enabled=True)
    assert home_status.status_message_enabled(Platform.TELEGRAM, tg)
    assert not home_status.restart_notices_allowed(Platform.TELEGRAM, tg)
    assert not home_status.status_message_enabled(Platform.DISCORD, PlatformConfig(enabled=True))
    off = PlatformConfig(enabled=True, extra={"status_message": "false"})
    assert not home_status.status_message_enabled(Platform.TELEGRAM, off)
    assert home_status.restart_notices_allowed(Platform.TELEGRAM, off)


@pytest.mark.asyncio
async def test_new_status_deletes_the_previous_one(tmp_path, monkeypatch):
    runner, adapter = _runner(tmp_path, monkeypatch)

    await runner._post_home_status(home_status.STATUS_ONLINE)
    await runner._post_home_status(home_status.STATUS_ONLINE)  # unchanged: nothing sent
    await runner._post_home_status(home_status.STATUS_WORKING)
    await runner._post_home_status(home_status.STATUS_OFFLINE)

    assert _texts(adapter) == ["🟢 Online", "🟡 Working", "🔴 Offline"]
    assert [c.args for c in adapter.delete_message.await_args_list] == [("home-42", "m1"), ("home-42", "m2")]


@pytest.mark.asyncio
async def test_next_process_deletes_the_offline_a_restart_left(tmp_path, monkeypatch):
    runner, _adapter = _runner(tmp_path, monkeypatch)
    await runner._post_home_status_offline()
    stored = json.loads((tmp_path / "home_status_message.json").read_text())
    assert list(stored.values()) == [{"state": "offline", "message_id": "m1"}]

    runner2, adapter2 = _runner(tmp_path, monkeypatch, prefix="n")
    await runner2._post_home_status(home_status.STATUS_ONLINE)

    assert _texts(adapter2) == ["🟢 Online"]
    adapter2.delete_message.assert_awaited_once_with("home-42", "m1")


@pytest.mark.asyncio
async def test_shutdown_sends_no_restart_text_on_telegram(tmp_path, monkeypatch):
    runner, adapter = _runner(tmp_path, monkeypatch)
    runner._restart_requested = True

    await runner._post_home_status_offline()
    await runner._notify_active_sessions_of_shutdown()
    await runner._send_home_channel_startup_notifications()

    assert _texts(adapter) == ["🔴 Offline"]


@pytest.mark.asyncio
async def test_status_follows_busy_and_idle(tmp_path, monkeypatch):
    runner, _adapter = _runner(tmp_path, monkeypatch)
    assert runner._home_status_desired() == home_status.STATUS_ONLINE
    runner._running_agents["agent:main:telegram:dm:1"] = object()
    assert runner._home_status_desired() == home_status.STATUS_WORKING
