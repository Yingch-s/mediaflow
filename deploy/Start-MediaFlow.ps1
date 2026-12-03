#Requires -Version 7.0
param(
    [switch] $Benchmark,
    [switch] $StudioTest,
    [switch] $SkipBuild,
    [string] $DataRoot = (Join-Path $PSScriptRoot '../.mediaflow-data')
)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$DataRoot = [IO.Path]::GetFullPath($DataRoot)
$project = 'mediaflow-release'
$apiPort = 18100
$minioPort = 19020
$webPort = 18101
$prometheusPort = 19110
$liveIcePort = 18209
$profile = 'local'
if ($Benchmark -and $StudioTest) {
    throw 'Choose either Benchmark or StudioTest.'
}
if ($Benchmark) {
    $project = 'mediaflow-release-bench'
    $apiPort = 18102
    $minioPort = 19022
    $profile = 'benchmark'
} elseif ($StudioTest) {
    $project = 'mediaflow-release-test'
    $apiPort = 18104
    $minioPort = 19023
    $webPort = 18103
    $prometheusPort = 19111
    $liveIcePort = 18210
}

$null = New-Item -ItemType Directory -Path $DataRoot -Force
$envFile = Join-Path $DataRoot "$project.env"
function New-MediaFlowSecret {
    [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(24)).ToLowerInvariant()
}
if (-not (Test-Path -LiteralPath $envFile)) {
    @"
MEDIAFLOW_DB_PASSWORD=$(New-MediaFlowSecret)
MEDIAFLOW_DB_ROOT_PASSWORD=$(New-MediaFlowSecret)
MEDIAFLOW_S3_ACCESS_KEY=mediaflow-local
MEDIAFLOW_S3_SECRET_KEY=$(New-MediaFlowSecret)
MEDIAFLOW_CREATOR_PASSWORD=$(New-MediaFlowSecret)
MEDIAFLOW_VIEWER_PASSWORD=$(New-MediaFlowSecret)
MEDIAFLOW_API_PORT=$apiPort
MEDIAFLOW_MINIO_PORT=$minioPort
MEDIAFLOW_WEB_PORT=$webPort
MEDIAFLOW_PROFILE=$profile
"@ | Set-Content -LiteralPath $envFile -Encoding utf8
}

if (-not $Benchmark) {
    $projectSettings = Get-Content -Raw -LiteralPath $envFile
    if ($projectSettings -notmatch '(?m)^MEDIAFLOW_ADMIN_PASSWORD=[^\r\n]+\r?$') {
        Add-Content -LiteralPath $envFile -Value "`nMEDIAFLOW_ADMIN_PASSWORD=$(New-MediaFlowSecret)" -Encoding utf8
    }
    if ($projectSettings -notmatch '(?m)^MEDIAFLOW_PROMETHEUS_TOKEN=[^\r\n]+\r?$') {
        Add-Content -LiteralPath $envFile -Value "`nMEDIAFLOW_PROMETHEUS_TOKEN=$(New-MediaFlowSecret)" -Encoding utf8
    }
    if ($projectSettings -notmatch '(?m)^MEDIAFLOW_PROMETHEUS_PORT=[^\r\n]+\r?$') {
        Add-Content -LiteralPath $envFile -Value "`nMEDIAFLOW_PROMETHEUS_PORT=$prometheusPort" -Encoding utf8
    }
    if ($projectSettings -notmatch '(?m)^MEDIAFLOW_LIVE_KEY=[^\r\n]+\r?$') {
        Add-Content -LiteralPath $envFile -Value "`nMEDIAFLOW_LIVE_KEY=$(New-MediaFlowSecret)" -Encoding utf8
    }
    if ($projectSettings -notmatch '(?m)^MEDIAFLOW_LIVE_ICE_PORT=[^\r\n]+\r?$') {
        Add-Content -LiteralPath $envFile -Value "`nMEDIAFLOW_LIVE_ICE_PORT=$liveIcePort" -Encoding utf8
    }
}

$composeFile = Join-Path $PSScriptRoot 'compose.yml'
$composeArgs = @('compose', '--file', $composeFile, '--env-file', $envFile, '--project-name', $project)
if (-not $Benchmark) {
    $composeArgs += @('--profile', 'studio', '--profile', 'monitoring')
}
Push-Location (Split-Path -Parent $PSScriptRoot)
try {
    docker @composeArgs config --quiet
    if (-not $SkipBuild) {
        if ($IsWindows) {
            .\mvnw.cmd -B -ntp verify
        } else {
            sh ./mvnw -B -ntp verify
        }
        if (-not $Benchmark) {
            $npmCache = Join-Path $DataRoot 'tools/npm-cache'
            npm --prefix apps/web ci --cache $npmCache --no-audit --no-fund
            npm --prefix apps/web/vibely ci --cache $npmCache --no-audit --no-fund
            npm --prefix apps/web run build
        }
        docker @composeArgs build
    }
    docker @composeArgs up --detach --wait --wait-timeout 180 --no-build
} finally {
    Pop-Location
}

Write-Output "Local configuration: $envFile"
if (-not $Benchmark) {
    Write-Output "Studio: http://127.0.0.1:$webPort"
}
