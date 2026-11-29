param([string]$BaseUrl = 'http://127.0.0.1:8080')
$ErrorActionPreference = 'Stop'
$BaseUrl = $BaseUrl.TrimEnd('/')

function Invoke-Api($method, $path, $body) {
    $request = @{ Method = $method; Uri = "$BaseUrl$path" }
    if ($null -ne $body) {
        $request.ContentType = 'application/json'
        $request.Body = $body | ConvertTo-Json
    }
    Invoke-RestMethod @request
}

function Assert-Status($method, $path, $body, $expected) {
    try {
        Invoke-Api $method $path $body | Out-Null
    } catch {
        if ($_.Exception.Response -and [int]$_.Exception.Response.StatusCode -eq $expected) { return }
        throw
    }
    throw "Expected HTTP $expected for $method $path"
}

if ((Invoke-Api GET '/health').status -ne 'healthy') { throw 'Gateway not healthy' }
Assert-Status POST '/api/notifications/internal' @{} 404
$recipient = "demo-$([guid]::NewGuid())@example.test"
$event = (Invoke-Api POST '/api/events' @{
    name = 'EventOps demo'
    startDate = '2026-12-10T02:00:00Z'
    endDate = '2026-12-10T10:00:00Z'
}).data
$eventPath = "/api/events/$($event.id)"
$updated = Invoke-Api PUT $eventPath @{ status = 'ACTIVE' }
if ($updated.data.status -ne 'ACTIVE') { throw 'Event update failed' }
$taskBody = @{ eventId = $event.id; title = 'Prepare registration booth'; assignedTo = $recipient }
$result = (Invoke-Api POST '/api/tasks' $taskBody).data
if ($result.notificationDelivered -ne $true) { throw 'Assignment notification was not delivered' }
$taskPath = "/api/tasks/$($result.task.id)"
$status = (Invoke-Api PATCH "$taskPath/status" @{ status = 'IN_PROGRESS' }).data
if ($status.task.status -ne 'IN_PROGRESS' -or $status.notificationDelivered -ne $true) { throw 'Status update or notification failed' }
$notifications = (Invoke-Api GET "/api/notifications?recipient=$([uri]::EscapeDataString($recipient))").data
$matches = @($notifications | Where-Object { $_.relatedTaskId -eq $result.task.id })
if ($matches.Count -ne 2) { throw 'Expected two stored notifications' }
Invoke-Api PATCH "/api/notifications/$($matches[0].id)/read" | Out-Null
Invoke-Api DELETE $eventPath | Out-Null
Assert-Status GET $eventPath $null 404
Assert-Status POST '/api/tasks' $taskBody 404
if ((Invoke-Api GET $taskPath).data.id -ne $result.task.id) { throw 'Historical task was not retained' }
Invoke-Api DELETE $taskPath | Out-Null
Write-Output 'EventOps smoke test passed. Two demo notifications were retained.'
