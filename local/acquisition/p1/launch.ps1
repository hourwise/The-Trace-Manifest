param([string]$Command='daily',[Parameter(ValueFromRemainingArguments=$true)][string[]]$CliArgs)
$ErrorActionPreference='Stop'
$dataRoot=$env:TRACE_LOCAL_DATA_ROOT
if ([string]::IsNullOrWhiteSpace($dataRoot)) { $dataRoot='D:\TRACE\local-acquisition' }
if ($dataRoot -notmatch '^[dD]:[\\/]') { throw 'TRACE_LOCAL_DATA_ROOT must be an absolute D: path; no fallback' }
$dataRoot=[System.IO.Path]::GetFullPath($dataRoot)
# Reject existing junctions before creating/writing data. Node repeats this
# validation for all writes and checks free space and the configured ceiling.
$ancestor=$dataRoot
while (-not (Test-Path -LiteralPath $ancestor)) { $ancestor=Split-Path -Parent $ancestor }
$cursor=Get-Item -LiteralPath $ancestor
while ($cursor) {
  if ($cursor.Attributes -band [System.IO.FileAttributes]::ReparsePoint) { throw 'Storage ancestor is a reparse point; use a direct D: directory' }
  $cursor=$cursor.Parent
}
foreach ($folder in @('tmp','cache\npm','cache\huggingface','cache\models')) { [System.IO.Directory]::CreateDirectory((Join-Path $dataRoot $folder)) | Out-Null }
$env:TRACE_LOCAL_DATA_ROOT=$dataRoot
$env:TEMP=Join-Path $dataRoot 'tmp'; $env:TMP=$env:TEMP; $env:TMPDIR=$env:TEMP
$env:HF_HOME=Join-Path $dataRoot 'cache\huggingface'; $env:HF_HUB_CACHE=Join-Path $env:HF_HOME 'hub'
$env:TRANSFORMERS_CACHE=Join-Path $env:HF_HOME 'transformers'; $env:TORCH_HOME=Join-Path $dataRoot 'cache\models\torch'
$env:LLAMA_CACHE=Join-Path $dataRoot 'cache\models\llama'; $env:XDG_CACHE_HOME=Join-Path $dataRoot 'cache'
$env:npm_config_cache=Join-Path $dataRoot 'cache\npm'
$acquisitionRoot=Split-Path -Parent $PSScriptRoot
$repoRoot=Split-Path -Parent (Split-Path -Parent $acquisitionRoot)
$tsx=Join-Path $repoRoot 'node_modules\tsx\dist\cli.mjs'
if (-not (Test-Path -LiteralPath $tsx)) { $tsx=Join-Path (Split-Path -Parent (Split-Path -Parent $repoRoot)) 'node_modules\tsx\dist\cli.mjs' }
if (-not (Test-Path -LiteralPath $tsx)) { throw 'Install the existing repository dependencies; tsx is unavailable' }
if ($Command -eq 'entity-r1') {
  & node $tsx (Join-Path $PSScriptRoot 'entity-r1-cli.ts') @CliArgs
  exit $LASTEXITCODE
}
if ($Command -eq 'entity-r2') {
  & node $tsx (Join-Path $PSScriptRoot 'entity-r2-cli.ts') @CliArgs
  exit $LASTEXITCODE
}
if ($Command -eq 'entity-r3') {
  & node $tsx (Join-Path $PSScriptRoot 'entity-r3-cli.ts') @CliArgs
  exit $LASTEXITCODE
}
if ($Command -eq 'entity-r4') {
  & node $tsx (Join-Path $PSScriptRoot 'entity-r4-cli.ts') @CliArgs
  exit $LASTEXITCODE
}
& node $tsx (Join-Path $PSScriptRoot 'cli.ts') $Command @CliArgs
exit $LASTEXITCODE
