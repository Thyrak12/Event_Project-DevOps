param([string]$BaseUrl = 'http://127.0.0.1:8080')
$ErrorActionPreference = 'Stop'
$env:EVENTOPS_TEST_URL = $BaseUrl
& node "$PSScriptRoot/e2e.mjs"
if ($LASTEXITCODE -ne 0) { throw "EventOps checks failed with exit code $LASTEXITCODE" }
