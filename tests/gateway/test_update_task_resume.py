"""An update pauses running turns and the restarted gateway resumes them (updates.pause_running_tasks).

A person's turn lost across an owner restart normally comes back ``unknown`` and pauses the chat until
they discard or resend it. When the stop was an update's ``resume_tasks`` pause, the gateway left a
record in its home, and the next owner re-queues the turn as a hidden continuation instead.
Real ``SessionStore`` SQLite, two real owner epochs (same harness as GW-10; the re-queue is
platform-agnostic, a Desktop chat takes the same path).
"""
import json
import time

import pytest

from gateway import update_task_resume
from gateway.session_authority import LiveSession, initialize_session_authority
from gateway.session_contract import SessionRef, Submission
from gateway.session_controls import AuthorityConnection
from gateway.config import Platform
from gateway.session import SessionSource
from tests.fixtures.storage_seed import seed_session
from tests.gateway.test_unknown_automation_settles import Peer, _runner, _statuses
from tests.waiting import async_wait_until


async def _paused_turn_then_restart(tmp_path, monkeypatch, executed, *, record=True, record_age=0.0,
                                    head_text='HEAD', settled=False):
    store, runner = _runner(tmp_path, monkeypatch, executed)
    db = store.persistence
    source = SessionSource(platform=Platform.TELEGRAM, chat_id='upd')
    seed_session(db, 's', 'telegram')
    first = await initialize_session_authority(runner, profile_id='p', instance_id='owner-1')
    first.sessions['s'] = LiveSession(source, 's')
    ref = SessionRef('p', 's')
    actor = AuthorityConnection(first, Peer(), {'user_id': 'human'}).actor
    first._schedule = lambda ref: None
    head = await first.submit(actor, Submission('head', ref, {'text': head_text}, 'queue'))
    claimed = db.admissions.claim(epoch=first.epoch, session_id='s')
    assert claimed.admission_id == head.admission_id
    if record:  # what the pause-for-update handler writes before it stops live work
        assert update_task_resume.write_records([db.scope.profile_dir]) == 1
        if settled:
            # The graceful path: the stop interrupted the turn, settlement recorded it, it is terminal.
            from gateway.session_authority import admission_row
            row = admission_row(db.admissions.get(admission_id=head.admission_id))
            assert update_task_resume.note_interrupted(db.scope.profile_dir, row)
            db.admissions.settle(epoch=first.epoch, admission_id=head.admission_id,
                                 generation=claimed.generation, outcome='interrupted')
        if record_age:
            path = update_task_resume.record_path(db.scope.profile_dir)
            path.write_text(json.dumps({'written_at': time.time() - record_age}))
    second = await initialize_session_authority(runner, profile_id='p', instance_id='owner-2')
    second.sessions['s'] = LiveSession(source, 's')
    return store, second, head.admission_id


async def _drain(authority):
    authority._schedule(SessionRef('p', 's'))
    live = authority.sessions['s']
    await async_wait_until(lambda: live.task is not None and live.task.done(), what='drain finished')


@pytest.mark.asyncio
async def test_update_paused_turn_resumes_after_restart(tmp_path, monkeypatch):
    executed = []
    store, authority, head_id = await _paused_turn_then_restart(tmp_path, monkeypatch, executed)
    try:
        db = authority.persistence
        statuses = _statuses(db)
        assert statuses[head_id][0] == 'terminal'  # resolved, not left `unknown` behind a paused FIFO
        continuation = [r for r in db.admissions.list(session_id='s', pending_only=False)
                        if r.request_id == f'update-resume:{head_id}']
        assert len(continuation) == 1
        assert continuation[0].payload['display_v1'] == {'kind': 'hidden'}
        await _drain(authority)
        assert len(executed) == 1
        assert executed[0].startswith(update_task_resume.RESUME_NOTE_PREFIX)
        assert executed[0].endswith('HEAD')
        assert _statuses(db)[continuation[0].admission_id] == ('terminal', 'completed')
        # Consumed: a later restart never replays it.
        assert not update_task_resume.record_path(db.scope.profile_dir).exists()
    finally:
        store.close_all_db_handles()


@pytest.mark.asyncio
async def test_a_turn_the_update_stop_settled_resumes_after_restart(tmp_path, monkeypatch):
    executed = []
    store, authority, head_id = await _paused_turn_then_restart(tmp_path, monkeypatch, executed, settled=True)
    try:
        db = authority.persistence
        assert _statuses(db)[head_id] == ('terminal', 'interrupted')
        await _drain(authority)
        assert len(executed) == 1
        assert executed[0].startswith(update_task_resume.RESUME_NOTE_PREFIX) and executed[0].endswith('HEAD')
    finally:
        store.close_all_db_handles()


def test_settlement_records_only_while_an_update_pause_is_recorded(tmp_path):
    row = {'admission_id': 'a1', 'target_session_id': 's', 'principal_id': 'human', 'payload': {'text': 'hi'}}
    assert not update_task_resume.note_interrupted(tmp_path, row)  # no update pause: nothing written
    assert not update_task_resume.record_path(tmp_path).exists()
    update_task_resume.write_records([tmp_path])
    assert update_task_resume.note_interrupted(tmp_path, row)
    assert update_task_resume.note_interrupted(tmp_path, row)  # idempotent
    automation = {**row, 'admission_id': 'a2', 'principal_id': 'automation:x'}
    assert not update_task_resume.note_interrupted(tmp_path, automation)
    record = update_task_resume.consume_record(tmp_path)
    assert [t['admission_id'] for t in record['turns']] == ['a1']
    update_task_resume.write_records([tmp_path])
    update_task_resume.discard_records([tmp_path])
    assert update_task_resume.consume_record(tmp_path) is None


@pytest.mark.asyncio
async def test_without_an_update_record_a_lost_turn_still_pauses(tmp_path, monkeypatch):
    executed = []
    store, authority, head_id = await _paused_turn_then_restart(tmp_path, monkeypatch, executed, record=False)
    try:
        assert _statuses(authority.persistence)[head_id] == ('unknown', None)
        await _drain(authority)
        assert executed == []
    finally:
        store.close_all_db_handles()


@pytest.mark.asyncio
async def test_a_stale_update_record_is_dropped_and_the_turn_pauses(tmp_path, monkeypatch):
    executed = []
    store, authority, head_id = await _paused_turn_then_restart(
        tmp_path, monkeypatch, executed, record_age=update_task_resume.MAX_AGE_SECS + 60)
    try:
        db = authority.persistence
        assert _statuses(db)[head_id] == ('unknown', None)
        assert not update_task_resume.record_path(db.scope.profile_dir).exists()
    finally:
        store.close_all_db_handles()


@pytest.mark.asyncio
async def test_a_continuation_lost_to_a_second_update_is_left_for_the_person(tmp_path, monkeypatch):
    executed = []
    store, authority, head_id = await _paused_turn_then_restart(
        tmp_path, monkeypatch, executed, head_text=update_task_resume.resume_note('HEAD'))
    try:
        assert _statuses(authority.persistence)[head_id] == ('unknown', None)
    finally:
        store.close_all_db_handles()


def test_pause_request_carries_resume_tasks(monkeypatch, tmp_path):
    from gateway import control_socket
    sent = []
    monkeypatch.setattr(control_socket, 'query_gateway_control',
                        lambda home, verb, params=None, timeout=None: sent.append((verb, params)) or {})
    control_socket.pause_gateway_for_update(tmp_path, resume_tasks=True)
    control_socket.pause_gateway_for_update(tmp_path)
    assert sent == [('pause-for-update', {'resume_tasks': True}), ('pause-for-update', None)]


@pytest.mark.pause_running_tasks
def test_pause_running_tasks_defaults_on_and_can_be_turned_off():
    from hermes_cli.update_source import pause_running_tasks
    assert pause_running_tasks({}) is True
    assert pause_running_tasks({'updates': {'pause_running_tasks': False}}) is False
    assert pause_running_tasks({'updates': {'pause_running_tasks': 'off'}}) is False


def test_only_an_update_stop_marks_the_interrupted_turn_paused(tmp_path, monkeypatch):
    from types import SimpleNamespace
    from gateway import session_settlement_recovery as ssr
    from gateway.run import _INTERRUPT_REASON_GATEWAY_RESTART
    monkeypatch.setattr(ssr, 'authority_persistence',
                        lambda authority: SimpleNamespace(scope=SimpleNamespace(profile_dir=tmp_path)))
    update_task_resume.write_records([tmp_path])
    row = {'admission_id': 'a1', 'target_session_id': 's', 'principal_id': 'human', 'payload': {'text': 'hi'}}
    restart = {'result': {'interrupt_message': _INTERRUPT_REASON_GATEWAY_RESTART}}
    plain = SimpleNamespace(runner=SimpleNamespace())
    updating = SimpleNamespace(runner=SimpleNamespace(_update_resume_tasks=True))
    assert not ssr._note_update_pause(plain, row, 'interrupted', restart)  # an ordinary restart
    assert not ssr._note_update_pause(updating, row, 'interrupted', {'result': {'interrupt_message': 'user stop'}})
    assert not ssr._note_update_pause(updating, row, 'completed', restart)
    assert ssr._note_update_pause(updating, row, 'interrupted', restart)
