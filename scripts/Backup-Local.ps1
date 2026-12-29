[CmdletBinding()]
param(
    [ValidatePattern('^[a-z0-9][a-z0-9-]{0,63}$')]
    [string]$Project = 'my-kiot'
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$directory = Join-Path $root '.local/backups'
[void][IO.Directory]::CreateDirectory($directory)
$token = [guid]::NewGuid().ToString('N')
$name = "$Project-$(Get-Date -Format yyyyMMdd-HHmmss)-$($token.Substring(0,8)).dump"
$containerFile = "/tmp/kiot-backup-$token.dump"
$destination = Join-Path $directory $name
$staging = "$destination.partial"
$clock = [Diagnostics.Stopwatch]::StartNew()

function Invoke-DockerChecked {
    & docker @args | Out-Host
    if ($LASTEXITCODE -ne 0) { throw "Docker failed with exit code $LASTEXITCODE." }
}

Push-Location $root
try {
    Invoke-DockerChecked compose -p $Project exec -T db pg_dump -U kiot -d kiot --format=custom --no-owner --no-privileges --exclude-table-data=public.sessions --exclude-table-data=public.login_attempts --file=$containerFile
    Invoke-DockerChecked compose -p $Project cp "db:$containerFile" $staging
    if ((Get-Item -LiteralPath $staging).Length -eq 0) { throw 'Backup file is empty.' }
    Move-Item -LiteralPath $staging -Destination $destination
    [pscustomobject]@{ FileName = $name; Seconds = [math]::Round($clock.Elapsed.TotalSeconds, 2) }
} finally {
    docker compose -p $Project exec -T db rm -f -- $containerFile | Out-Null
    if (Test-Path -LiteralPath $staging) { Remove-Item -LiteralPath $staging }
    Pop-Location
}
