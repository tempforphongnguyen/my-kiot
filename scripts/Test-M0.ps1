[CmdletBinding()]
param([switch]$IncludeSales, [switch]$IncludeM2, [switch]$IncludeM3, [switch]$IncludeM4, [switch]$IncludeM5, [switch]$IncludeM6, [switch]$IncludeM7)

$ErrorActionPreference = 'Stop'
if (-not (Test-Path -LiteralPath (Join-Path $PSScriptRoot '../frontend/node_modules/@playwright/test/cli.js'))) {
    throw 'Run npm ci in frontend/ first. Chrome must be installed on this computer.'
}
if ($IncludeM7) { $IncludeM6 = $true }
if ($IncludeM6) { $IncludeM5 = $true }
if ($IncludeM5) { $IncludeM4 = $true }
$envBefore = @{}
foreach ($key in @('KIOT_PORT', 'KIOT_SECRET_DIR', 'KIOT_TEST_PROJECT')) {
    $envBefore[$key] = [Environment]::GetEnvironmentVariable($key)
}
$testProject = 'my-kiot-m0-test-' + ([guid]::NewGuid().ToString('N').Substring(0, 8))
$env:KIOT_PORT = '18080'
$env:KIOT_SECRET_DIR = './.local/test'
$env:KIOT_TEST_PROJECT = $testProject

function Assert-CommandPassed {
    if ($LASTEXITCODE -ne 0) { throw "Test command failed with exit code $LASTEXITCODE" }
}

Push-Location (Split-Path -Parent $PSScriptRoot)
try {
    & ./scripts/Initialize-Local.ps1 -Profile test
    docker compose -p $testProject up -d --no-build
    Assert-CommandPassed
    docker compose -p $testProject run --rm --no-deps seed
    Assert-CommandPassed
    node --test tests/m0-api.mjs
    Assert-CommandPassed
    if ($IncludeSales -or $IncludeM2 -or $IncludeM3 -or $IncludeM4) {
        node --test tests/m1-api.mjs
        Assert-CommandPassed
    }
    if ($IncludeM2 -or $IncludeM3 -or $IncludeM4) {
        node --test tests/m2-api.mjs
        Assert-CommandPassed
    }
    if ($IncludeM3 -or $IncludeM4) {
        node --test tests/m3-api.mjs
        Assert-CommandPassed
    }
    if ($IncludeM5) {
        node --test tests/m5-api.mjs
        Assert-CommandPassed
    }
    if ($IncludeM6) {
        node --test tests/m6-api.mjs
        Assert-CommandPassed
    }
    if ($IncludeM7) {
        node --test tests/m7-api.mjs
        Assert-CommandPassed
    }
    # The Chrome first-login scenario reuses the cashier after the API suites have finished.
    docker compose -p $testProject exec -T db psql -X -U kiot -d kiot -v ON_ERROR_STOP=1 -c "UPDATE users SET must_change_password=true WHERE login_name='thungan.demo'"
    Assert-CommandPassed
    Push-Location frontend
    try {
        if ($IncludeM7) { node ./node_modules/@playwright/test/cli.js test }
        elseif ($IncludeM6) { node ./node_modules/@playwright/test/cli.js test m0.spec.ts m1.spec.ts m2.spec.ts m3.spec.ts m4.spec.ts m6.spec.ts }
        elseif ($IncludeM4) { node ./node_modules/@playwright/test/cli.js test m0.spec.ts m1.spec.ts m2.spec.ts m3.spec.ts m4.spec.ts }
        elseif ($IncludeM3) { node ./node_modules/@playwright/test/cli.js test m0.spec.ts m1.spec.ts m2.spec.ts m3.spec.ts }
        elseif ($IncludeM2) { node ./node_modules/@playwright/test/cli.js test m0.spec.ts m1.spec.ts m2.spec.ts }
        elseif ($IncludeSales) { node ./node_modules/@playwright/test/cli.js test m0.spec.ts m1.spec.ts }
        else { node ./node_modules/@playwright/test/cli.js test m0.spec.ts }
        Assert-CommandPassed
    } finally { Pop-Location }
    if ($IncludeM4) {
        $sampleSecrets = Get-Content -LiteralPath '.local/test/demo-accounts.json' -Raw | ConvertFrom-Json -AsHashtable
        $samplePassword = (Get-Content -LiteralPath '.local/test/db-password.txt' -Raw).Trim()
        $logs = (docker compose -p $testProject logs --no-color app db migrate 2>&1) -join "`n"
        Assert-CommandPassed
        foreach ($secret in @($sampleSecrets.Values) + @($samplePassword)) {
            if ($logs.Contains($secret, [StringComparison]::Ordinal)) { throw 'A test secret was found in service logs.' }
        }
        Write-Output 'M4 service logs do not contain seeded passwords or the DB secret.'
    }
    if ($IncludeM5) { & ./scripts/Test-LocalRecovery.ps1 -SourceProject $testProject }


} finally {
    docker compose -p $testProject down --volumes
    Pop-Location
    foreach ($key in $envBefore.Keys) {
        [Environment]::SetEnvironmentVariable($key, $envBefore[$key])
    }
}
