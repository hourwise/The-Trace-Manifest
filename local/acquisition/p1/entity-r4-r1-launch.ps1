param([Parameter(ValueFromRemainingArguments=$true)][string[]]$CliArgs)
$ErrorActionPreference='Stop'
$traceRoot=$env:TRACE_LOCAL_DATA_ROOT
if ([string]::IsNullOrWhiteSpace($traceRoot)) { $traceRoot='D:\TRACE\local-acquisition' }
if ($traceRoot -notmatch '^[dD]:[\\/]') { throw 'TRACE_LOCAL_DATA_ROOT must be an absolute D: path' }
$traceRoot=[System.IO.Path]::GetFullPath($traceRoot)
$traceAncestor=$traceRoot
while (-not (Test-Path -LiteralPath $traceAncestor)) { $traceAncestor=Split-Path -Parent $traceAncestor }
$traceCursor=Get-Item -LiteralPath $traceAncestor
while ($traceCursor) {
  if ($traceCursor.Attributes -band [System.IO.FileAttributes]::ReparsePoint) { throw 'Use a direct D: data directory' }
  $traceCursor=$traceCursor.Parent
}
foreach ($traceFolder in @('tmp','cache\npm','cache\huggingface','cache\models')) { [System.IO.Directory]::CreateDirectory((Join-Path $traceRoot $traceFolder)) | Out-Null }
$env:TRACE_LOCAL_DATA_ROOT=$traceRoot
$env:TEMP=Join-Path $traceRoot 'tmp'; $env:TMP=$env:TEMP; $env:TMPDIR=$env:TEMP
$env:npm_config_cache=Join-Path $traceRoot 'cache\npm'
$env:HF_HOME=Join-Path $traceRoot 'cache\huggingface'; $env:HF_HUB_CACHE=Join-Path $env:HF_HOME 'hub'
$env:TRANSFORMERS_CACHE=Join-Path $env:HF_HOME 'transformers'
$env:TORCH_HOME=Join-Path $traceRoot 'cache\models\torch'; $env:LLAMA_CACHE=Join-Path $traceRoot 'cache\models\llama'
$env:XDG_CACHE_HOME=Join-Path $traceRoot 'cache'
$traceAcquisition=Split-Path -Parent $PSScriptRoot
$traceRepository=Split-Path -Parent (Split-Path -Parent $traceAcquisition)
$traceTsx=Join-Path $traceRepository 'node_modules\tsx\dist\cli.mjs'
if (-not (Test-Path -LiteralPath $traceTsx)) { $traceTsx=Join-Path (Split-Path -Parent (Split-Path -Parent $traceRepository)) 'node_modules\tsx\dist\cli.mjs' }
if (-not (Test-Path -LiteralPath $traceTsx)) { throw 'Existing repository tsx dependency unavailable' }
& node $traceTsx (Join-Path $PSScriptRoot 'entity-r4-r1-cli.ts') @CliArgs
exit $LASTEXITCODE
