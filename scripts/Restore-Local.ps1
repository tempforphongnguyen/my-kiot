[CmdletBinding()]
param(
    [Parameter(Mandatory)]
    [ValidatePattern('^[a-z0-9][a-z0-9-]*\.dump$')]
    [string]$FileName
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$source = Get-Item -LiteralPath (Join-Path $root ".local/backups/$FileName")
$token = [guid]::NewGuid().ToString('N')
$project = "my-kiot-restore-$($token.Substring(0,12))"
$containerFile = "/tmp/kiot-restore-$token.dump"
$clock = [Diagnostics.Stopwatch]::StartNew()
$copied = $false

function Invoke-DockerChecked {
    & docker @args | Out-Host
    if ($LASTEXITCODE -ne 0) { throw "Docker failed with exit code $LASTEXITCODE." }
}

Push-Location $root
try {
    # A fresh Compose project owns its own volume and never reuses the demo DB.
    Invoke-DockerChecked compose -p $project up -d --wait db
    $tables = & docker compose -p $project exec -T db psql -X -U kiot -d kiot -v ON_ERROR_STOP=1 -At -c "SELECT count(*) FROM pg_tables WHERE schemaname='public'"
    if ($LASTEXITCODE -ne 0 -or "$tables".Trim() -ne '0') { throw 'Restore target is not empty.' }
    Invoke-DockerChecked compose -p $project cp $source.FullName "db:$containerFile"
    $copied = $true
    Invoke-DockerChecked compose -p $project exec -T db pg_restore -U kiot -d kiot --no-owner --no-privileges --exit-on-error --single-transaction $containerFile
    [pscustomobject]@{ Project = $project; Seconds = [math]::Round($clock.Elapsed.TotalSeconds, 2) }
} catch {
    Write-Warning "Restore target $project may need cleanup. Source data was not changed."
    throw
} finally {
    if ($copied) { docker compose -p $project exec -T db rm -f -- $containerFile | Out-Null }
    Pop-Location
}
