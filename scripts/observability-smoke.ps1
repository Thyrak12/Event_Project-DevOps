param(
    [string]$BaseUrl = 'http://127.0.0.1:8080',
    [string]$PrometheusUrl = 'http://127.0.0.1:9090',
    [string]$LokiUrl = 'http://127.0.0.1:3100',
    [string]$GrafanaUrl = 'http://127.0.0.1:3000',
    [string]$AlloyUrl = 'http://127.0.0.1:12345',
    [switch]$FailureDemo
)

$ErrorActionPreference = 'Stop'
$composeFiles = @('-f', 'compose.yaml', '-f', 'compose.observability.yaml')

if (-not $env:NOTIFICATION_INTERNAL_TOKEN) {
    $env:NOTIFICATION_INTERNAL_TOKEN = [guid]::NewGuid().ToString()
}

function Invoke-Compose([string[]]$ComposeArguments) {
    & docker compose @composeFiles @ComposeArguments
    if ($LASTEXITCODE -ne 0) {
        throw "docker compose failed with exit code $LASTEXITCODE"
    }
}

function Assert-Equal($Actual, $Expected, [string]$Message) {
    if ($Actual -ne $Expected) {
        throw "$Message. Expected '$Expected', got '$Actual'."
    }
}

function Wait-ForLokiLog([string]$RequestId) {
    $lokiQuery = '{job="eventops"} |= "' + $RequestId + '"'
    $encodedQuery = [uri]::EscapeDataString($lokiQuery)
    $url = "$LokiUrl/loki/api/v1/query_range?query=$encodedQuery&limit=10&direction=backward"
    for ($attempt = 1; $attempt -le 10; $attempt++) {
        $result = Invoke-RestMethod -Uri $url -TimeoutSec 10
        if ($result.data.result.Count -gt 0) { return $result }
        Start-Sleep -Seconds 1
    }
    throw "Loki did not receive request $RequestId within the expected time."
}

Write-Host 'Checking observability endpoints...'
Start-Sleep -Seconds 5
Assert-Equal (Invoke-WebRequest "$BaseUrl/health" -UseBasicParsing).StatusCode 200 'Gateway health check failed'
Assert-Equal (Invoke-WebRequest "$PrometheusUrl/-/ready" -UseBasicParsing).StatusCode 200 'Prometheus readiness failed'
Assert-Equal (Invoke-WebRequest "$LokiUrl/ready" -UseBasicParsing).StatusCode 200 'Loki readiness failed'
Assert-Equal (Invoke-WebRequest "$AlloyUrl/-/ready" -UseBasicParsing).StatusCode 200 'Alloy readiness failed'
Assert-Equal (Invoke-RestMethod "$GrafanaUrl/api/health").database 'ok' 'Grafana health check failed'

Write-Host 'Checking Prometheus scrape targets...'
$targets = (Invoke-RestMethod "$PrometheusUrl/api/v1/targets").data.activeTargets
$requiredJobs = @('event-service', 'task-service', 'notification-service', 'prometheus')
foreach ($job in $requiredJobs) {
    $target = $targets | Where-Object { $_.labels.job -eq $job }
    if (-not $target) { throw "Prometheus target '$job' was not found." }
    Assert-Equal $target.health 'up' "Prometheus target '$job' is not healthy"
}

Write-Host 'Checking request correlation and log ingestion...'
$requestId = 'observability-smoke-' + [guid]::NewGuid().ToString()
$headers = @{ 'X-Request-ID' = $requestId }
$eventPayload = @{
    name = 'Observability smoke test'
    startDate = '2026-12-10T02:00:00Z'
    endDate = '2026-12-10T10:00:00Z'
} | ConvertTo-Json
$eventResponse = Invoke-WebRequest "$BaseUrl/api/events" -Method Post -Headers $headers -ContentType 'application/json' -Body $eventPayload -UseBasicParsing
Assert-Equal $eventResponse.StatusCode 201 'Event smoke request failed'
Assert-Equal $eventResponse.Headers['X-Request-ID'] $requestId 'Request ID was not propagated through Nginx'
$eventId = ($eventResponse.Content | ConvertFrom-Json).data.id
Wait-ForLokiLog $requestId | Out-Null

$metricQuery = [uri]::EscapeDataString('eventops_http_requests_total')
$metricResult = Invoke-RestMethod "$PrometheusUrl/api/v1/query?query=$metricQuery"
if ($metricResult.data.result.Count -eq 0) {
    throw 'Prometheus has not collected application request metrics.'
}

if ($FailureDemo) {
    Write-Host 'Running Notification Service failure demonstration...'
    $failureId = 'observability-failure-' + [guid]::NewGuid().ToString()
    try {
        Invoke-Compose @('stop', 'notification-service')
        $taskPayload = @{
            eventId = $eventId
            title = 'Notification failure demonstration'
            assignedTo = 'observability@example.com'
            priority = 'HIGH'
        } | ConvertTo-Json
        $taskResponse = Invoke-WebRequest "$BaseUrl/api/tasks" -Method Post -Headers @{ 'X-Request-ID' = $failureId } -ContentType 'application/json' -Body $taskPayload -UseBasicParsing
        $task = $taskResponse.Content | ConvertFrom-Json
        Assert-Equal $task.data.notificationDelivered $false 'Notification failure was not reported'
        Wait-ForLokiLog $failureId | Out-Null
        Write-Host 'Failure demonstration passed: the task was stored and notification delivery failed.'
    }
    finally {
        Invoke-Compose @('up', '-d', 'notification-service') | Out-Host
    }
}

Write-Host 'Observability smoke test passed.'
