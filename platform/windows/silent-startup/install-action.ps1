$ErrorActionPreference='Stop'
$taskName='Pi Web Background Startup'
$root='C:\Users\KOXIR\.pi\agent'
$scripts=Join-Path $root 'scripts'
$target=Join-Path $scripts 'launch_pi_web_silent.vbs'
$source=Join-Path $PSScriptRoot 'launch_pi_web_silent.vbs'
$backup=Join-Path $PSScriptRoot ('apply-'+(Get-Date -Format yyyyMMddTHHmmss))
New-Item -ItemType Directory $backup | Out-Null
$before=Export-ScheduledTask -TaskName $taskName
$before | Set-Content (Join-Path $backup 'task-before.xml')
[xml]$beforeXml=$before
$beforeRest=$beforeXml.Clone()
$null=$beforeRest.Task.RemoveChild($beforeRest.Task.Actions)
if(Test-Path $target){Copy-Item -LiteralPath $target -Destination (Join-Path $backup 'launcher-before.vbs')}
$current=Get-ScheduledTask -TaskName $taskName
if($current.Actions.Count -ne 1 -or $current.Actions.Execute -ne 'C:\Program Files\nodejs\node.exe' -or $current.Actions.Arguments -ne '"C:\Users\KOXIR\.pi\agent\scripts\launch_pi_web_1317.js"'){throw 'Task action differs from reviewed baseline; reread before changing'}
$statePath=Join-Path $root 'upgrade-agent-web-20261023\runtime-state.json'
$owner=(Get-Content $statePath -Raw | ConvertFrom-Json).ownerPid
Copy-Item -LiteralPath $source -Destination $target
$action=New-ScheduledTaskAction -Execute 'C:\Windows\System32\wscript.exe' -Argument ('//B //NoLogo "'+$target+'"') -WorkingDirectory $scripts
Set-ScheduledTask -TaskName $taskName -Action $action -ErrorAction Stop | Out-Null
$after=Export-ScheduledTask -TaskName $taskName
$after | Set-Content (Join-Path $backup 'task-after.xml')
[xml]$afterXml=$after
$afterRest=$afterXml.Clone()
$null=$afterRest.Task.RemoveChild($afterRest.Task.Actions)
if($beforeRest.OuterXml -ne $afterRest.OuterXml){throw 'Non-action task configuration differs; inspect backup; do not restart'}
$readback=Get-ScheduledTask -TaskName $taskName
if($readback.Actions.Execute -ne 'C:\Windows\System32\wscript.exe' -or $readback.Actions.Arguments -ne $action.Arguments){throw 'Action readback mismatch'}
$newOwner=(Get-Content $statePath -Raw | ConvertFrom-Json).ownerPid
if($newOwner -ne $owner){throw 'Owner changed during update; inspect without repeating'}
[pscustomobject]@{Applied=$true;OwnerPid=$owner;TaskState=$readback.State;OnlyActionChanged=$true;Backup=$backup;Restarted=$false} | ConvertTo-Json

