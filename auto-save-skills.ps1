<#
.SYNOPSIS
    Auto-save session skills to Obsidian vault
.DESCRIPTION
    Checks for tracked skills in the current session and saves them to Obsidian.
    Can be called manually or added to your PowerShell profile to run on shell exit.
.EXAMPLE
    # Run manually
    .\auto-save-skills.ps1
    
    # Add to PowerShell profile ($PROFILE) to auto-run on shell exit:
    # Register-EngineEvent -SourceIdentifier "PowerShell.Exiting" -Action { & "C:\path\to\auto-save-skills.ps1" }
#>

param(
    [string]$ProjectPath = "C:\Users\Doba\Desktop\projects\motocomm",
    [switch]$Force
)

# Check if there are any skills to save
$sessionLog = Join-Path $ProjectPath ".session-skills.json"
if (-not (Test-Path $sessionLog)) {
    Write-Host "No session log found - nothing to save" -ForegroundColor Gray
    exit 0
}

$logContent = Get-Content $sessionLog -Raw | ConvertFrom-Json
if ($logContent.skills.Count -eq 0 -and -not $Force) {
    Write-Host "No skills tracked this session" -ForegroundColor Gray
    exit 0
}

Write-Host "🔄 Auto-saving $($logContent.skills.Count) session skill(s) to Obsidian..." -ForegroundColor Cyan

# Run the save command
Set-Location $ProjectPath
try {
    $result = node session-tracker.mjs save 2>&1
    if ($LASTEXITCODE -eq 0) {
        Write-Host "✅ Session skills saved successfully!" -ForegroundColor Green
        $result | ForEach-Object { Write-Host "   $_" -ForegroundColor Gray }
    } else {
        Write-Host "❌ Failed to save skills:" -ForegroundColor Red
        $result | ForEach-Object { Write-Host "   $_" -ForegroundColor Red }
    }
} catch {
    Write-Host "❌ Error: $_" -ForegroundColor Red
}
