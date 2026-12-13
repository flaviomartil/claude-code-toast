# claude-code-toast v2 bootstrap (Windows PowerShell 5.1).
# Compiles ToastHost.cs once (cached in %LOCALAPPDATA%\claude-code-toast\bin) and then either
# runs the resident daemon (-Daemon -Root <dir>) or shows one toast from a payload file (-PayloadFile <file>).
# Keep this file ASCII: Windows PowerShell reads BOM-less scripts as ANSI.

param(
    [switch]$Daemon,
    [string]$Root = "",
    [int]$IdleMinutes = 60,
    [string]$PayloadFile = ""
)

$ErrorActionPreference = 'Stop'
$localRoot = Join-Path $env:LOCALAPPDATA 'claude-code-toast'

try {
    if ($Daemon -and $Root) {
        # Written first, so hooks that fire while this process is still compiling do not start another daemon.
        # "starting" marks the heartbeat as not yet ready (see daemonStarting in notify.js); ToastHost.cs
        # replaces it with plain ticks once the daemon runs.
        New-Item -ItemType Directory -Force -Path $Root | Out-Null
        Set-Content -LiteralPath (Join-Path $Root 'daemon.heartbeat') -Value ('starting ' + [DateTime]::UtcNow.Ticks.ToString()) -Encoding ASCII
    }

    if (-not ('ClaudeToast.Host' -as [type])) {
        $srcPath = Join-Path $PSScriptRoot 'ToastHost.cs'
        $src = [IO.File]::ReadAllText($srcPath, [Text.Encoding]::UTF8)
        $refs = @('System.Windows.Forms', 'System.Drawing', 'System.Web.Extensions')

        $sha = [Security.Cryptography.SHA256]::Create()
        $bytes = [Text.Encoding]::UTF8.GetBytes($src + '|' + [string]$PSVersionTable.CLRVersion)
        $hex = -join ($sha.ComputeHash($bytes) | ForEach-Object { $_.ToString('x2') })
        $tag = $hex.Substring(0, 16)

        $binDir = Join-Path $localRoot 'bin'
        $dll = Join-Path $binDir ('ToastHost-' + $tag + '.dll')
        $loaded = $false
        $tmp = $null

        if (Test-Path -LiteralPath $dll) {
            try {
                Add-Type -LiteralPath $dll
                $loaded = $true
            } catch {
                # Corrupt or stale cache entry: rebuild below.
            }
        }

        if (-not $loaded) {
            # Compile to a per-process file first: several hooks can compile at the same time,
            # and a DLL that is already loaded by another process cannot be replaced.
            try {
                New-Item -ItemType Directory -Force -Path $binDir | Out-Null
                $tmp = Join-Path $binDir ('ToastHost-' + $tag + '-' + $PID + '.dll')
                Add-Type -TypeDefinition $src -ReferencedAssemblies $refs -OutputAssembly $tmp -OutputType Library
                Add-Type -LiteralPath $tmp
                $loaded = $true
                try {
                    Copy-Item -LiteralPath $tmp -Destination $dll -Force
                } catch {
                    # Another process holds the cached copy; this run already has the types.
                }
            } catch {
                if ($tmp -and (Test-Path -LiteralPath $tmp)) {
                    Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
                }
            }
        }

        if (-not $loaded) {
            # Last resort: compile in memory (no cache).
            Add-Type -TypeDefinition $src -ReferencedAssemblies $refs
        }

        # Best-effort cleanup of leftover per-process DLLs and DLLs from older versions of ToastHost.cs.
        # A per-process DLL (ToastHost-<hash>-<pid>.dll) may belong to another process that has just compiled it and
        # not loaded it yet, so it is removed only once it is more than 10 minutes old. Cached DLLs of other hashes
        # (ToastHost-<hash>.dll) are from older versions and are removed right away. A DLL that another process has
        # loaded is locked: its removal fails and it is skipped.
        $staleBefore = (Get-Date).AddMinutes(-10)
        Get-ChildItem -LiteralPath $binDir -Filter 'ToastHost-*.dll' -File -ErrorAction SilentlyContinue | ForEach-Object {
            if ($_.FullName -ne $dll -and $_.FullName -ne $tmp) {
                $perProcess = $_.Name -match '^ToastHost-[0-9a-f]+-\d+\.dll$'
                if ((-not $perProcess) -or ($_.LastWriteTime -lt $staleBefore)) {
                    try {
                        Remove-Item -LiteralPath $_.FullName -Force -ErrorAction SilentlyContinue
                    } catch {
                        # Still in use: leave it for a later run.
                    }
                }
            }
        }
    }

    if ($Daemon) {
        if (-not $Root) { throw 'Daemon mode needs -Root <directory>.' }
        exit ([ClaudeToast.Host]::RunDaemon($Root, $IdleMinutes))
    }

    if ($PayloadFile) {
        exit ([ClaudeToast.Host]::RunOnce($PayloadFile))
    }

    throw 'Nothing to do: pass -Daemon -Root <dir> or -PayloadFile <file>.'
}
catch {
    try {
        New-Item -ItemType Directory -Force -Path $localRoot | Out-Null
        $stamp = Get-Date -Format 's'
        $detail = $_ | Out-String
        Add-Content -LiteralPath (Join-Path $localRoot 'error.log') -Value ($stamp + ' ' + $detail) -Encoding UTF8
    }
    catch {
        # Nothing else to do: the hook must never block Claude Code.
    }
    # A daemon that failed while starting must not leave "starting" behind, or hooks would hold their toasts.
    # The heartbeat is removed only while this process holds the daemon mutex: then no daemon is running and none
    # can start during the check, so the heartbeat of a legitimate daemon is never deleted.
    try {
        if ($Daemon -and $Root) {
            $hb = Join-Path $Root 'daemon.heartbeat'
            $mutex = New-Object System.Threading.Mutex($false, 'Local\ClaudeCodeToastDaemon')
            $owned = $false
            try {
                try {
                    $owned = $mutex.WaitOne(0)
                } catch [System.Threading.AbandonedMutexException] {
                    $owned = $true
                }
                if ($owned -and (Test-Path -LiteralPath $hb) -and ((Get-Content -LiteralPath $hb -Raw) -like 'starting*')) {
                    Remove-Item -LiteralPath $hb -Force -ErrorAction SilentlyContinue
                }
            }
            finally {
                if ($owned) { try { $mutex.ReleaseMutex() } catch { } }
                $mutex.Close()
            }
        }
    }
    catch {
        # Ignored: the heartbeat goes stale on its own.
    }
    exit 1
}
