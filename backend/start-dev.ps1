Param(
  [string]$AuthDbHost = "localhost",
  [int]$AuthDbPort = 3306,
  [string]$AuthDbName = "loan_platform",
  [string]$AuthDbUser = "loandb_app",
  [string]$JwtSecret = "dev-secret-change-me",
  [switch]$SeedDefaultAdmin
)

$ErrorActionPreference = "Stop"

function Stop-NodeOnPort([int]$Port) {
  $conn = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $conn) { return }

  $owningProcess = $conn.OwningProcess
  $p = Get-Process -Id $owningProcess -ErrorAction SilentlyContinue
  if ($p -and $p.ProcessName -eq "node") {
    Write-Host "Stopping existing node process on port $Port (PID=$owningProcess)" -ForegroundColor Yellow
    Stop-Process -Id $owningProcess -Force
  }
}

Stop-NodeOnPort -Port 4000

if (-not $env:AUTH_DB_PASSWORD -or [string]::IsNullOrWhiteSpace($env:AUTH_DB_PASSWORD)) {
  $pwd = Read-Host "Enter MySQL password for $AuthDbUser" -AsSecureString
  $bstr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($pwd)
  try {
    $env:AUTH_DB_PASSWORD = [System.Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
  } finally {
    [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
  }
}

$env:AUTH_DB_HOST = $AuthDbHost
$env:AUTH_DB_PORT = "$AuthDbPort"
$env:AUTH_DB_NAME = $AuthDbName
$env:AUTH_DB_USER = $AuthDbUser
$env:JWT_SECRET = $JwtSecret

if ($SeedDefaultAdmin) {
  $env:SEED_DEFAULT_ADMIN = "true"
}

Write-Host "Starting backend on http://localhost:4000" -ForegroundColor Green
Set-Location $PSScriptRoot
node server.js
