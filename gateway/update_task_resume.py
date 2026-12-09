"""Pause running turns for an update, then resume them automatically when the gateway is back.

``hermes update`` asks each gateway to restart through ``pause-for-update``. By default that waits
for the gateway to go idle, so an update can sit behind a long turn; ``--force`` stopped the turn at
once, and a person's lost turn came back ``unknown``, pausing its chat until they discarded or resent
it. With ``updates.pause_running_tasks`` (default on) the updater sends ``resume_tasks``: the gateway
writes this record in every profile home it serves, then stops live work at once (the force path).
The stop is the gateway-shutdown interrupt, never a person's Stop, so the Stop-undo journal
(``revert_changes``) is not asked and no file edit is reverted.

A person's turn the stop interrupts settles ``interrupted`` as on any restart; settlement adds it to
the record (``note_interrupted``) and its viewers are told it will resume instead of "send it again".
A turn the stop could not settle (the process was killed) comes back ``unknown`` at the next boot.

At the next boot, right after ``admissions.recover`` fenced the lost turns ``unknown`` and the
unattended ones settled, ``resume_paused_turns`` consumes the record (once, and only while fresh)
and gives each paused turn a hidden continuation admission for the same principal, carrying the
original request. An ``unknown`` row is first resolved through the same fenced resolution a
Discard uses. The FIFO then runs it like any queued prompt, so it streams to
whichever window has the chat open. Messaging chats already resume through ``resume_pending``
(marked by the shutdown), background delegations through ``delegation.auto_resume``.
"""
from __future__ import annotations

import json
import logging
import os
import threading
import time
from pathlib import Path
from typing import Any, Iterable

logger = logging.getLogger(__name__)

RECORD_NAME = "update_task_resume.json"
# An update (pull, deps, desktop patch) takes minutes; a record older than this belongs to an update
# that never came back up in time, and replaying stale work hours later would surprise the user.
MAX_AGE_SECS = 60 * 60
RESUME_NOTE_PREFIX = "[Hermes update"
UPDATE_PAUSE_NOTICE = ("Paused for a Hermes update: this turn will resume automatically once Hermes "
                       "restarts.")

_lock = threading.Lock()


def record_path(home: Path | str) -> Path:
    return Path(home) / RECORD_NAME


def write_records(homes: Iterable[Path | str]) -> int:
    """Write the pause record into each home; returns how many were written (best-effort)."""
    from utils import atomic_json_write
    written = 0
    payload = {"written_at": time.time(), "pid": os.getpid()}
    for home in dict.fromkeys(str(h) for h in homes):
        try:
            atomic_json_write(record_path(home), payload, indent=None, separators=(",", ":"))
            written += 1
        except Exception as exc:
            logger.warning("Could not record the update task pause in %s: %s", home, exc)
    return written


def discard_records(homes: Iterable[Path | str]) -> None:
    """Drop the pause records (an update pause cancelled before the stop began)."""
    with _lock:
        for home in dict.fromkeys(str(h) for h in homes):
            try:
                record_path(home).unlink(missing_ok=True)
            except OSError as exc:
                logger.warning("Could not drop the update task pause record in %s: %s", home, exc)


def _read(path: Path) -> dict | None:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return None
    except (OSError, ValueError) as exc:
        logger.debug("Update task pause record unreadable at %s: %s", path, exc)
        return None
    return data if isinstance(data, dict) else None


def note_interrupted(home: Path | str, row: dict) -> bool:
    """Add a person's turn the update stop just settled ``interrupted`` to *home*'s pause record.
    False (nothing written) when no update pause is recorded there or the row has no text."""
    from gateway.session_unattended_unknown import is_unattended
    payload = row.get("payload") or {}
    if is_unattended(row) or not isinstance(payload.get("text"), str):
        return False
    from utils import atomic_json_write
    path = record_path(home)
    with _lock:
        data = _read(path)
        if data is None:
            return False
        turns = [t for t in data.get("turns") or [] if isinstance(t, dict)]
        if not any(t.get("admission_id") == row["admission_id"] for t in turns):
            turns.append({"admission_id": row["admission_id"], "session_id": row["target_session_id"],
                          "principal_id": row["principal_id"], "payload": dict(payload)})
        data["turns"] = turns
        try:
            atomic_json_write(path, data, indent=None, separators=(",", ":"))
        except Exception as exc:
            logger.warning("Could not record paused turn %s: %s", row["admission_id"], exc)
            return False
    return True


def consume_record(home: Path | str, *, now: float | None = None) -> dict | None:
    """*home*'s pause record when it is fresh, else None. The record is removed either way, so a
    later restart (or a crash loop) never replays the same work twice."""
    path = record_path(home)
    with _lock:
        data = _read(path)
        if data is None and not path.exists():
            return None
        try:
            path.unlink()
        except OSError as exc:
            # Unremovable means it could replay on every boot: refuse to act on it.
            logger.warning("Update task pause record at %s could not be removed: %s", path, exc)
            return None
    try:
        written_at = float((data or {}).get("written_at") or 0)
    except (ValueError, TypeError):
        return None
    age = (time.time() if now is None else now) - written_at
    return data if 0 <= age <= MAX_AGE_SECS else None


def resume_note(text: str) -> str:
    return (f"{RESUME_NOTE_PREFIX} — Hermes paused this turn to install an update and has restarted. Some of the "
            "work may already be complete; check the current state before redoing anything, then finish the task. "
            f"The paused request was:]\n\n{text}")


def _continuation_payload(payload: dict, *, media_released: bool = False) -> dict | None:
    payload = dict(payload or {})
    text = payload.get("text")
    if not isinstance(text, str):
        return None
    if text.startswith(RESUME_NOTE_PREFIX):
        return None  # a continuation lost to a second update: a person decides, never a loop
    payload["text"] = resume_note(text)
    display = dict(payload.get("display_v1") or {})
    display["kind"] = "hidden"  # the person's own message is already shown; the note is machine text
    payload["display_v1"] = display
    if media_released:
        payload.pop("attachments_v1", None)  # a settled turn released its media; the transcript keeps it
    return payload


def _requeue(store: Any, epoch: int, admission_id: str, principal_id: str, session_id: str, payload: dict) -> bool:
    try:
        store.admissions.admit(epoch=epoch, principal_id=principal_id, session_id=session_id,
                               request_id=f"update-resume:{admission_id}", payload=payload)
    except Exception:
        logger.exception("Paused turn %s could not be re-queued after the update", admission_id)
        return False
    logger.info("Paused turn %s on session %s re-queued after the update", admission_id, session_id)
    return True


def resume_paused_turns(store: Any, epoch: int, *, now: float | None = None) -> int:
    """Boot recovery (synchronous, off the owner loop, before any FIFO is scheduled): when the last
    owner stopped for an update, re-queue every person's paused turn as a continuation. Returns the
    number re-queued."""
    from gateway.session_authority import admission_row
    from gateway.session_unattended_unknown import is_unattended
    from persistence.core.errors import AuthorityRefusal

    record = consume_record(store.scope.profile_dir, now=now)
    if record is None:
        return 0
    resumed = 0
    # Turns the stop settled ``interrupted`` (recorded at settlement).
    for turn in record.get("turns") or []:
        if not isinstance(turn, dict) or not all(isinstance(turn.get(k), str)
                                                 for k in ("admission_id", "session_id", "principal_id")):
            continue
        payload = _continuation_payload(turn.get("payload") or {}, media_released=True)
        if payload is not None and _requeue(store, epoch, turn["admission_id"], turn["principal_id"],
                                            turn["session_id"], payload):
            resumed += 1
    # Turns the stop never settled (the process was killed): fenced ``unknown`` by recovery.
    for row in map(admission_row, store.admissions.list_unknown()):
        if row["status"] != "unknown" or is_unattended(row):
            continue
        payload = _continuation_payload(row.get("payload") or {})
        if payload is None:
            continue
        try:
            store.admissions.resolve_unknown(epoch=epoch, admission_id=row["admission_id"],
                                             generation=row["generation"])
        except AuthorityRefusal as exc:
            logger.warning("Paused turn %s left for the user: %s", row["admission_id"], exc.reason)
            continue
        if _requeue(store, epoch, row["admission_id"], row["principal_id"], row["target_session_id"], payload):
            resumed += 1
    return resumed
