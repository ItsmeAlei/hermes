"""One live status message per Telegram home channel: Online, Offline or Working.

Also a separate "✅ Done: <chat>" message when a desktop/TUI task finishes (``telegram.task_notifications:
false`` turns it off). That one stays in the chat and pings; the status line is posted silently.

Replaces the "♻️ Gateway online", "⚠️ Hermes is restarting" and "♻ Gateway restarted" notices on
Telegram (on by default; ``telegram.status_message: false`` brings the old notices back). Each new
status is posted first and the previous status message is deleted after it, so the chat holds one
current status. Message ids live in ``<HERMES_HOME>/home_status_message.json`` so the next process
can delete the last one a previous process posted (the "Offline" a restart left behind).
"""

from __future__ import annotations

import asyncio
import json
import logging
from typing import Any, Optional

from gateway.config import Platform

logger = logging.getLogger("gateway.run")

STATUS_ONLINE = "online"
STATUS_OFFLINE = "offline"
STATUS_WORKING = "working"

STATUS_TEXT = {
    STATUS_ONLINE: "🟢 Online",
    STATUS_OFFLINE: "🔴 Offline",
    STATUS_WORKING: "🟡 Working",
}

# How often the busy/idle state is sampled; also the debounce for a turn that starts and ends quickly.
STATUS_POLL_SECONDS = 3.0
# Shutdown must never wait long on Telegram for its "Offline".
OFFLINE_SEND_TIMEOUT_SECONDS = 5.0

# Shipped default for Telegram's ``status_message`` (tests of the old notices patch it off).
STATUS_MESSAGE_DEFAULT = True
TASK_NOTIFICATIONS_DEFAULT = True

_TRUE = {"1", "true", "yes", "on"}
_FALSE = {"0", "false", "no", "off"}


def status_message_enabled(platform: Any, platform_cfg: Any) -> bool:
    """True when ``platform`` shows the single status message instead of lifecycle notices.

    Telegram only, on unless its config sets ``status_message: false``."""
    if platform_cfg is None or platform != Platform.TELEGRAM:
        return False
    return _extra_flag(platform_cfg, "status_message", STATUS_MESSAGE_DEFAULT)


def _extra_flag(platform_cfg: Any, key: str, default: bool) -> bool:
    raw = (getattr(platform_cfg, "extra", None) or {}).get(key, default)
    if isinstance(raw, str):
        lowered = raw.strip().lower()
        if lowered in _FALSE:
            return False
        return lowered in _TRUE or not lowered
    return bool(raw)


def task_notifications_enabled(platform: Any, platform_cfg: Any) -> bool:
    """Telegram "Done: <chat>" messages for finished desktop tasks; on unless ``task_notifications: false``."""
    if platform_cfg is None or platform != Platform.TELEGRAM:
        return False
    return _extra_flag(platform_cfg, "task_notifications", TASK_NOTIFICATIONS_DEFAULT)


TASK_DONE_TEXT = {"complete": "✅ Done: {title}", "error": "⚠️ Failed: {title}"}
UNTITLED_CHAT = "Untitled chat"


def notify_task_finished(title: Any, status: Any) -> None:
    """Thread-safe: ask the running gateway to send "Done/Failed: <title>" to Telegram home chats.

    No-op outside a gateway process, for stopped turns, and while the gateway shuts down."""
    if status not in TASK_DONE_TEXT:
        return
    try:
        from gateway.run import _gateway_runner_ref
        runner = _gateway_runner_ref()
        loop = getattr(runner, "_gateway_loop", None)
        if runner is None or loop is None or loop.is_closed():
            return
        text = TASK_DONE_TEXT[status].format(title=str(title or "").strip() or UNTITLED_CHAT)
        coro = runner._send_task_done_message(text)
        try:
            running = asyncio.get_running_loop()
        except RuntimeError:
            running = None
        if running is loop:
            runner._retain_background_task(loop.create_task(coro))
        else:
            asyncio.run_coroutine_threadsafe(coro, loop)
    except Exception:
        logger.debug("Task-done Telegram message not scheduled", exc_info=True)


def restart_notices_allowed(platform: Any, platform_cfg: Any) -> bool:
    """The old restart/shutdown/online text notices: off where the status message replaces them."""
    if platform_cfg is None:
        return True
    return bool(platform_cfg.gateway_restart_notification) and not status_message_enabled(platform, platform_cfg)


def _store_path():
    from hermes_constants import get_hermes_home
    return get_hermes_home() / "home_status_message.json"


def _load_store() -> dict[str, dict[str, Any]]:
    try:
        data = json.loads(_store_path().read_text(encoding="utf-8-sig"))
    except FileNotFoundError:
        return {}
    except Exception:
        logger.debug("Home status message store unreadable; starting fresh", exc_info=True)
        return {}
    return data if isinstance(data, dict) else {}


def _save_store(data: dict[str, dict[str, Any]]) -> None:
    from utils import atomic_json_write
    try:
        atomic_json_write(_store_path(), data, indent=None)
    except Exception:
        logger.debug("Home status message store not written", exc_info=True)


def _target_id(profile: Optional[str], platform: Platform, chat_id: Any, thread_id: Any) -> str:
    return "|".join((profile or "", platform.value, str(chat_id), str(thread_id or "")))


class GatewayHomeStatusMixin:
    """Posts the home-channel status and keeps it in step with the gateway's busy/idle state."""

    _home_status_lock: Optional[asyncio.Lock] = None
    _home_status_task: Optional[asyncio.Task] = None
    _home_status_stopped: bool = False

    def _home_status_targets(self):
        for profile, platform, platform_cfg, home, transport in self._served_home_channel_transports():
            if status_message_enabled(platform, platform_cfg):
                yield profile, platform, home, transport

    async def _send_home_status(self, platform, home, transport, text: str, *, notify: bool = False) -> Optional[str]:
        """Send one status line; the new message id, or None when it did not go out.
        ``notify`` makes it ping (Telegram's "important" mode otherwise sends lifecycle lines silently)."""
        from gateway.platforms.base import _mark_notify_metadata
        from gateway.run import _non_conversational_metadata
        from gateway.run_shutdown import _send_error, _send_failed
        try:
            metadata = self._thread_metadata_for_target(
                platform, home.chat_id, home.thread_id, adapter=transport.adapter)
            if transport.is_relay:
                metadata = dict(metadata or {})
                if home.user_id:
                    metadata["user_id"] = home.user_id
                if home.scope_id:
                    metadata["scope_id"] = home.scope_id
            send_metadata = _non_conversational_metadata(metadata, platform=platform)
            if notify:
                send_metadata = _mark_notify_metadata(send_metadata)
            if send_metadata is not None or transport.is_relay:
                result = await transport.send(platform, str(home.chat_id), text, metadata=send_metadata)
            else:
                result = await transport.adapter.send(str(home.chat_id), text)
        except Exception as exc:
            logger.warning("Home status message failed for %s:%s: %s", platform.value, home.chat_id, exc)
            return None
        if _send_failed(result):
            logger.warning("Home status message failed for %s:%s: %s",
                           platform.value, home.chat_id, _send_error(result))
            return None
        message_id = getattr(result, "message_id", None)
        return str(message_id) if message_id is not None else ""

    async def _post_home_status(self, state: str) -> None:
        """Post ``state`` to every status-message home channel, then delete the status it replaces.

        A chat already showing ``state`` is left alone, so repeated calls cost nothing."""
        if self._home_status_lock is None:
            self._home_status_lock = asyncio.Lock()
        async with self._home_status_lock:
            store = _load_store()
            changed = False
            seen_chats: set[str] = set()
            for profile, platform, home, transport in list(self._home_status_targets()):
                # Several served profiles can share one chat: one status line per chat.
                chat_key = _target_id(None, platform, home.chat_id, home.thread_id)
                if chat_key in seen_chats:
                    continue
                seen_chats.add(chat_key)
                key = _target_id(profile, platform, home.chat_id, home.thread_id)
                previous = store.get(key) or {}
                if previous.get("state") == state and previous.get("message_id"):
                    continue
                message_id = await self._send_home_status(platform, home, transport, STATUS_TEXT[state])
                if message_id is None:
                    continue
                old_id = previous.get("message_id")
                store[key] = {"state": state, "message_id": message_id}
                changed = True
                if old_id and old_id != message_id:
                    try:
                        await transport.adapter.delete_message(str(home.chat_id), str(old_id))
                    except Exception:
                        logger.debug("Old home status message %s not deleted", old_id, exc_info=True)
            if changed:
                _save_store(store)

    def _home_status_desired(self) -> str:
        try:
            busy = bool(self._snapshot_running_agents())
        except Exception:
            busy = False
        return STATUS_WORKING if busy else STATUS_ONLINE

    async def _home_status_loop(self) -> None:
        last: Optional[str] = None
        while not self._home_status_stopped:
            if not (getattr(self, "_draining", False) or getattr(self, "_restart_requested", False)):
                desired = self._home_status_desired()
                if desired != last:
                    try:
                        await self._post_home_status(desired)
                        last = desired
                    except Exception:
                        logger.debug("Home status update failed", exc_info=True)
            await asyncio.sleep(STATUS_POLL_SECONDS)

    def _start_home_status_loop(self) -> None:
        """Post "Online" and follow busy/idle as "Working"/"Online" until shutdown."""
        if self._home_status_task is not None and not self._home_status_task.done():
            return
        self._home_status_stopped = False
        task = asyncio.create_task(self._home_status_loop(), name="home-status-message")
        self._home_status_task = task
        self._retain_background_task(task)

    async def _post_home_status_offline(self) -> None:
        """Stop following busy/idle and post "Offline". Bounded: shutdown never waits on it long."""
        self._home_status_stopped = True
        task = self._home_status_task
        if task is not None and not task.done():
            task.cancel()
        try:
            await asyncio.wait_for(self._post_home_status(STATUS_OFFLINE), OFFLINE_SEND_TIMEOUT_SECONDS)
        except Exception:
            logger.debug("Home status Offline not posted", exc_info=True)

    async def _send_task_done_message(self, text: str) -> None:
        """One "Done/Failed: <chat>" line per Telegram home chat; kept in the chat, never replaced."""
        if getattr(self, "_draining", False) or self._home_status_stopped:
            return
        seen_chats: set[str] = set()
        for _profile, platform, platform_cfg, home, transport in list(self._served_home_channel_transports()):
            if not task_notifications_enabled(platform, platform_cfg):
                continue
            chat_key = _target_id(None, platform, home.chat_id, home.thread_id)
            if chat_key in seen_chats:
                continue
            seen_chats.add(chat_key)
            await self._send_home_status(platform, home, transport, text, notify=True)
