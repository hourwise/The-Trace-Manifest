param([ValidateSet('Status','Plan','Register','Remove')][string]$Action='Status',[string]$At='22:10',
 [ValidateSet('deterministic','local')][string]$Mode='deterministic',[switch]$Enable,[switch]$ConfirmRemove,
 [string]$DataRoot='D:\TRACE\local-acquisition',[string]$TaskName='TRACE-Local-Acquisition-P1',
 [long]$StorageMaxBytes=4294967296,[long]$MinFreeBytes=8589934592)
$ErrorActionPreference='Stop'
if ($DataRoot -notmatch '^[dD]:[\\/]' -or $At -notmatch '^([01][0-9]|2[0-3]):[0-5][0-9]$') { throw 'Invalid D: root or local schedule time' }
if ($StorageMaxBytes -lt 1 -or $MinFreeBytes -lt 1) { throw 'Positive storage ceilings/headroom required' }
$launcher=Join-Path $PSScriptRoot 'launch.ps1'
$command=(Get-Command powershell.exe).Source
# Data root is fixed in a small D:-resident wrapper; no credentials in task XML.
$wrapper=Join-Path $DataRoot 'state\nightly.ps1'
$arguments='-NoProfile -NonInteractive -WindowStyle Hidden -File "'+$wrapper+'"'
if ($Action -eq 'Status') {
 try { $task=Get-ScheduledTask -TaskName $TaskName -ErrorAction Stop; $info=$task | Get-ScheduledTaskInfo
   @{task=$TaskName;registered=$true;state=[string]$task.State;last_result=$info.LastTaskResult;next_run=[string]$info.NextRunTime} | ConvertTo-Json -Compress
 } catch { if ($_.CategoryInfo.Category -eq 'ObjectNotFound') { @{task=$TaskName;registered=$false;enabled=$false} | ConvertTo-Json -Compress }
   else { @{task=$TaskName;registration_state='unverified';reason=$_.Exception.Message} | ConvertTo-Json -Compress } }; exit 0
}
if ($Action -eq 'Remove') { if (-not $ConfirmRemove) { throw 'Removal requires explicit -ConfirmRemove' }; Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false; exit 0 }
$plan=@{task=$TaskName;time=$At;timezone='Windows local timezone';mode=$Mode;data_root=$DataRoot;storage_max_bytes=$StorageMaxBytes;min_free_bytes=$MinFreeBytes;execute=$command;arguments=$arguments;source_launcher=$launcher;enabled_only_after_opt_in=$true}
if ($Action -eq 'Plan' -or -not $Enable) { $plan | ConvertTo-Json -Depth 4; exit 0 }
if ($DataRoot.Contains("'") -or $launcher.Contains("'")) { throw 'Choose paths without single quotes for the scheduler wrapper' }
[System.IO.Directory]::CreateDirectory((Split-Path -Parent $wrapper)) | Out-Null
$body="`$env:TRACE_LOCAL_DATA_ROOT='$DataRoot'`r`n`$env:TRACE_LOCAL_STORAGE_MAX_BYTES='$StorageMaxBytes'`r`n`$env:TRACE_LOCAL_MIN_FREE_BYTES='$MinFreeBytes'`r`n& '$launcher' -Command daily --live --provider $Mode`r`nexit `$LASTEXITCODE`r`n"
[System.IO.File]::WriteAllText($wrapper,$body)
$settings=New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 15)
$trigger=New-ScheduledTaskTrigger -Daily -At $At
$taskAction=New-ScheduledTaskAction -Execute $command -Argument $arguments
Register-ScheduledTask -TaskName $TaskName -Action $taskAction -Trigger $trigger -Settings $settings -RunLevel Limited -Description 'Local TRACE metadata only; no cloud mutation or paid nightly inference' | Out-Null
$plan | ConvertTo-Json -Depth 4
