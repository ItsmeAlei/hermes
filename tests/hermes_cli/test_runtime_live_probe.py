"""``probe_runtime_live``: the composer's "is the picked model actually answering" check."""

import io
from urllib.error import HTTPError, URLError

import pytest

from hermes_cli import runtime_readiness as rr


class _Resp:
    def __init__(self, status=200):
        self.status = status

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


@pytest.fixture
def opened(monkeypatch):
    calls = []

    def install(outcome):
        def fake(req, *, timeout):
            calls.append(req)
            if isinstance(outcome, BaseException):
                raise outcome
            return _Resp(outcome)

        monkeypatch.setattr('hermes_cli.urllib_security.open_credentialed_url', fake)
        return calls

    return install


def _http(code):
    return HTTPError('https://api.example/v1/models', code, 'x', {}, io.BytesIO(b''))


RUNTIME = {'provider': 'inferhub', 'base_url': 'https://api.example/v1', 'api_key': 'sk-live-123',
           'api_mode': 'chat_completions'}


def test_answering_provider_is_live(opened):
    calls = opened(200)
    assert rr.probe_runtime_live(RUNTIME) == (True, '')
    assert calls[0].full_url == 'https://api.example/v1/models'
    assert calls[0].get_header('Authorization') == 'Bearer sk-live-123'


@pytest.mark.parametrize('code', [401, 403])
def test_rejected_key_fails(opened, code):
    opened(_http(code))
    ok, why = rr.probe_runtime_live(RUNTIME)
    assert ok is False and 'rejected' in why


def test_unreachable_and_server_errors_fail(opened):
    opened(URLError('connection refused'))
    assert rr.probe_runtime_live(RUNTIME)[0] is False
    opened(_http(503))
    assert rr.probe_runtime_live(RUNTIME)[0] is False


def test_endpoint_without_models_list_still_counts_as_answering(opened):
    opened(_http(404))
    assert rr.probe_runtime_live(RUNTIME) == (True, '')


def test_anthropic_uses_its_models_endpoint_and_header(opened):
    calls = opened(200)
    rr.probe_runtime_live({**RUNTIME, 'base_url': 'https://api.anthropic.com', 'api_mode': 'anthropic_messages'})
    assert calls[0].full_url == 'https://api.anthropic.com/v1/models'
    assert calls[0].get_header('X-api-key') == 'sk-live-123'


@pytest.mark.parametrize('runtime', [
    {**RUNTIME, 'base_url': ''},
    {**RUNTIME, 'command': ['claude']},
    {**RUNTIME, 'api_key': lambda: 'tok'},
    {**RUNTIME, 'api_key': 'sk-ant-oat01-abc'},
    {**RUNTIME, 'api_mode': 'codex_app_server'},
])
def test_unprobeable_routes_are_not_judged(opened, runtime):
    calls = opened(200)
    assert rr.probe_runtime_live(runtime) == (None, '')
    assert calls == []


def test_check_runtime_readiness_live_reports_the_probe(monkeypatch, opened):
    opened(_http(401))
    monkeypatch.setattr('hermes_cli.runtime_provider.resolve_runtime_provider', lambda **_: dict(RUNTIME))
    monkeypatch.setattr('hermes_cli.main._has_any_provider_configured', lambda **_: True)
    monkeypatch.setattr('hermes_cli.config.load_config', lambda: {'model': {'default': 'm', 'provider': 'inferhub'}})
    monkeypatch.setattr(rr, 'runtime_has_credentials', lambda runtime: True)
    out = rr.check_runtime_readiness('inferhub', live=True)
    assert out['ok'] is False and out['live'] is True and 'rejected' in out['error']
    # Without ``live`` nothing is sent and the credential verdict stands.
    assert rr.check_runtime_readiness('inferhub')['ok'] is True
