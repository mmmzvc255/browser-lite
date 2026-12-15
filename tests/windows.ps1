# Optional integration test. Unique per-run HKCU keys, pipes and disposable browser profiles.
param([string]$Firefox)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$nonce = [Guid]::NewGuid().ToString('N')
$name = "local.browser_lite_test_$nonce"
$folder = Join-Path ([IO.Path]::GetTempPath()) "bl-$nonce"
$keys = @()
$parents = @()
$utf8 = [Text.UTF8Encoding]::new($false)
try {
    New-Item -ItemType Directory -Path $folder | Out-Null
    $code = [IO.File]::ReadAllText("$root\bridge\Bridge.cs").Replace('BrowserLite_olalfhbh', "BrowserLite_$nonce")
    [IO.File]::WriteAllText("$folder\Bridge.cs", $code, $utf8)
    & "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /target:exe "/out:$folder\BrowserLite.exe" "$folder\Bridge.cs"
    if ($LASTEXITCODE) { throw 'Test host build failed' }
    $hostConfig = Get-Content "$root\bridge\host.example.json" -Raw | ConvertFrom-Json
    $hostConfig.name = $name
    $hostConfig.path = "$folder\BrowserLite.exe"
    [IO.File]::WriteAllText("$folder\host.json", ($hostConfig | ConvertTo-Json), $utf8)
    $vendors = @('Google\Chrome','Microsoft\Edge')
    $manifest = "$folder\host.json"
    if ($Firefox) {
        $vendors = @('Mozilla')
        $manifest = "$folder\firefox.json"
        $config = @{name=$name; description=$hostConfig.description; type='stdio'; path=$hostConfig.path; allowed_extensions=@('browser-lite@local.browser-lite')}
        [IO.File]::WriteAllText($manifest, ($config | ConvertTo-Json), $utf8)
    }
    foreach ($vendor in $vendors) {
        $key = "HKCU:\Software\$vendor\NativeMessagingHosts\$name"
        $parent = Split-Path -Parent $key
        $missing = @()
        while (!(Test-Path -LiteralPath $parent)) {
            $missing = @($parent) + $missing
            $parent = Split-Path -Parent $parent
        }
        foreach ($node in $missing) {
            New-Item -Path $node | Out-Null
            $parents = @($node) + $parents
        }
        if (Test-Path -LiteralPath $key) { throw 'Test key already exists' }
        New-Item -Path $key -Value $manifest | Out-Null
        $keys += $key
    }
    & node "$PSScriptRoot\windows.cjs" $nonce $folder $Firefox
    if (!$LASTEXITCODE -and $Firefox) {
        & py -X utf8 "$PSScriptRoot\firefox.py" $nonce $folder $Firefox
    }
    if ($LASTEXITCODE) { throw 'Windows integration failed' }
} finally {
    foreach ($key in $keys) {
        if ((Get-Item -LiteralPath $key).GetValue('') -eq $manifest) {
            Remove-Item -LiteralPath $key
        }
    }
    foreach ($parent in $parents) {
        $item = Get-Item -LiteralPath $parent
        if (!$item.SubKeyCount -and !$item.ValueCount) { Remove-Item -LiteralPath $parent }
    }
    if ((Test-Path -LiteralPath $folder) -and
        (Resolve-Path -LiteralPath $folder).Path -eq [IO.Path]::GetFullPath((Join-Path ([IO.Path]::GetTempPath()) "bl-$nonce"))) {
        Remove-Item -LiteralPath $folder -Recurse -Force
    }
}
