param(
    [Parameter(Mandatory)] [string] $Installer,
    [Parameter(Mandatory)] [string] $ScratchDirectory,
    [string] $SourceDirectory = (Get-Location).Path
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes

function New-ButtonCondition([string[]] $Names) {
    $nameConditions = foreach ($name in $Names) {
        [System.Windows.Automation.PropertyCondition]::new(
            [System.Windows.Automation.AutomationElement]::NameProperty, $name)
    }
    $buttonType = [System.Windows.Automation.PropertyCondition]::new(
        [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
        [System.Windows.Automation.ControlType]::Button)
    $anyName = [System.Windows.Automation.OrCondition]::new([System.Windows.Automation.Condition[]]$nameConditions)
    [System.Windows.Automation.AndCondition]::new($buttonType, $anyName)
}

function Wait-ForButton($Application, $Condition, [string] $Description) {
    $timeout = [Diagnostics.Stopwatch]::StartNew()
    while ($timeout.Elapsed.TotalSeconds -lt 75) {
        $Application.Refresh()
        if ($Application.HasExited) {
            throw "Szhimatar exited with code $($Application.ExitCode) while waiting for $Description."
        }
        if ($Application.MainWindowHandle -ne [IntPtr]::Zero) {
            try {
                $window = [System.Windows.Automation.AutomationElement]::FromHandle($Application.MainWindowHandle)
                $button = $window.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $Condition)
                if ($button -and $button.Current.IsEnabled) { return $button }
            } catch [System.Windows.Automation.ElementNotAvailableException] {
                # The webview can replace controls while React updates the queue.
            }
        }
        Start-Sleep -Milliseconds 400
    }
    throw "Timed out waiting for $Description in Szhimatar."
}

$translations = foreach ($language in @('ru', 'en')) {
    Get-Content -LiteralPath (Join-Path $SourceDirectory "src/lang/$language.json") -Encoding utf8 -Raw | ConvertFrom-Json
}
$start = New-ButtonCondition -Names $translations.main.start
$completed = New-ButtonCondition -Names $translations.queue.show

$scratch = [IO.Path]::GetFullPath($ScratchDirectory)
$caseDirectory = Join-Path $scratch ([guid]::NewGuid().ToString('N'))
$diagnostics = Join-Path $scratch 'diagnostics'
New-Item -ItemType Directory -Force -Path $caseDirectory, $diagnostics | Out-Null
$installDirectory = Join-Path $caseDirectory 'installed'

$installerPath = (Resolve-Path -LiteralPath $Installer).Path
# NSIS requires /D to be the last argument and the destination to be unquoted.
$setup = Start-Process -FilePath $installerPath -ArgumentList "/S /D=$installDirectory" -WindowStyle Hidden -Wait -PassThru
if ($setup.ExitCode -ne 0) { throw "The NSIS installer exited with code $($setup.ExitCode)." }
$executable = Join-Path $installDirectory 'Szhimatar.exe'
if (-not (Test-Path -LiteralPath $executable -PathType Leaf)) { throw "The installer did not create $executable." }

$clip = Join-Path $caseDirectory 'source.mp4'
& ffmpeg.exe -hide_banner -loglevel error -nostdin -f lavfi -i 'testsrc2=size=320x180:rate=30' `
    -f lavfi -i 'sine=frequency=440:sample_rate=48000' -t 2 -c:v libx264 -pix_fmt yuv420p -c:a aac $clip
if ($LASTEXITCODE -ne 0) { throw 'FFmpeg failed to generate the test clip.' }

$launch = [Diagnostics.ProcessStartInfo]::new($executable)
$launch.WorkingDirectory = $installDirectory
$launch.UseShellExecute = $false
$launch.Environment['WEBVIEW2_USER_DATA_FOLDER'] = Join-Path $caseDirectory 'webview'
# Passing the clip on the command line uses the same import path as Explorer's context menu.
$launch.ArgumentList.Add($clip)
$application = [Diagnostics.Process]::Start($launch)
try {
    $startButton = Wait-ForButton $application $start 'the Start button to become enabled after import'
    $startButton.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
    Wait-ForButton $application $completed 'the Show button on the completed export' | Out-Null

    $exports = @(Get-ChildItem -LiteralPath $caseDirectory -File -Filter '*.mp4' |
        Where-Object { $_.FullName -ne $clip })
    if ($exports.Count -ne 1) { throw "Expected one exported MP4, found $($exports.Count)." }

    $probeFile = Join-Path $diagnostics 'ffprobe.json'
    & ffprobe.exe -v error -count_frames -show_entries 'format=format_name,duration:stream=codec_type,codec_name,nb_read_frames' `
        -of json $exports[0].FullName | Set-Content -LiteralPath $probeFile -Encoding utf8
    if ($LASTEXITCODE -ne 0) { throw 'FFprobe could not read the exported MP4.' }
    $probe = Get-Content -LiteralPath $probeFile -Raw | ConvertFrom-Json
    $video = @($probe.streams | Where-Object { $_.codec_type -eq 'video' })
    $audio = @($probe.streams | Where-Object { $_.codec_type -eq 'audio' })
    $duration = [double]::Parse($probe.format.duration, [Globalization.CultureInfo]::InvariantCulture)
    if (($probe.format.format_name -split ',') -notcontains 'mp4' -or
        $video.Count -ne 1 -or $video[0].codec_name -ne 'h264' -or $video[0].nb_read_frames -notmatch '^[1-9][0-9]*$' -or
        $audio.Count -ne 1 -or $audio[0].codec_name -ne 'aac' -or $audio[0].nb_read_frames -notmatch '^[1-9][0-9]*$' -or
        $duration -lt 1.8 -or $duration -gt 2.2) {
        throw "Unexpected export format: $(Get-Content -LiteralPath $probeFile -Raw)"
    }
    Write-Output "Verified $($exports[0].Name): H.264 and AAC, $duration seconds."
} catch {
    $logDirectory = Join-Path ([Environment]::GetFolderPath('UserProfile')) '.szhimatar/logs'
    Get-ChildItem -LiteralPath $logDirectory -File -ErrorAction SilentlyContinue |
        Sort-Object LastWriteTime -Descending | Select-Object -First 4 |
        Copy-Item -Destination $diagnostics -ErrorAction SilentlyContinue
    throw
} finally {
    if (-not $application.HasExited) {
        $application.Kill()
        $application.WaitForExit(5000) | Out-Null
    }
    $application.Dispose()
}
