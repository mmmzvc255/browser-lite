# Run in a fresh checkout. No registry or browser settings are changed.
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$framework = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319'
$csc = Join-Path $framework 'csc.exe'
$bridge = Join-Path $root 'bridge\BrowserLite.exe'
$panel = Join-Path $root 'browser-lite\Panel.cs'
if (!(Test-Path -LiteralPath $csc)) { throw 'The 64-bit .NET Framework compiler is required.' }
& $csc /nologo /target:exe /optimize+ "/out:$bridge" "$root\bridge\Bridge.cs"
if ($LASTEXITCODE) { throw 'Cannot build BrowserLite.exe' }
if (Test-Path -LiteralPath $panel) {
    $refs = @('UIAutomationClient','UIAutomationTypes','WindowsBase') | ForEach-Object { "/r:$framework\WPF\$_.dll" }
    & $csc /nologo /target:exe /optimize+ @refs /r:System.Management.dll /r:System.Web.Extensions.dll "/out:$root\browser-lite\Panel.exe" $panel
    if ($LASTEXITCODE) { throw 'Cannot build Panel.exe' }
}
$config = Get-Content -LiteralPath "$root\bridge\host.example.json" -Raw | ConvertFrom-Json
$config.path = $bridge
[IO.File]::WriteAllText("$root\bridge\host.json", ($config | ConvertTo-Json -Depth 5), [Text.UTF8Encoding]::new($false))
& node "$root\build-browsers.cjs"
if ($LASTEXITCODE) { throw 'Browser builds failed' }
$firefox = [ordered]@{
    name = $config.name
    path = $bridge
    type = 'stdio'
    description = $config.description
    allowed_extensions = @('browser-lite@local.browser-lite')
}
[IO.File]::WriteAllText("$root\bridge\firefox.json", ($firefox | ConvertTo-Json -Depth 5), [Text.UTF8Encoding]::new($false))
Write-Output 'Built local binaries, browser packages and host manifests. No host registration performed.'
