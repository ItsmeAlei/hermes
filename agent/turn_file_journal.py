"""Per-turn journal of the files Hermes' file tools changed, so a cancelled turn can be undone.

When the user presses Stop, Desktop asks the gateway to put back every file the stopped turn's
``write_file`` / ``patch`` calls changed (``session.interrupt`` ``revert_changes``). Filesystem
checkpoints (``agent/checkpoints``) are opt-in and off by default, so this journal does not depend
on them: before a file tool first touches a path in a turn it keeps that path's prior bytes (or
notes that it did not exist), and after a write lands it records the content hash Hermes left.

``revert()`` only puts a file back while it still holds exactly what Hermes wrote: a file the user
(or anything else) changed since is left alone and reported as skipped. Files the turn never
touched, and earlier turns' work, are never read or written. Changes made through the terminal
(``sed -i``, a build) are not journaled; they cannot be told apart from the user's own edits.

Never raises into the tool path: journaling is best effort and a failure only means that file
cannot be undone.
"""
from __future__ import annotations

import hashlib
import logging
import os
import tempfile
import threading
from pathlib import Path
from typing import Optional

logger = logging.getLogger(__name__)

#: Files larger than this are not copied before a write; such a change cannot be undone.
MAX_PREIMAGE_BYTES = 10 * 1024 * 1024


def _sha256(path: Path) -> Optional[str]:
    """Content hash of a regular file, ``None`` when it does not exist (or is not a file)."""
    try:
        if not path.is_file():
            return None
        digest = hashlib.sha256()
        with path.open("rb") as handle:
            for chunk in iter(lambda: handle.read(1 << 20), b""):
                digest.update(chunk)
        return digest.hexdigest()
    except OSError:
        return None


def _write_atomic(path: Path, data: bytes, mode: Optional[int]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".undo", dir=str(path.parent))
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(data)
        if mode is not None:
            os.chmod(tmp, mode)
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


class _Preimage:
    __slots__ = ("data", "mode")

    def __init__(self, data: Optional[bytes], mode: Optional[int]) -> None:
        self.data = data  # None: the file did not exist before the turn touched it
        self.mode = mode


class TurnFileJournal:
    """What one turn's file tools changed: prior content per path and the hash Hermes left."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._before: dict[str, _Preimage] = {}
        self._after: dict[str, Optional[str]] = {}
        self._uncaptured: set[str] = set()

    def reset(self) -> None:
        """Forget everything. Called at the start of every turn."""
        with self._lock:
            self._before.clear()
            self._after.clear()
            self._uncaptured.clear()

    @staticmethod
    def _key(path: Path | str) -> str:
        return os.path.normcase(os.path.realpath(os.fspath(path)))

    def capture_before(self, path: Path | str) -> None:
        """Keep ``path``'s current bytes the first time this turn is about to write it."""
        key = self._key(path)
        with self._lock:
            if key in self._before or key in self._uncaptured:
                return
            target = Path(key)
            try:
                if not os.path.lexists(target):
                    self._before[key] = _Preimage(None, None)
                    return
                if target.is_symlink() or not target.is_file():
                    self._uncaptured.add(key)
                    return
                stat = target.stat()
                if stat.st_size > MAX_PREIMAGE_BYTES:
                    self._uncaptured.add(key)
                    return
                self._before[key] = _Preimage(target.read_bytes(), stat.st_mode & 0o7777)
            except OSError as exc:
                logger.debug("turn file journal: could not keep %s: %s", key, exc)
                self._uncaptured.add(key)

    def record_write(self, path: Path | str) -> None:
        """A file tool's write to ``path`` landed: remember what Hermes left there."""
        key = self._key(path)
        digest = _sha256(Path(key))
        with self._lock:
            if key in self._before:
                self._after[key] = digest
            elif key not in self._uncaptured:
                # Landed without a prior capture (a path the result named that the call's
                # arguments did not): nothing to put back, so say so instead of guessing.
                self._uncaptured.add(key)

    def has_changes(self) -> bool:
        with self._lock:
            return bool(self._after) or bool(self._uncaptured)

    def revert(self) -> dict:
        """Put back every file this turn wrote that still holds what Hermes wrote.

        Returns ``{"restored": [...], "removed": [...], "skipped": [...], "failed": [...]}`` (absolute
        paths). ``removed``: files the turn created, deleted again. ``skipped``: changed since Hermes
        wrote them (kept as they are) or too large / not regular files to have been copied.
        The journal is cleared afterwards, so a second call does nothing.
        """
        with self._lock:
            before, after, uncaptured = dict(self._before), dict(self._after), set(self._uncaptured)
            self._before.clear()
            self._after.clear()
            self._uncaptured.clear()
        restored: list[str] = []
        removed: list[str] = []
        skipped: list[str] = sorted(uncaptured)
        failed: list[str] = []
        for key in sorted(after):
            target = Path(key)
            prior = before[key]
            if _sha256(target) != after[key]:
                skipped.append(key)  # someone changed it after Hermes did: theirs now
                continue
            try:
                if prior.data is None:
                    if os.path.lexists(target):
                        target.unlink()
                        removed.append(key)
                else:
                    _write_atomic(target, prior.data, prior.mode)
                    restored.append(key)
            except OSError as exc:
                logger.warning("turn file journal: could not undo %s: %s", key, exc)
                failed.append(key)
        return {"restored": restored, "removed": removed, "skipped": skipped, "failed": failed}


def journal_for(agent) -> Optional[TurnFileJournal]:
    """The agent's journal, created on first use."""
    if agent is None:
        return None
    journal = getattr(agent, "_turn_file_journal", None)
    if journal is None:
        journal = TurnFileJournal()
        try:
            agent._turn_file_journal = journal
        except Exception:
            return None
    return journal


def host_path_for_task(raw: str, task_id: Optional[str]) -> Optional[Path]:
    """``raw`` resolved the way file tools resolve it, or ``None`` when it does not name a file on
    this host (container, SSH or user-device backends): such files are not journaled."""
    if not raw:
        return None
    from terminal_backends.workspace_paths import _resolve_path_for_task, container_backend_for_task

    task = task_id or "default"
    if container_backend_for_task(task) is not None:
        return None
    resolved = _resolve_path_for_task(str(raw), task)
    return resolved if isinstance(resolved, Path) else None


def request_revert_on_stop(agent) -> None:
    """The user's Stop asks for the running turn's file changes to be undone when it winds down.
    Set BEFORE the hard interrupt, so the turn's finalizer sees it. Cleared at every turn start, so
    a Stop that lands after its turn already ended reaches no later turn."""
    if agent is None:
        return
    try:
        agent._revert_files_on_stop = True
    except Exception:
        logger.debug("could not mark the turn for undo", exc_info=True)


def revert_if_stopped(agent, interrupted: bool) -> Optional[dict]:
    """In the turn finalizer (every tool has returned): undo the turn's file changes when it was
    interrupted by a Stop that asked for it. ``None``: nothing asked or nothing to undo."""
    asked = getattr(agent, "_revert_files_on_stop", False) is True
    try:
        agent._revert_files_on_stop = False
    except Exception:
        pass
    if not (asked and interrupted):
        return None
    journal = getattr(agent, "_turn_file_journal", None)
    if journal is None or not journal.has_changes():
        return None
    try:
        outcome = journal.revert()
    except Exception:  # health: allow BLE001 -- an undo failure must never break turn finalization
        logger.warning("stopped turn: undoing file changes failed", exc_info=True)
        return None
    logger.info("stopped turn: undid file changes restored=%d removed=%d skipped=%d failed=%d",
                len(outcome["restored"]), len(outcome["removed"]), len(outcome["skipped"]), len(outcome["failed"]))
    return outcome
