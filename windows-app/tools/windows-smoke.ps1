# Installs the built setup silently and checks what a customer would hit first.
# It does not replace the manual checks listed in the README.
$ErrorActionPreference = 'Stop'
$setup = Get-ChildItem release/SitePlanning-Setup-*.exe | Select-Object -First 1
if (-not $setup) { throw 'No installer was built.' }

Start-Process $setup.FullName -ArgumentList '/S' -Wait

$exe = Get-ChildItem "$env:LOCALAPPDATA\Programs" -Recurse -Filter 'Site Planning.exe' | Select-Object -First 1
if (-not $exe) { throw 'The app was not installed.' }
Write-Host "Installed: $($exe.FullName)"

$progId = (Get-ItemProperty 'Registry::HKEY_CURRENT_USER\Software\Classes\.camplan').'(default)'
if (-not $progId) { throw '.camplan is not registered.' }
$command = (Get-ItemProperty "Registry::HKEY_CURRENT_USER\Software\Classes\$progId\shell\open\command").'(default)'
if ($command -notlike "*Site Planning.exe*") { throw "Unexpected open command: $command" }
Write-Host ".camplan opens with: $command"

$project = Join-Path $env:TEMP 'smoke.camplan'
Copy-Item tests/compat/fixtures/apple-full.camplan $project -Force
$app = Start-Process $exe.FullName -ArgumentList "`"$project`"" -PassThru
Start-Sleep -Seconds 15
$window = Get-Process -Id $app.Id -ErrorAction SilentlyContinue
if (-not $window) { throw 'The installed app exited.' }
Write-Host "Window title: $($window.MainWindowTitle)"
if ($window.MainWindowTitle -notlike 'smoke*') { throw 'The project did not open.' }
Stop-Process -Id $app.Id -Force
Write-Host 'Smoke checks passed.'
