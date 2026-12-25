param([ValidateSet('Provision','Read','Status')][string]$Action='Provision',[Parameter(Mandatory=$true)][string]$Path,[switch]$InternalPipe)
$ErrorActionPreference='Stop'
$root=$env:TRACE_LOCAL_DATA_ROOT
if ([string]::IsNullOrWhiteSpace($root)) { $root='D:\TRACE\local-acquisition' }
if ($root -notmatch '^[dD]:[\\/]' -or $Path -notmatch '^[dD]:[\\/]') { throw 'Credential storage must be on D:' }
$root=[System.IO.Path]::GetFullPath($root).TrimEnd('\','/')
$Path=[System.IO.Path]::GetFullPath($Path)
if ($root.Length -le 3 -or $Path -ne (Join-Path $root 'state\deepseek.dpapi')) { throw 'Use the configured data root state\deepseek.dpapi path' }
$cursor=$Path
while ($cursor) {
  if (Test-Path -LiteralPath $cursor) {
    if ((Get-Item -LiteralPath $cursor).Attributes -band [System.IO.FileAttributes]::ReparsePoint) { throw 'Credential path must not traverse reparse points' }
  }
  $parent=Split-Path -Parent $cursor
  if ($parent -eq $cursor) { break }
  $cursor=$parent
}
$sid=[System.Security.Principal.WindowsIdentity]::GetCurrent().User
if ($Action -eq 'Status') {
  $exists=Test-Path -LiteralPath $Path -PathType Leaf
  @{ provisioned=$exists; mechanism='DPAPI CurrentUser'; path=$Path } | ConvertTo-Json -Compress
  return
}
if ($Action -eq 'Provision') {
  $secret=Read-Host 'Dedicated local DeepSeek key for the existing authorised account (hidden)' -AsSecureString
  if ($secret.Length -lt 1 -or $secret.Length -gt 512) { throw 'Invalid credential length; nothing saved' }
  $encrypted=ConvertFrom-SecureString -SecureString $secret
  [System.IO.Directory]::CreateDirectory([System.IO.Path]::GetDirectoryName($Path)) | Out-Null
  $temporary=$Path+'.'+[guid]::NewGuid().ToString('N')+'.tmp'
  try {
    [System.IO.File]::WriteAllText($temporary,$encrypted)
    $acl=New-Object System.Security.AccessControl.FileSecurity
    $acl.SetOwner($sid)
    $acl.SetAccessRuleProtection($true,$false)
    $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($sid,'FullControl','Allow')))
    [System.IO.File]::SetAccessControl($temporary,$acl)
    if (Test-Path -LiteralPath $Path) { [System.IO.File]::Replace($temporary,$Path,$null) }
    else { [System.IO.File]::Move($temporary,$Path) }
    [System.IO.File]::SetAccessControl($Path,$acl)
  } finally {
    $secret.Dispose()
    if (Test-Path -LiteralPath $temporary) { Remove-Item -LiteralPath $temporary }
  }
  Write-Output 'DPAPI CurrentUser credential saved. No provider request was made. Run Provision again to rotate.'
} else {
  if (-not $InternalPipe -or -not [Console]::IsOutputRedirected) { throw 'Credential Read is restricted to the internal redirected pipe; never print it in a terminal.' }
  $acl=Get-Acl -LiteralPath $Path
  if (-not $acl.AreAccessRulesProtected -or $acl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value -ne $sid.Value) { throw 'Credential ACL must be owned/protected by the current Windows user; reprovision it' }
  $secret=ConvertTo-SecureString ([System.IO.File]::ReadAllText($Path))
  $ptr=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret)
  try { [Console]::Out.Write([Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)) }
  finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr); $secret.Dispose() }
}
