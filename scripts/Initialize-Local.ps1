[CmdletBinding()]
param(
    [ValidateSet('demo', 'test')]
    [string]$Profile = 'demo'
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$secretDir = Join-Path $root '.local'
if ($Profile -eq 'test') { $secretDir = Join-Path $secretDir 'test' }
[void][IO.Directory]::CreateDirectory($secretDir)

function New-RandomPassword {
    [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(24)).ToLowerInvariant()
}

function Write-NewSecret([string]$Name, [string]$Value) {
    $path = Join-Path $secretDir $Name
    if (Test-Path -LiteralPath $path) { return }
    $file = [IO.File]::Open($path, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
    try {
        $bytes = [Text.Encoding]::UTF8.GetBytes($Value)
        $file.Write($bytes, 0, $bytes.Length)
    } finally { $file.Dispose() }
}

Write-NewSecret 'db-password.txt' (New-RandomPassword)
$accounts = [ordered]@{}
foreach ($name in @('nhanvien.demo', 'thungan.demo', 'quanly.demo', 'chuquan.demo')) {
    $accounts[$name] = New-RandomPassword
}
Write-NewSecret 'demo-accounts.json' ($accounts | ConvertTo-Json)
Write-Output "Local $Profile credentials are ready. Existing files were preserved."
