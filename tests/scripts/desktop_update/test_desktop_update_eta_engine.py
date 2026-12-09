"""Tests for the Windows updater ETA engine and Aleiapps branding in ui.html / windows.ps1."""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parent.parent.parent.parent
WINDOWS_PS1 = REPO_ROOT / "scripts" / "desktop-update" / "windows.ps1"
UI_HTML = REPO_ROOT / "scripts" / "desktop-update" / "ui.html"


def _run_ps(script: str, tmp_path: Path) -> dict:
    powershell = shutil.which("powershell.exe")
    assert powershell, "Windows PowerShell is required for ETA engine simulation tests."
    harness = tmp_path / "eta_harness.ps1"
    harness.write_text(script, encoding="utf-8")
    proc = subprocess.run(
        [powershell, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(harness)],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=30,
        check=False,
    )
    assert proc.returncode == 0, f"PowerShell failed ({proc.returncode}):\n{proc.stdout}\n{proc.stderr}"
    lines = [ln for ln in proc.stdout.splitlines() if ln.strip()]
    return json.loads(lines[-1])


_EXTRACT_PREAMBLE = rf"""
$ErrorActionPreference = 'Stop'
$LogDir = Join-Path $PSScriptRoot 'logs'
New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
$LogPath = Join-Path $LogDir 'desktop-update-handoff.log'
$script:Ui = $null
$script:UiStage = 'Hermes will open once done.'
$script:UiStopwatch = [System.Diagnostics.Stopwatch]::StartNew()
$script:UiState = [hashtable]::Synchronized(@{{
    status = 'running'
    message = $script:UiStage
    percent = 0
    remaining = $null
    eta_text = $null
    finalizing = $false
    stage_overrun = $false
    clock = $script:UiStopwatch
    receipt = $null
    acknowledged_receipt = $null
}})

$ast = [System.Management.Automation.Language.Parser]::ParseFile('{str(WINDOWS_PS1).replace("'", "''")}', [ref]$null, [ref]$null)
$wantFuncs = @(
    'Format-UiRemainingDuration', 'Get-UiRemainingText', 'Clamp-EtaSample',
    'Record-CurrentStageDuration', 'Load-UpdateEtaCache', 'Save-UpdateEtaCache',
    'Read-UpdateStageHistory', 'Get-UiRawRemaining', 'Set-UiStageBand', 'Update-UiPercent'
)
$funcs = $ast.FindAll({{
    param($n)
    $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $wantFuncs -contains $n.Name
}}, $true)
foreach ($fn in $funcs) {{
    Invoke-Expression $fn.Extent.Text
}}

$script:UiStageBands = @{{
    'Hermes will open once done.'       = @(0, 2, 2)
    'Waiting for Hermes to close'       = @(0, 4, 3)
    'Updating code and dependencies'    = @(4, 8, 5)
    'Downloading updates'               = @(8, 30, 35)
    'Updating dependencies'             = @(30, 42, 15)
    'Building the desktop app'          = @(66, 78, 15)
    'Patching the desktop app'          = @(78, 88, 5)
    'Packaging the desktop app'         = @(78, 88, 60)
    'Restarting Hermes services'        = @(88, 97, 15)
    'Opening Hermes'                    = @(97, 99, 3)
}}
$script:UiBand = $script:UiStageBands['Hermes will open once done.']
$script:UiHistory = $null
$script:UiHistoryLoaded = $false
$script:UiEtaAt = 0.0
$script:UiEtaExact = $null
$script:UiStageOverrun = $false
$script:UiBandStartedAt = 0.0
$script:UiPercentExact = 0.0
$script:EtaCachePath = Join-Path $LogDir 'desktop-update-eta-ema.json'
$script:EtaAlpha = 0.35
$script:CurrentRunStageDurations = @{{}}
$script:ActiveStageName = $null
$script:ActiveStageStartedAt = 0.0
"""


@pytest.mark.platforms("windows")
def test_progress_is_monotonic_clamped_to_stage_band_and_never_prematurely_almost_done(tmp_path: Path) -> None:
    script = _EXTRACT_PREAMBLE + r"""
$script:UiHistoryLoaded = $true
$script:UiHistory = $null

$stages = @(
    'Downloading updates',
    'Updating dependencies',
    'Building the desktop app',
    'Packaging the desktop app',
    'Restarting Hermes services',
    'Opening Hermes'
)
$samples = @()
foreach ($stage in $stages) {
    $script:UiStage = $stage
    Set-UiStageBand $stage
    if ($stage -ceq 'Packaging the desktop app') {
        # Simulate a slow packaging stage that overruns its 60s typical estimate.
        $script:UiBandStartedAt = $script:UiStopwatch.Elapsed.TotalSeconds - 120.0
        Update-UiPercent
    }
    if ($stage -ceq 'Opening Hermes') {
        # Advance 3s in finalization so the smoothed ETA settles <= 10s.
        $script:UiEtaAt = $script:UiStopwatch.Elapsed.TotalSeconds - 3.0
        for ($tick = 0; $tick -lt 4; $tick++) {
            $script:UiEtaAt -= 0.5
            Update-UiPercent
        }
    }
    $samples += [pscustomobject]@{
        stage = $stage
        percent = $script:UiState.percent
        remaining = $script:UiState.remaining
        eta_text = $script:UiState.eta_text
        finalizing = $script:UiState.finalizing
        overrun = $script:UiState.stage_overrun
    }
}
@{ samples = $samples } | ConvertTo-Json -Depth 4 -Compress
"""
    res = _run_ps(script, tmp_path)
    samples = res["samples"]

    # Strictly monotonic progress
    percents = [s["percent"] for s in samples]
    assert percents == sorted(percents)

    pack = next(s for s in samples if s["stage"] == "Packaging the desktop app")
    assert 78 <= pack["percent"] <= 88, f"Packaging jumped outside band: {pack}"
    assert pack["eta_text"] != "Almost done", f"Packaging must never show Almost done: {pack}"
    assert pack["overrun"] is True
    assert pack["finalizing"] is False

    restart = next(s for s in samples if s["stage"] == "Restarting Hermes services")
    assert 88 <= restart["percent"] <= 97, f"Restart jumped outside band: {restart}"
    assert restart["eta_text"] != "Almost done", f"Restart must not show Almost done prematurely: {restart}"

    opening = next(s for s in samples if s["stage"] == "Opening Hermes")
    assert opening["finalizing"] is True
    assert opening["eta_text"] == "Almost done"


@pytest.mark.platforms("windows")
def test_ema_persistence_and_outlier_clamping(tmp_path: Path) -> None:
    script = _EXTRACT_PREAMBLE + r"""
# Seed a prior cache with normal 60s packaging, then feed an extreme 6000s (100x) spike.
$seed = @{
    schema = 1
    stages = @{ 'Packaging the desktop app' = 60.0; 'Restarting Hermes services' = 15.0 }
    presence = @{ 'Packaging the desktop app' = 1.0; 'Restarting Hermes services' = 1.0 }
} | ConvertTo-Json -Compress
[System.IO.File]::WriteAllText($script:EtaCachePath, $seed, (New-Object System.Text.UTF8Encoding $false))

$script:CurrentRunStageDurations['Packaging the desktop app'] = 6000.0
$script:CurrentRunStageDurations['Restarting Hermes services'] = 1.0
Save-UpdateEtaCache

$loaded = Load-UpdateEtaCache
@{
    pack = [double]$loaded.MeanPresent['Packaging the desktop app']
    restart = [double]$loaded.MeanPresent['Restarting Hermes services']
} | ConvertTo-Json -Compress
"""
    res = _run_ps(script, tmp_path)
    # 6000s spike clamped at 3x prior (180s) -> 0.65 * 60 + 0.35 * 180 = 102.0s
    assert 100.0 <= res["pack"] <= 104.0, res
    # 1s outlier clamped at 0.25x prior (3.75s) -> 0.65 * 15 + 0.35 * 3.75 = 11.0625s
    assert 10.5 <= res["restart"] <= 11.5, res


def test_ui_html_has_transparent_inline_aleiapps_svg_and_attribution() -> None:
    html = UI_HTML.read_text(encoding="utf-8")
    assert 'id="aleiapps-logo"' in html
    assert "<svg" in html
    assert "Developed by Aleiapps LLC" in html
    assert "#1e1e1e" in html.lower()
    # Must be an inline transparent SVG, never an external raster PNG/box
    assert not re.search(r"<img\b", html, re.IGNORECASE)
    assert ".png" not in html.lower()
