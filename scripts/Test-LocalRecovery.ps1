[CmdletBinding()]
param(
    [Parameter(Mandatory)]
    [ValidatePattern('^my-kiot-m0-test-[a-z0-9]+$')]
    [string]$SourceProject
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$sourcePort = $env:KIOT_PORT
$restoredPort = '18083'
$backup = $null
$restore = $null

function Read-Database([string]$Project, [string]$Statement) {
    $result = & docker compose -p $Project exec -T db psql -X -U kiot -d kiot -v ON_ERROR_STOP=1 -At -c $Statement
    if ($LASTEXITCODE -ne 0) { throw 'Could not read the test database.' }
    return ($result -join "`n")
}

function Read-Reports([string]$Port, [string]$Password) {
    $origin = "http://localhost:$Port"
    $base = "$origin/api/v1"
    $data = @{loginName='chuquan.demo'; password=$Password} | ConvertTo-Json -Compress
    $user = Invoke-RestMethod "$base/auth/session" -Method Post -Headers @{Origin=$origin} -ContentType application/json -Body $data -SessionVariable session
    $period = 'from=2020-01-01&to=2099-12-31'
    $revenue = Invoke-RestMethod "$base/reports/revenue?${period}&groupBy=month" -WebSession $session
    $inventory = foreach ($branch in $user.branches) {
        Invoke-RestMethod "$base/branches/$($branch.id)/reports/inventory?$period" -WebSession $session
    }
    return [ordered]@{revenue=$revenue; inventory=@($inventory)} | ConvertTo-Json -Depth 30 -Compress
}

Push-Location $root
try {
    $sample = Get-Content '.local/test/demo-accounts.json' -Raw | ConvertFrom-Json -AsHashtable
    $password = $sample['chuquan.demo'] + '-m0-verified'
    $snapshotSql = @"
SELECT jsonb_build_object(
    'bills',(SELECT jsonb_agg(to_jsonb(b) ORDER BY id) FROM bills b),
    'items',(SELECT jsonb_agg(to_jsonb(i) ORDER BY id) FROM bill_items i),
    'payments',(SELECT jsonb_agg(to_jsonb(p) ORDER BY id) FROM payments p),
    'history',(SELECT jsonb_agg(to_jsonb(h) ORDER BY id) FROM bill_history h),
    'gifts',(SELECT jsonb_agg(to_jsonb(e) ORDER BY id) FROM item_events e),
    'stock_catalog',(SELECT jsonb_agg(to_jsonb(i) ORDER BY id) FROM inventory_items i),
    'stock_count_headers',(SELECT jsonb_agg(to_jsonb(c) ORDER BY id) FROM stock_counts c),
    'balances',(SELECT jsonb_agg(to_jsonb(s) ORDER BY branch_id,inventory_item_id) FROM stock_balances s),
    'movements',(SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM inventory_transactions t),
    'counts',(SELECT jsonb_agg(to_jsonb(l) ORDER BY id) FROM stock_count_lines l),
    'decisions',(SELECT jsonb_agg(to_jsonb(d) ORDER BY id) FROM stock_adjustment_decisions d),
    'shifts',(SELECT jsonb_agg(to_jsonb(s) ORDER BY id) FROM shifts s),
    'catalog',(SELECT jsonb_agg(to_jsonb(m) ORDER BY id) FROM menu_items m),
    'offers',(SELECT jsonb_agg(to_jsonb(o) ORDER BY id) FROM branch_menu_items o),
    'menu_history',(SELECT jsonb_agg(to_jsonb(v) ORDER BY menu_item_id,effective_at) FROM menu_item_versions v),
    'offer_history',(SELECT jsonb_agg(to_jsonb(v) ORDER BY branch_id,branch_menu_item_id,effective_at) FROM branch_menu_versions v),
    'tables',(SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM dining_tables t),
    'assignments',(SELECT jsonb_agg(to_jsonb(a) ORDER BY shift_id,user_id) FROM shift_assignments a),
    'audit',(SELECT jsonb_agg(to_jsonb(a) ORDER BY id) FROM audit_logs a WHERE branch_id IS NOT NULL));
"@
    $beforeReports = Read-Reports $sourcePort $password
    $before = Read-Database $SourceProject $snapshotSql
    $backup = & ./scripts/Backup-Local.ps1 -Project $SourceProject

    $env:KIOT_PORT = $restoredPort
    $restore = & ./scripts/Restore-Local.ps1 -FileName $backup.FileName
    if ((Read-Database $restore.Project "SELECT (SELECT count(*) FROM sessions) || ':' || (SELECT count(*) FROM login_attempts)") -ne '0:0') {
        throw 'Session or login-throttle rows were restored.'
    }
    if ((Read-Database $restore.Project $snapshotSql) -cne $before) { throw 'Restored source records differ.' }
    docker compose -p $restore.Project up -d --no-build app
    if ($LASTEXITCODE -ne 0) { throw 'Restored app did not start.' }
    $afterReports = Read-Reports $restoredPort $password
    if ($afterReports -cne $beforeReports) { throw 'Restored reports differ.' }
    if ((Read-Database $SourceProject $snapshotSql) -cne $before) { throw 'Source records changed during recovery.' }
    Write-Output "M5 recovery passed. Backup $($backup.Seconds)s, restore $($restore.Seconds)s (includes isolated DB startup). Records and two-branch reports match."
} finally {
    if ($restore) { docker compose -p $restore.Project down --volumes }
    if ($backup) { Remove-Item -LiteralPath (Join-Path $root ".local/backups/$($backup.FileName)") }
    $env:KIOT_PORT = $sourcePort
    Pop-Location
}
