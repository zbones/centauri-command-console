# Starts the Centauri server (if needed) and opens the dashboard in its own app window.
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$port = 4747
try { $port = (Get-Content (Join-Path $root 'config.json') -Raw | ConvertFrom-Json).port } catch {}
$url  = "http://127.0.0.1:$port"

function Test-Centauri {
    try { (Invoke-WebRequest "$url/" -UseBasicParsing -TimeoutSec 2).StatusCode -eq 200 } catch { $false }
}

if (-not (Test-Centauri)) {
    New-Item -ItemType Directory -Force (Join-Path $root 'data') | Out-Null
    $log = Join-Path $root 'data\server.log'
    $node = (Get-Command node -ErrorAction SilentlyContinue).Source
    if (-not $node) { $node = "$env:ProgramFiles\nodejs\node.exe" }
    Start-Process -FilePath $node -ArgumentList "`"$root\server.js`"" -WorkingDirectory $root `
        -WindowStyle Hidden -RedirectStandardOutput $log -RedirectStandardError "$log.err"
    for ($i = 0; $i -lt 30 -and -not (Test-Centauri); $i++) { Start-Sleep -Milliseconds 300 }
}

# Browser "app mode": own window, no address bar or tabs. Uses Chrome or Edge, whichever is installed.
$browsers = @(
    "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
    "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
    "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe",
    "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
    "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe"
)
$browser = $browsers | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
if ($browser) {
    Start-Process $browser -ArgumentList "--app=$url", '--start-maximized'   # fits any screen (1600x1000 ran off the laptop screen at 150% scaling)
} else {
    Start-Process $url   # fallback: default browser tab
}
