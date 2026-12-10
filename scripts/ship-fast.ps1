<#
.SYNOPSIS
Single-pass verification and ship helper for Hermes (token- & speed-optimized).
Runs oxlint --fix FIRST, then targeted tests, typecheck, quiet build, and optional
system-git commit + push + reset back to install-stamp.json.
#>
[CmdletBinding()]
param(
  [string[]]$LintFiles = @(),
  [string[]]$VitestTests = @(),
  [string[]]$PytestTests = @(),
  [switch]$TypecheckElectron,
  [switch]$Build,
  [string[]]$StageFiles = @(),
  [string]$CommitMessage = '',
  [string]$Branch = 'claude/badge-version',
  [switch]$ResetToStamp
)

function Split-List([string[]]$Items) {
  $out = @()
  foreach ($item in $Items) {
    if ($null -eq $item) { continue }
    foreach ($part in ($item -split ',')) {
      $trimmed = $part.Trim()
      if ($trimmed) { $out += $trimmed }
    }
  }
  return ,$out
}

$LintFiles = Split-List $LintFiles
$VitestTests = Split-List $VitestTests
$PytestTests = Split-List $PytestTests
$StageFiles = Split-List $StageFiles

$ErrorActionPreference = 'Stop'
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$DesktopDir = Join-Path $RepoRoot 'apps\desktop'
$OrigPath = $env:PATH
$NeedEnv = ($LintFiles.Count -gt 0) -or ($VitestTests.Count -gt 0) -or ($PytestTests.Count -gt 0) -or $TypecheckElectron -or $Build

function Load-HermesEnv {
  $toolsRoot = 'C:\Users\al\AppData\Local\hermes\tools'
  $pyDir = Get-ChildItem $toolsRoot -Directory -Filter 'python-*' -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $pyDir) {
    throw "Managed Python runtime not found under $toolsRoot"
  }
  $pyExe = Join-Path $pyDir.FullName 'python.exe'
  $prevPyPath = $env:PYTHONPATH
  $env:PYTHONPATH = $RepoRoot
  try {
    $raw = (& $pyExe -m pm.environments) -join "`n"
    if ($LASTEXITCODE -ne 0 -or -not $raw) {
      throw "pm.environments failed with exit $LASTEXITCODE"
    }
    $composed = $raw | ConvertFrom-Json
    foreach ($p in $composed.PSObject.Properties) {
      Set-Item -Path "env:$($p.Name)" -Value ([string]$p.Value)
    }
  } catch {
    if ($null -eq $prevPyPath) { Remove-Item Env:PYTHONPATH -ErrorAction SilentlyContinue } else { $env:PYTHONPATH = $prevPyPath }
    throw
  }
  return $pyExe
}

function Restore-SystemGitEnv {
  $filtered = ($OrigPath -split ';') | Where-Object { $_ -and ($_ -notmatch '[\\/]hermes[\\/]tools[\\/]git-') }
  $env:PATH = $filtered -join ';'
  $env:LEFTHOOK = '0'
  $env:GIT_TERMINAL_PROMPT = '0'
}

$pyExe = $null
if ($NeedEnv) {
  $pyExe = Load-HermesEnv
}

try {
  Push-Location $DesktopDir

  if ($LintFiles.Count -gt 0) {
    Write-Host "[ship-fast] oxlint --fix ($($LintFiles.Count) file(s))..."
    & pnpm exec oxlint --quiet --fix @LintFiles
    if ($LASTEXITCODE -ne 0) { throw "oxlint failed ($LASTEXITCODE)" }
  }

  if ($TypecheckElectron) {
    Write-Host "[ship-fast] tsc electron..."
    & pnpm exec tsc --build tsconfig.electron.json --noEmit
    if ($LASTEXITCODE -ne 0) { throw "tsc electron failed ($LASTEXITCODE)" }
  }

  if ($VitestTests.Count -gt 0) {
    Write-Host "[ship-fast] vitest ($($VitestTests.Count) suite(s))..."
    & pnpm exec vitest run --reporter=dot @VitestTests
    if ($LASTEXITCODE -ne 0) { throw "vitest failed ($LASTEXITCODE)" }
  }

  if ($PytestTests.Count -gt 0) {
    Push-Location $RepoRoot
    $prevEap = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
      Write-Host "[ship-fast] pytest ($($PytestTests.Count) target(s))..."
      $testPy = if ($env:__HERMES_TEST_PYTHON -and (Test-Path $env:__HERMES_TEST_PYTHON)) { $env:__HERMES_TEST_PYTHON } else { $pyExe }
      & $testPy -m pytest -q @PytestTests
      if ($LASTEXITCODE -ne 0) { throw "pytest failed ($LASTEXITCODE)" }
    } finally {
      $ErrorActionPreference = $prevEap
      Pop-Location
    }
  }

  if ($Build) {
    $buildLog = Join-Path $env:TEMP 'hermes-build.log'
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    $prevEap = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    & pnpm run build > $buildLog 2>&1
    $code = $LASTEXITCODE
    $ErrorActionPreference = $prevEap
    $sw.Stop()
    if ($code -ne 0) {
      Write-Host "[ship-fast] BUILD FAILED ($code) in $([math]::Round($sw.Elapsed.TotalSeconds, 1))s -- tail of $buildLog :"
      Get-Content $buildLog -Tail 30
      throw "pnpm run build failed ($code)"
    }
    Write-Host "[ship-fast] BUILD OK in $([math]::Round($sw.Elapsed.TotalSeconds, 1))s (log: $buildLog)"
  }
} finally {
  Pop-Location
}

if ($CommitMessage) {
  Restore-SystemGitEnv
  Push-Location $RepoRoot
  $prevEap = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    if ($StageFiles.Count -gt 0) {
      & git add -- @StageFiles
      if ($LASTEXITCODE -ne 0) { throw "git add failed ($LASTEXITCODE)" }
    } else {
      & git add -A
      if ($LASTEXITCODE -ne 0) { throw "git add -A failed ($LASTEXITCODE)" }
    }

    & git commit -m $CommitMessage
    if ($LASTEXITCODE -ne 0) { throw "git commit failed ($LASTEXITCODE)" }

    $sha = (& git rev-parse --short HEAD).Trim()
    & git push origin $Branch
    if ($LASTEXITCODE -ne 0) { throw "git push failed ($LASTEXITCODE)" }

    $remote = (& git ls-remote origin "refs/heads/$Branch").Trim()
    Write-Host "[ship-fast] PUSHED $sha -> $remote"

    if ($ResetToStamp) {
      $stampPath = Join-Path $RepoRoot 'install-stamp.json'
      if (-not (Test-Path $stampPath)) {
        throw "install-stamp.json not found at $stampPath"
      }
      $stamp = Get-Content $stampPath -Raw | ConvertFrom-Json
      if (-not $stamp.commit) {
        throw "install-stamp.json missing .commit"
      }
      & git reset --hard $stamp.commit
      if ($LASTEXITCODE -ne 0) { throw "git reset --hard $($stamp.commit) failed ($LASTEXITCODE)" }
      $headNow = (& git rev-parse --short HEAD).Trim()
      Write-Host "[ship-fast] RESET local HEAD -> $headNow (installed stamp)"
    }
  } finally {
    $ErrorActionPreference = $prevEap
    Pop-Location
  }
}
