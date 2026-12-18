<#
.SYNOPSIS
    Set up automatic session skills saving
.DESCRIPTION
    Configures PowerShell to auto-save session skills when:
    1. PowerShell exits (via profile)
    2. Or creates a convenient alias
#>

$projectPath = "C:\Users\Doba\Desktop\projects\motocomm"
$scriptPath = Join-Path $projectPath "auto-save-skills.ps1"
$wrapperPath = Join-Path $projectPath "opencode-with-skills.ps1"

Write-Host "🔧 Setting up auto-skills-save..." -ForegroundColor Cyan

# 1. Create/Update PowerShell Profile
$profilePath = $PROFILE.CurrentUserAllHosts
$profileDir = Split-Path $profilePath -Parent

if (-not (Test-Path $profileDir)) {
    New-Item -ItemType Directory -Path $profileDir -Force | Out-Null
}

$profileEntry = @"
# Auto-save MotoComm session skills on shell exit
if (Test-Path '$scriptPath') {
    Register-EngineEvent -SourceIdentifier 'PowerShell.Exiting' -Action {
        & '$scriptPath' -Force
    } | Out-Null
}

# Convenient alias: run opencode with auto-skills-save
function opencode-skills { & '$wrapperPath' @args }
"@

# Append to profile if not already present
if (Test-Path $profilePath) {
    $existing = Get-Content $profilePath -Raw
    if ($existing -notmatch 'auto-save-skills\.ps1') {
        Add-Content -Path $profilePath -Value "`n$profileEntry"
        Write-Host "✅ Added auto-save to PowerShell profile: $profilePath" -ForegroundColor Green
    } else {
        Write-Host "ℹ️ Auto-save already in profile" -ForegroundColor Gray
    }
} else {
    Set-Content -Path $profilePath -Value $profileEntry
    Write-Host "✅ Created PowerShell profile with auto-save: $profilePath" -ForegroundColor Green
}

# 2. Create npm script for manual use
$packageJson = Join-Path $projectPath "package.json"
if (Test-Path $packageJson) {
    $json = Get-Content $packageJson -Raw | ConvertFrom-Json
    $json.scripts["skills:auto"] = "node session-tracker.mjs save"
    $json | ConvertTo-Json -Depth 5 | Set-Content $packageJson
    Write-Host "✅ Added npm script: npm run skills:auto" -ForegroundColor Green
}

Write-Host "`n📋 Setup complete! Options:" -ForegroundColor Cyan
Write-Host "  1. Auto-save on shell exit: Restart PowerShell or run: . $PROFILE" -ForegroundColor White
Write-Host "  2. Manual save anytime: npm run skills:auto" -ForegroundColor White
Write-Host "  3. Run OpenCode with auto-save: .\opencode-with-skills.ps1" -ForegroundColor White
Write-Host "  4. Use alias inside PowerShell: opencode-skills" -ForegroundColor White
