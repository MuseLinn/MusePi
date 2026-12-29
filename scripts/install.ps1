# MusePi Installer (PowerShell)
# Usage: irm https://raw.githubusercontent.com/MuseLinn/MusePi/main/scripts/install.ps1 | iex
#
# Default installs @musepi/pi-coding-agent from npm (via Bun >= 1.5.0) to avoid
# GitHub release rate limits and bandwidth caps, and falls back to the prebuilt
# GitHub release binary (musepi-windows-x64.exe + SHA256SUMS.txt) when npm
# install is unavailable, unsupported (e.g. ARM64 Windows), or fails.
#
# Options (via environment variables, since `irm | iex` has no argv):
#   $env:PI_NPM=1          Install from npm via Bun (fail instead of falling back)
#   $env:PI_BINARY=1       Install the prebuilt GitHub release binary
#   $env:PI_SOURCE=1       Force install from source (clone + build)
#   $env:PI_REF            Install a specific release tag (default: latest)
#   $env:PI_NPM_REGISTRY   Override the npm registry URL
#   $env:PI_BIN_DIR        Binary install directory (default ~\.musepi\bin)
#   $env:PI_CLONE_DIR      Source checkout directory (default ~\.musepi\repo)

$ErrorActionPreference = "Stop"

# Force TLS 1.2 for GitHub HTTPS calls: Windows PowerShell 5.1 defaults to
# TLS 1.0, which GitHub deprecated — without this the download fails with a
# "The request was aborted: Could not create SSL/TLS secure channel" error.
# Harmless on PowerShell 7+ where TLS 1.2 is already the minimum.
try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
} catch {
    # Older .NET without Tls12 enum — let the download surface the real error.
}

$repo = "MuseLinn/MusePi"
$package = "@musepi/pi-coding-agent"
$nativesPackage = "@musepi/pi-natives"
$minBun = [version]"1.5.0"
$ref = $env:PI_REF
$npmRegistry = $env:PI_NPM_REGISTRY
$binDir = if ($env:PI_BIN_DIR) { $env:PI_BIN_DIR } else { Join-Path $HOME ".musepi\bin" }
$sourceInstall = $env:PI_SOURCE -eq "1"
$npmInstall = $env:PI_NPM -eq "1"
$binaryInstall = $env:PI_BINARY -eq "1"

if ($npmInstall -and $binaryInstall) {
    throw "PI_NPM=1 and PI_BINARY=1 cannot both be set."
}

function Get-LatestReleaseTag {
    param([string]$Repo)
    $release = Invoke-RestMethod -Uri "https://api.github.com/repos/$Repo/releases/latest" -Headers @{ "User-Agent" = "musepi-installer" }
    return $release.tag_name
}

function Add-BinToPath {
    param([string]$Dir)
    $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
    if ($userPath -split ";" -contains $Dir) { return }
    $newPath = if ([string]::IsNullOrEmpty($userPath)) { $Dir } else { "$userPath;$Dir" }
    [Environment]::SetEnvironmentVariable("Path", $newPath, "User")
    Write-Host "Added $Dir to your user PATH (new terminals will pick it up)."
}

function Install-Binary {
    $asset = "musepi-windows-x64.exe"
    $tag = if ($ref) { $ref } else { Get-LatestReleaseTag $repo }
    $baseUrl = "https://github.com/$repo/releases/download/$tag"
    $assetUrl = "$baseUrl/$asset"
    $checksumUrl = "$baseUrl/SHA256SUMS.txt"

    Write-Host "Downloading musepi $tag ($asset) ..."
    $tmp = New-Item -ItemType Directory -Path (Join-Path $env:TEMP "musepi-install") -Force
    $tmpAsset = Join-Path $tmp $asset
    $tmpChecksums = Join-Path $tmp "SHA256SUMS.txt"

    Invoke-WebRequest -Uri $assetUrl -OutFile $tmpAsset
    Invoke-WebRequest -Uri $checksumUrl -OutFile $tmpChecksums

    # SHA256SUMS.txt lines are "<sha256>  <basename>".
    $expectedLine = Get-Content $tmpChecksums | Where-Object { $_ -match "\s+$([regex]::Escape($asset))$" }
    if (-not $expectedLine) {
        throw "SHA256SUMS.txt has no entry for $asset"
    }
    $expected = ($expectedLine -split "\s+")[0].ToLowerInvariant()
    $actual = (Get-FileHash $tmpAsset -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($expected -ne $actual) {
        throw "Checksum mismatch for $asset (expected $expected, got $actual)"
    }

    New-Item -ItemType Directory -Path $binDir -Force | Out-Null
    $binPath = Join-Path $binDir "musepi.exe"
    Move-Item -Force $tmpAsset $binPath
    Remove-Item -Recurse -Force $tmp

    Write-Host "Verifying binary ..."
    $version = & $binPath --version
    if ($LASTEXITCODE -ne 0) { throw "Installed musepi binary failed --version" }

    Add-BinToPath $binDir
    Write-Host ""
    Write-Host "✓ Installed musepi $version (TUI binary)"
    Write-Host "Run: musepi   (or $binPath if PATH is not refreshed)"
    return $true
}

function Install-BinaryViaRedirect {
    # Retry path when the GitHub REST API is unavailable (rate limit 60/hr
    # unauth, corporate proxies): /releases/latest/download/<asset> is a
    # plain HTTP redirect that needs no API call. Checksum verification is
    # identical to Install-Binary, so a bad download still cannot install.
    $asset = "musepi-windows-x64.exe"
    $baseUrl = "https://github.com/$repo/releases/latest/download"
    $tmp = New-Item -ItemType Directory -Path (Join-Path $env:TEMP "musepi-install") -Force
    $tmpAsset = Join-Path $tmp $asset
    $tmpChecksums = Join-Path $tmp "SHA256SUMS.txt"

    Write-Host "Downloading musepi (latest, redirect) ..."
    Invoke-WebRequest -Uri "$baseUrl/$asset" -OutFile $tmpAsset
    Invoke-WebRequest -Uri "$baseUrl/SHA256SUMS.txt" -OutFile $tmpChecksums

    $expectedLine = Get-Content $tmpChecksums | Where-Object { $_ -match "\s+$([regex]::Escape($asset))$" }
    if (-not $expectedLine) {
        throw "SHA256SUMS.txt has no entry for $asset"
    }
    $expected = ($expectedLine -split "\s+")[0].ToLowerInvariant()
    $actual = (Get-FileHash $tmpAsset -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($expected -ne $actual) {
        throw "Checksum mismatch for $asset (expected $expected, got $actual)"
    }

    New-Item -ItemType Directory -Path $binDir -Force | Out-Null
    $binPath = Join-Path $binDir "musepi.exe"
    Move-Item -Force $tmpAsset $binPath
    Remove-Item -Recurse -Force $tmp

    Write-Host "Verifying binary ..."
    $version = & $binPath --version
    if ($LASTEXITCODE -ne 0) { throw "Installed musepi binary failed --version" }

    Add-BinToPath $binDir
    Write-Host ""
    Write-Host "✓ Installed musepi $version (TUI binary)"
    Write-Host "Run: musepi   (or $binPath if PATH is not refreshed)"
    return $true
}

function Install-FromSource {
    if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
        Write-Host "git is required to install from source. Install it from https://git-scm.com/"
        return 1
    }

    $cloneDir = if ($env:PI_CLONE_DIR) { $env:PI_CLONE_DIR } else { Join-Path $HOME ".musepi\repo" }

    if (Test-Path (Join-Path $cloneDir ".git")) {
        Write-Host "Using existing checkout at $cloneDir"
        Push-Location $cloneDir
        try {
            if ($ref) {
                git fetch --depth 1 origin $ref 2>$null
                git checkout -f $ref
                if ($LASTEXITCODE -ne 0) { throw "Failed to checkout $ref" }
            } else {
                git pull --ff-only
                if ($LASTEXITCODE -ne 0) { throw "Failed to update checkout" }
            }
        } finally {
            Pop-Location
        }
    } else {
        Write-Host "Cloning $repo ..."
        if ($ref) {
            git clone --depth 1 --branch $ref "https://github.com/$repo.git" $cloneDir 2>$null
            if ($LASTEXITCODE -ne 0) {
                git clone "https://github.com/$repo.git" $cloneDir
            }
        } else {
            git clone --depth 1 "https://github.com/$repo.git" $cloneDir
        }
        if ($LASTEXITCODE -ne 0) { throw "Clone failed" }
    }

    if (-not (Test-Path (Join-Path $cloneDir "packages\coding-agent"))) {
        throw "Expected package at $cloneDir\packages\coding-agent"
    }

    if (-not (Get-Command bun -ErrorAction SilentlyContinue)) {
        Write-Host "Installing bun (required for from-source install)..."
        irm https://bun.sh/install.ps1 | iex
    }

    # Min Bun version gate (mirrors install.sh MIN_BUN_VERSION): bun 1.5.x
    # reports e.g. "1.5.0"; strip any -dev suffix before comparing.
    $bunVersionRaw = & bun --version 2>$null
    if (-not $bunVersionRaw) {
        throw "Failed to read bun version"
    }
    $bunVersionClean = ($bunVersionRaw -split "-")[0]
    try {
        $bunVersion = [version]$bunVersionClean
    } catch {
        throw "Could not parse bun version '$bunVersionRaw'"
    }
    if ($bunVersion -lt $minBun) {
        throw "Bun $minBun or newer is required. Current version: $bunVersionClean. Upgrade at https://bun.sh/docs/installation"
    }

    Write-Host "Running setup (workspace install + natives + link)..."
    Push-Location $cloneDir
    try {
        bun run setup
        if ($LASTEXITCODE -ne 0) { throw "bun run setup failed" }
    } finally {
        Pop-Location
    }

    Write-Host ""
    Write-Host "✓ Installed musepi from source"
    Write-Host "Run: cd $cloneDir; bun run musepi"
    return $true
}

function Get-HostArch {
    try {
        return [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString().ToLowerInvariant()
    } catch {
        if ($env:PROCESSOR_ARCHITECTURE) {
            return $env:PROCESSOR_ARCHITECTURE.ToLowerInvariant()
        }
        return "x64"
    }
}

function Get-BunVersion {
    $raw = & bun --version 2>$null
    if (-not $raw) { return $null }
    $clean = ($raw -split "-")[0]
    try {
        return [version]$clean
    } catch {
        return $null
    }
}

function Install-FromNpm {
    $arch = Get-HostArch
    if ($arch -eq "arm64") {
        throw "No @musepi/pi-natives-win32-arm64 package is published on npm yet."
    }

    $pinnedVersion = $null
    if ($ref) {
        if ($ref -notmatch "^v?(\d+\.\d+\.\d+)$") {
            throw "npm installs only support stable <X.Y.Z> release tags (got '$ref')."
        }
        $pinnedVersion = $Matches[1]
    }

    if (-not (Get-Command bun -ErrorAction SilentlyContinue)) {
        Write-Host "Installing bun..."
        irm https://bun.sh/install.ps1 | iex
        $bunDefaultBin = Join-Path $HOME ".bun\bin"
        if ((Test-Path $bunDefaultBin) -and -not (($env:Path -split ";") -contains $bunDefaultBin)) {
            $env:Path = "$bunDefaultBin;$env:Path"
        }
    }

    $bunVer = Get-BunVersion
    if (-not $bunVer) {
        throw "Failed to read bun version after install."
    }
    if ($bunVer -lt $minBun) {
        Write-Host "Upgrading bun from $bunVer to >= $minBun ..."
        & bun upgrade
        if ($LASTEXITCODE -ne 0) { throw "bun upgrade failed (exit $LASTEXITCODE)" }
        $bunVer = Get-BunVersion
        if (-not $bunVer -or $bunVer -lt $minBun) {
            throw "Bun $minBun or newer is required. Current version: $bunVer"
        }
    }

    $bunArgs = @("install", "-g", "--no-cache")
    if ($npmRegistry -and $npmRegistry.Trim().Length -gt 0) {
        $bunArgs += "--registry=$($npmRegistry.Trim())"
    }
    if ($pinnedVersion) {
        $bunArgs += "$package@$pinnedVersion"
        $bunArgs += "$nativesPackage@$pinnedVersion"
        $bunArgs += "$nativesPackage-win32-x64@$pinnedVersion"
        Write-Host "Installing $package@$pinnedVersion from npm via bun..."
    } else {
        $bunArgs += "$package@latest"
        Write-Host "Installing $package@latest from npm via bun..."
    }

    & bun @bunArgs
    if ($LASTEXITCODE -ne 0) {
        throw "bun install -g failed (exit $LASTEXITCODE)"
    }

    $bunBinDir = (& bun pm bin -g 2>$null)
    if ($bunBinDir) { $bunBinDir = $bunBinDir.Trim() }
    if (-not $bunBinDir) { $bunBinDir = Join-Path $HOME ".bun\bin" }

    $candidates = @(
        (Join-Path $bunBinDir "musepi.exe"),
        (Join-Path $bunBinDir "musepi.cmd"),
        (Join-Path $bunBinDir "musepi")
    )
    $musepiPath = $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
    if (-not $musepiPath) {
        throw "Expected installed CLI under $bunBinDir"
    }

    $version = & $musepiPath --version
    if ($LASTEXITCODE -ne 0) {
        throw "Installed musepi CLI failed --version"
    }

    $standaloneBin = Join-Path $binDir "musepi.exe"
    if ((Test-Path $standaloneBin) -and ($standaloneBin -ne $musepiPath)) {
        Write-Host "Warning: an existing standalone binary at $standaloneBin may shadow $musepiPath on PATH." -ForegroundColor Yellow
        Write-Host "Remove $standaloneBin or place $bunBinDir ahead of it in PATH." -ForegroundColor Yellow
    }

    Write-Host ""
    Write-Host "✓ Installed musepi $version from npm to $musepiPath"
    Write-Host "Future 'musepi update' runs will update from npm."
    Write-Host "Run: musepi   (or $musepiPath)"
    return $true
}

function Install-BinaryWithFallback {
    try {
        Install-Binary
        return $true
    } catch {
        Write-Host ""
        Write-Host "Prebuilt binary install failed: $($_.Exception.Message)" -ForegroundColor Red
        Write-Host ""
        Write-Host "Retrying with the GitHub releases/latest redirect (no API call)..."
        try {
            $env:PI_REF = ""
            Install-BinaryViaRedirect
            return $true
        } catch {
            Write-Host ""
            Write-Host "Binary download failed again: $($_.Exception.Message)" -ForegroundColor Red
            Write-Host ""
            Write-Host "The terminal installer needs musepi-windows-x64.exe and SHA256SUMS.txt on the GitHub release."
            Write-Host "A 404 means this release does not include that terminal binary. Desktop .exe installers on the same page are a different package."
            Write-Host "Install via npm instead (recommended, requires Bun >= $minBun):"
            Write-Host "  npm install -g $package"
            Write-Host "Or set `$env:PI_REF to a release tag that publishes musepi-windows-x64.exe and SHA256SUMS.txt, then re-run with `$env:PI_BINARY='1'."
            Write-Host "Or build from source:"
            Write-Host "  `$env:PI_SOURCE='1'; irm https://raw.githubusercontent.com/MuseLinn/MusePi/main/scripts/install.ps1 | iex"
            exit 1
        }
    }
}

if ($sourceInstall) {
    Install-FromSource
    return 0
}

if ($binaryInstall) {
    Install-BinaryWithFallback
    return 0
}

if ($npmInstall) {
    Install-FromNpm
    return 0
}

# Default: npm-first (via Bun), falling back to the prebuilt GitHub release
# binary when npm install is unsupported (e.g. ARM64 Windows) or fails.
try {
    Install-FromNpm
    return 0
} catch {
    Write-Host ""
    Write-Host "Warning: npm install failed ($($_.Exception.Message)); falling back to the GitHub release binary." -ForegroundColor Yellow
    Install-BinaryWithFallback
    return 0
}
