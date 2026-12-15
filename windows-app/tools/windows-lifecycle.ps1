# Upgrading and uninstalling, as a customer would, on the Windows build machine.
#   -Step upgrade -Previous <setup.exe>   install an older version, then the new build over it
#   -Step uninstall                       remove it silently
# Silent uninstalls keep settings and recovery copies (only an interactive uninstall asks).
param(
  [ValidateSet('upgrade', 'uninstall')] [string] $Step,
  [string] $Previous
)
$ErrorActionPreference = 'Stop'
$data = Join-Path $env:APPDATA 'Auvren'

function Entries {
  Get-ChildItem 'Registry::HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Uninstall' |
    ForEach-Object { Get-ItemProperty $_.PSPath } | Where-Object { $_.DisplayName -like 'Auvren*' }
}
function Installed { Get-ChildItem "$env:LOCALAPPDATA\Programs" -Recurse -Filter 'Auvren.exe' -ErrorAction SilentlyContinue | Select-Object -First 1 }
function Wait-For([scriptblock] $condition, [string] $what) {
  for ($i = 0; $i -lt 60; $i++) { if (& $condition) { return }; Start-Sleep -Seconds 1 }
  throw "Timed out waiting: $what"
}

if ($Step -eq 'upgrade') {
  if (-not (Test-Path $Previous)) { throw "No previous installer at $Previous" }
  $current = Get-ChildItem release/Auvren-Setup-*.exe | Select-Object -First 1
  $version = (Get-Content package.json | ConvertFrom-Json).version

  Start-Process $Previous -ArgumentList '/S' -Wait
  Wait-For { Installed } 'the previous version to install'
  $before = @(Entries)
  if ($before.Count -ne 1) { throw "Expected one installed Auvren, found $($before.Count)" }
  Write-Host "Previous version installed: $($before[0].DisplayVersion)"

  # What a customer has by now: settings and a recovery copy of unsaved work.
  New-Item -ItemType Directory -Force -Path (Join-Path $data 'recovery') | Out-Null
  Set-Content (Join-Path $data 'settings.json') '{"autosave":false}'
  Copy-Item tests/compat/fixtures/apple-full.camplan (Join-Path $data 'recovery\00000000-0000-4000-8000-0000000000aa.camplan')

  Start-Process $current.FullName -ArgumentList '/S' -Wait
  Wait-For { (@(Entries) | Where-Object { $_.DisplayVersion -eq $version }).Count -eq 1 } "version $version to replace it"
  $after = @(Entries)
  if ($after.Count -ne 1) { throw "Upgrading left $($after.Count) entries in Installed apps" }
  if ((Get-Content (Join-Path $data 'settings.json') -Raw) -notmatch 'autosave') { throw 'Settings were lost in the upgrade' }
  if (-not (Test-Path (Join-Path $data 'recovery\00000000-0000-4000-8000-0000000000aa.camplan'))) { throw 'A recovery copy was lost in the upgrade' }
  Write-Host "Upgraded to $version; one entry in Installed apps; settings and recovery copies kept."
}

if ($Step -eq 'uninstall') {
  $entry = @(Entries) | Select-Object -First 1
  if (-not $entry) { throw 'Auvren is not installed' }
  # The uninstaller copies itself elsewhere and returns at once, so wait for the result.
  $uninstaller = ($entry.QuietUninstallString, $entry.UninstallString | Where-Object { $_ } | Select-Object -First 1)
  $path = ($uninstaller -replace '^"([^"]+)".*$', '$1')
  Start-Process $path -ArgumentList '/S' -Wait
  Wait-For { -not (Installed) -and -not (Entries) } 'the uninstaller to finish'
  $association = (Get-ItemProperty 'Registry::HKEY_CURRENT_USER\Software\Classes\.camplan' -ErrorAction SilentlyContinue).'(default)'
  if ($association) {
    $command = (Get-ItemProperty "Registry::HKEY_CURRENT_USER\Software\Classes\$association\shell\open\command" -ErrorAction SilentlyContinue).'(default)'
    if ($command -like '*Auvren.exe*') { throw ".camplan still opens with the removed app: $command" }
  }
  if (-not (Test-Path $data)) { throw 'A silent uninstall removed the settings; it should keep them' }
  Write-Host 'Uninstalled: app, entry and file association gone; settings kept.'
}
