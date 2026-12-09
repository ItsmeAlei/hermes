"""Stop undoes the stopped turn's file edits (agent/turn_file_journal.py)."""
from types import SimpleNamespace

from agent.turn_file_journal import (
    TurnFileJournal,
    request_revert_on_stop,
    revert_if_stopped,
)


def _write(journal, path, text):
    journal.capture_before(path)
    path.write_text(text)
    journal.record_write(path)


def test_revert_restores_edited_files_and_removes_created_ones(tmp_path):
    edited, created = tmp_path / "main.py", tmp_path / "new.py"
    edited.write_text("original\n")
    journal = TurnFileJournal()

    _write(journal, edited, "hermes edit 1\n")
    _write(journal, edited, "hermes edit 2\n")  # second write keeps the turn's first pre-image
    _write(journal, created, "brand new\n")

    outcome = journal.revert()

    assert edited.read_text() == "original\n"
    assert not created.exists()
    assert outcome["restored"] == [str(edited.resolve())]
    assert outcome["removed"] == [str(created.resolve())]
    assert outcome["skipped"] == [] and outcome["failed"] == []


def test_revert_keeps_files_the_user_changed_after_hermes(tmp_path):
    path = tmp_path / "notes.md"
    path.write_text("before\n")
    journal = TurnFileJournal()
    _write(journal, path, "hermes\n")
    path.write_text("the user's own edit\n")

    outcome = journal.revert()

    assert path.read_text() == "the user's own edit\n"
    assert outcome["skipped"] == [str(path.resolve())]
    assert outcome["restored"] == []


def test_untouched_files_and_failed_writes_are_left_alone(tmp_path):
    untouched, failed = tmp_path / "other.py", tmp_path / "failed.py"
    untouched.write_text("earlier turn's work\n")
    failed.write_text("same\n")
    journal = TurnFileJournal()
    journal.capture_before(failed)  # the tool was about to write, but the write never landed

    outcome = journal.revert()

    assert untouched.read_text() == "earlier turn's work\n"
    assert failed.read_text() == "same\n"
    assert outcome == {"restored": [], "removed": [], "skipped": [], "failed": []}


def test_reset_forgets_earlier_turns(tmp_path):
    path = tmp_path / "a.txt"
    path.write_text("v0\n")
    journal = TurnFileJournal()
    _write(journal, path, "v1 (earlier turn)\n")
    journal.reset()  # next turn starts

    _write(journal, path, "v2 (stopped turn)\n")
    journal.revert()

    assert path.read_text() == "v1 (earlier turn)\n"


def test_revert_if_stopped_needs_both_the_stop_request_and_an_interrupted_turn(tmp_path):
    path = tmp_path / "x.txt"
    path.write_text("old\n")

    agent = SimpleNamespace(_turn_file_journal=TurnFileJournal())
    _write(agent._turn_file_journal, path, "new\n")
    assert revert_if_stopped(agent, interrupted=True) is None  # no Stop asked for it
    assert path.read_text() == "new\n"

    request_revert_on_stop(agent)
    assert revert_if_stopped(agent, interrupted=False) is None  # the turn finished on its own
    assert path.read_text() == "new\n"
    assert agent._revert_files_on_stop is False  # consumed: cannot reach a later turn

    request_revert_on_stop(agent)
    outcome = revert_if_stopped(agent, interrupted=True)
    assert path.read_text() == "old\n"
    assert outcome["restored"] == [str(path.resolve())]
