<#
.SYNOPSIS
    OpenCode wrapper that auto-saves skills on exit
.DESCRIPTION
    Starts OpenCode, and when it exits, automatically saves any tracked session skills.
.EXAMPLE
    .\opencode-with-skills.ps1
    .\opencode-with-skills.ps1 --some-opencode-args
#>

param(
    [string[]]$OpenCodeArgs = @(),
    [string]$ProjectPath = "C:\Users\Doba\Desktop\projects\motocomm"
)

Write-Host "🚀 Starting OpenCode with auto-skills-save..." -ForegroundColor Cyan

try {
    # Run OpenCode with all passed arguments
    & opencode @OpenCodeArgs
    $exitCode = $LASTEXITCODE
} finally {
    # Always run skill save on exit (success or failure)
    Write-Host "`n🔄 OpenCode exited. Saving session skills..." -ForegroundColor Yellow
    Set-Location $ProjectPath
    $result = node session-tracker.mjs save 2>&1
    if ($LASTEXITCODE -eq 0) {
        Write-Host "✅ Session skills saved!" -ForegroundColor Green
    } else {
        Write-Host "⚠️ Skill save completed with warnings:" -ForegroundColor Yellow
        $result | ForEach-Object { Write-Host "   $_" -ForegroundColor Gray }
    }
}

exit $exitCode
