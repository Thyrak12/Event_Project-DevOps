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
$requiredJobs = @('event-service', 'task-service', 'notification-service', 'user-service', 'prometheus')
foreach ($job in $requiredJobs) {
    $target = $targets | Where-Object { $_.labels.job -eq $job }
    if (-not $target) { throw "Prometheus target '$job' was not found." }
    Assert-Equal $target.health 'up' "Prometheus target '$job' is not healthy"
}

Write-Host 'Checking request correlation and log ingestion...'
$requestId = 'observability-smoke-' + [guid]::NewGuid().ToString()
function New-TestAccount([string]$Name) {
    $identity = @{ name = $Name; email = "$([guid]::NewGuid())@example.test"; password = [guid]::NewGuid().ToString() } | ConvertTo-Json
    return (Invoke-RestMethod "$BaseUrl/api/auth/register" -Method Post -ContentType 'application/json' -Body $identity).data
}
$owner = New-TestAccount 'Observability owner'
$headers = @{ 'X-Request-ID' = $requestId; Authorization = "Bearer $($owner.accessToken)" }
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
    Write-Host 'Checking that a task assignment survives a Notification Service outage...'
    $recipient = New-TestAccount 'Observability recipient'
    $invite = @{ userId = $recipient.user.id; role = 'MEMBER' } | ConvertTo-Json
    Invoke-RestMethod "$BaseUrl/api/events/$eventId/members" -Method Post -Headers $headers -ContentType 'application/json' -Body $invite | Out-Null
    $failureId = 'observability-failure-' + [guid]::NewGuid().ToString()
    try {
        Invoke-Compose @('stop', 'notification-service')
        $taskPayload = @{
            eventId = $eventId
            title = 'Stored while notifications are unavailable'
            assigneeId = $recipient.user.id
            priority = 'HIGH'
        } | ConvertTo-Json
        $taskHeaders = @{ 'X-Request-ID' = $failureId; Authorization = "Bearer $($owner.accessToken)" }
        $task = (Invoke-RestMethod "$BaseUrl/api/tasks" -Method Post -Headers $taskHeaders -ContentType 'application/json' -Body $taskPayload).data.task
        Wait-ForLokiLog $failureId | Out-Null
    }
    finally {
        Invoke-Compose @('up', '-d', '--wait', 'notification-service') | Out-Host
    }
    $recipientHeaders = @{ Authorization = "Bearer $($recipient.accessToken)" }
    $delivered = $false
    for ($attempt = 0; $attempt -lt 20 -and -not $delivered; $attempt++) {
        try {
            $inbox = (Invoke-RestMethod "$BaseUrl/api/notifications" -Headers $recipientHeaders).data
            $delivered = [bool]($inbox | Where-Object { $_.relatedTaskId -eq $task.id -and $_.type -eq 'TASK_ASSIGNED' })
        } catch {
            if ($attempt -eq 19) { throw }
        }
        if (-not $delivered) { Start-Sleep -Seconds 1 }
    }
    Assert-Equal $delivered $true 'The saved assignment did not reach the recipient after service recovery'
}
Invoke-WebRequest "$BaseUrl/api/events/$eventId" -Method Delete -Headers $headers -UseBasicParsing | Out-Null

Write-Host 'Observability smoke test passed.'
