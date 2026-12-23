# agy-plus: one-step installer for Windows.
#
#   Install or update (in PowerShell; administrator rights are not needed):
#     irm https://raw.githubusercontent.com/prefusify/agy-plus/main/install.ps1 | iex
#   Show the status:
#     & ([scriptblock]::Create((irm https://raw.githubusercontent.com/prefusify/agy-plus/main/install.ps1))) status
#   Remove (add --purge at the end to delete the settings and logs too):
#     & ([scriptblock]::Create((irm https://raw.githubusercontent.com/prefusify/agy-plus/main/install.ps1))) uninstall
#
# What "install" does, in this order:
#   1. Looks for Node.js 18 or later. If there is none, it downloads the official Node.js
#      build from nodejs.org into the agy-plus data folder and checks its SHA-256 against
#      the value written in this file. Nothing is installed system-wide.
#   2. Downloads agy-plus from GitHub (or uses the folder this script is in).
#   3. Runs "agy-plus install": copies the program and node.exe into the data folder,
#      registers the Task Scheduler task "agy-plus" that starts it at every login, and sets
#      three user environment variables.
#   4. Says how to reach the settings page: it is inside Antigravity, under Settings > AGY Plus,
#      after Antigravity was restarted once.
#
# The data folder is %LOCALAPPDATA%\agy-plus. This script writes nowhere else, apart from the
# task and the variables that agy-plus itself registers.
#
# The encoding of this file. "irm | iex" reads it as UTF-8 (GitHub says so in the response).
# Windows PowerShell 5.1 reads a script file without a byte-order mark in the legacy code page
# of the system instead, and a byte-order mark would make "irm | iex" fail on the first line.
# The file therefore has no byte-order mark, and every character outside ASCII sits in the
# here-string $ZhText: it ends only at a line that starts with '@, so text read in the wrong
# code page cannot end it early. When it was read that way, it is read again from the file.
# test/windows.test.mjs checks these rules.
#
# Everything runs inside one script block, so that "irm | iex" leaves no functions or variables
# behind in the window. The script never calls exit there: that would close the window.

& {
  # Read before strict mode is on: through "irm | iex" there is no script file, and the variable is not set.
  $ScriptFile = $PSCommandPath
  Set-StrictMode -Version 2.0
  $ErrorActionPreference = 'Stop'
  # The progress bar of Invoke-WebRequest makes downloads many times slower in PowerShell 5.1.
  $ProgressPreference = 'SilentlyContinue'

  $Repo = 'prefusify/agy-plus'
  $Branch = 'main'
  $TaskName = 'agy-plus'
  $MinNodeMajor = 18

  # The Node.js build that is downloaded when the computer has none. The checksums are the ones
  # published in https://nodejs.org/dist/v24.22.3/SHASUMS256.txt.
  $NodeVersion = '24.22.3'
  $NodeSha256 = @{
    'x64'   = 'e612af99f626ab415ea225af6bce5c971feb448cb5cae250bb1c3fa50c5f7d9f'
    'arm64' = 'b3cc74a295b39d4f273271e96f58c06dd2b35757ca12abec64c7d0598b434f14'
  }

  $LocalAppData = if ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { Join-Path $HOME 'AppData\Local' }
  $DataDir = if ($env:AGY_PLUS_HOME) { $env:AGY_PLUS_HOME } else { Join-Path $LocalAppData 'agy-plus' }
  $RuntimeDir = Join-Path $DataDir 'runtime'
  $AppScript = Join-Path $DataDir 'app\bin\agy-plus.mjs'
  $ClientExe = Join-Path $LocalAppData 'Programs\Antigravity\Antigravity.exe'
  $OneLiner = "& ([scriptblock]::Create((irm https://raw.githubusercontent.com/$Repo/$Branch/install.ps1)))"
  $Stopped = 'agy-plus: stopped'
  $Work = $null

  # ---- messages ---------------------------------------------------------------------------

  # One message per line, "name=text"; {0}, {1} are filled in. The first line tells whether the
  # text was read in the right encoding.
  $ZhText = @'
check=中文
error=错误：{0}
installing=正在安装 agy-plus……
node-download=没有找到 Node.js {0} 或更新的版本。正在下载官方的 Node.js {1}（约 36 MB），只放进 agy-plus 自己的文件夹：
node-download-failed=下载 Node.js 失败（{0}）。请检查网络后重试。
node-checksum=下载到的 Node.js 校验值不对，已停止安装，没有运行它。预期 {0}，实际 {1}。
node-unpack-failed=解压 Node.js 失败（{0}）。
node-broken=下载的 Node.js 在这台电脑上运行不了。
write-failed=写不进文件夹 {0}（{1}）。
source-bad=AGY_PLUS_SOURCE 指的文件夹里没有 agy-plus。
source-download=正在从 GitHub 下载 agy-plus……
source-download-failed=下载 agy-plus 失败（{0}）。请检查网络后重试。
source-unpack-failed=解压 agy-plus 失败。
source-incomplete=下载到的文件不完整。
install-failed=安装没有成功，原因见上面的输出。
no-client=提示：没有在 {0} 找到 Antigravity。装好 Antigravity 之后，本工具才有作用。
done=安装完成。agy-plus 已经在运行，以后每次登录会自动启动。
next=接下来：
step1=  1. 退出 Antigravity，再从开始菜单或任务栏重新打开它（已经开着的窗口里还没有设置页）。
step2=  2. 在 Antigravity 里打开「设置」，左侧「System」分组末尾是 AGY Plus，在那里选要开的功能。
step3=  3. 按页面上的提示重启 Antigravity，功能就生效了。
how-to-remove=要卸载，在 PowerShell 里运行：
not-installed=agy-plus 还没有安装。请先运行安装命令。
client-running=Antigravity 还在运行。请退出并重新打开它，否则它连不上服务器。
skills-left1=有内置技能没能放回，仍保留在：{0}
skills-left2=请退出 Antigravity，再把里面的文件夹移到：{0}
task-left=计划任务 {0} 没能删除（它是在管理员窗口里登记的）。请打开管理员 PowerShell 窗口，再运行一次卸载命令。
removed=agy-plus 已卸载。
kept=你选过的功能还保留在这个文件夹里，重新安装后会恢复：
how-to-purge=想连它一起删掉，运行：
stale1=在 agy-plus 开着的时候打开的程序（例如 PowerShell 窗口）还带着它的设置。
stale2=如果你用命令行的 agy，请把这些窗口关掉再重新打开，然后再使用。
other-account=这个 PowerShell 窗口是以另一个账户（{0}）的身份运行的。请在你自己账户的普通 PowerShell 窗口里运行本命令。
bad-home=AGY_PLUS_HOME 指向了不能用作数据文件夹的位置。
not-windows=这个脚本只用于 Windows。macOS 请用 install.sh。
old-windows=需要 Windows 10 1809 或更新的版本。
bad-arch=不支持这种处理器（{0}）。需要 64 位的 Windows。
usage=用法：install.ps1 [install | status | uninstall [--purge]]
unknown-argument=不认识的参数：{0}
'@

  $EnText = @'
error=Error: {0}
installing=Installing agy-plus...
node-download=Node.js {0} or later was not found. Downloading the official Node.js {1} (about 36 MB) into the agy-plus folder only:
node-download-failed=could not download Node.js ({0}). Check the network and try again.
node-checksum=the downloaded Node.js has the wrong checksum. Nothing was run. Expected {0}, got {1}.
node-unpack-failed=could not unpack Node.js ({0}).
node-broken=the downloaded Node.js does not run on this computer.
write-failed=could not write to {0} ({1}).
source-bad=AGY_PLUS_SOURCE does not hold agy-plus.
source-download=Downloading agy-plus from GitHub...
source-download-failed=could not download agy-plus ({0}). Check the network and try again.
source-unpack-failed=could not unpack agy-plus.
source-incomplete=the download is incomplete.
install-failed=the installation failed. See the output above.
no-client=Note: Antigravity was not found in {0}. agy-plus does nothing until it is installed.
done=Done. agy-plus is running and starts at every login.
next=Next:
step1=  1. Quit Antigravity and open it again from the Start menu or the taskbar (a window that is already open does not have the page yet).
step2=  2. In Antigravity, open Settings. AGY Plus is at the end of the System section on the left; choose your features there.
step3=  3. Restart Antigravity when the page asks you to. The features are then on.
how-to-remove=To remove agy-plus, run this in PowerShell:
not-installed=agy-plus is not installed. Run the install command first.
client-running=Antigravity is still running. Quit and reopen it, or it cannot reach its servers.
skills-left1=Some builtin skills could not be put back. They are kept in: {0}
skills-left2=Quit Antigravity and move the folders in it into: {0}
task-left=the task "{0}" could not be removed (it was registered from an administrator window). Open PowerShell as administrator and run the uninstall command again.
removed=agy-plus was removed.
kept=The features you chose are kept in this folder and come back after a new install:
how-to-purge=To delete it too, run:
stale1=Programs that were opened while agy-plus was on (PowerShell windows, for example) still carry its settings.
stale2=If you use the agy command line, close those windows and open them again before you use it.
other-account=this PowerShell window runs as another account ({0}). Run this command in a normal PowerShell window of your own account.
bad-home=AGY_PLUS_HOME names a folder that cannot be the data folder.
not-windows=this script is for Windows. On macOS, use install.sh.
old-windows=agy-plus needs Windows 10 version 1809 or later.
bad-arch=this processor ({0}) is not supported. agy-plus needs 64-bit Windows.
usage=Usage: install.ps1 [install | status | uninstall [--purge]]
unknown-argument=unknown argument: {0}
'@

  function Read-Messages([string]$Text) {
    $table = @{}
    foreach ($line in ($Text -split "\r?\n")) {
      $at = $line.IndexOf('=')
      if ($at -gt 0) { $table[$line.Substring(0, $at)] = $line.Substring($at + 1) }
    }
    return $table
  }

  # Chinese when Windows shows Chinese, and the Chinese text could be read.
  $Zh = $false
  if ([Globalization.CultureInfo]::CurrentUICulture.Name -like 'zh*') {
    $check = [string][char]0x4E2D + [char]0x6587
    $ZhMessages = Read-Messages $ZhText
    if ($ZhMessages['check'] -ne $check -and $ScriptFile) {
      $found = [regex]::Match([IO.File]::ReadAllText($ScriptFile, [Text.Encoding]::UTF8), "(?s)\`$ZhText = @'\r?\n(.*?)\r?\n'@")
      if ($found.Success) { $ZhMessages = Read-Messages $found.Groups[1].Value }
    }
    $Zh = $ZhMessages['check'] -eq $check
  }
  $Messages = if ($Zh) { $ZhMessages } else { Read-Messages $EnText }

  # The message $Name, with the values after it filled in.
  function Get-Message([string]$Name) {
    if ($args.Count -gt 0) { return $Messages[$Name] -f $args }
    return $Messages[$Name]
  }

  function Say([string]$Name) {
    Write-Host (Get-Message $Name @args)
  }

  # Prints the reason and ends the script (through the catch at the bottom).
  function Stop-Here([string]$Name) {
    Write-Host (Get-Message 'error' (Get-Message $Name @args)) -ForegroundColor Red
    throw $Stopped
  }

  # ---- running programs -------------------------------------------------------------------

  # One argument in the form Windows splits command lines by (CommandLineToArgvW).
  function Format-Argument([string]$Text) {
    if ($Text.Length -gt 0 -and $Text -notmatch '[\s"]') { return $Text }
    return '"' + (($Text -replace '(\\*)"', '$1$1\"') -replace '(\\+)$', '$1$1') + '"'
  }

  # Runs a program without a window. Returns its exit code and its output (both streams).
  function Invoke-Captured([string]$File, [string[]]$Arguments) {
    $info = New-Object System.Diagnostics.ProcessStartInfo
    $info.FileName = $File
    $info.Arguments = @($Arguments | ForEach-Object { Format-Argument $_ }) -join ' '
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    $info.StandardOutputEncoding = [Text.Encoding]::UTF8
    $info.StandardErrorEncoding = [Text.Encoding]::UTF8
    $process = [Diagnostics.Process]::Start($info)
    $out = $process.StandardOutput.ReadToEndAsync()
    $err = $process.StandardError.ReadToEndAsync()
    $process.WaitForExit()
    return [pscustomobject]@{ Code = $process.ExitCode; Output = ($out.Result + $err.Result).TrimEnd() }
  }

  # Runs a program in this window, its output going straight to the window. Returns its exit code.
  function Invoke-Live([string]$File, [string[]]$Arguments) {
    $info = New-Object System.Diagnostics.ProcessStartInfo
    $info.FileName = $File
    $info.Arguments = @($Arguments | ForEach-Object { Format-Argument $_ }) -join ' '
    $info.UseShellExecute = $false
    $process = [Diagnostics.Process]::Start($info)
    $process.WaitForExit()
    return $process.ExitCode
  }

  function Test-Inside([string]$Path, [string]$Folder) {
    $full = [IO.Path]::GetFullPath($Path)
    $root = [IO.Path]::GetFullPath($Folder).TrimEnd('\') + '\'
    return $full.StartsWith($root, [StringComparison]::OrdinalIgnoreCase)
  }

  # ---- Node.js ----------------------------------------------------------------------------

  # True when the file is a Node.js of a supported version.
  function Test-Node([string]$Path) {
    if (-not $Path -or -not (Test-Path -LiteralPath $Path -PathType Leaf)) { return $false }
    try { $result = Invoke-Captured $Path @('-p', 'parseInt(process.versions.node)') } catch { return $false }
    $major = 0
    return ($result.Code -eq 0 -and [int]::TryParse($result.Output.Trim(), [ref]$major) -and $major -ge $MinNodeMajor)
  }

  # The path of a usable Node.js, or $null.
  function Find-Node {
    $candidates = @(Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | ForEach-Object { $_.Path })
    if ($env:ProgramFiles) { $candidates += Join-Path $env:ProgramFiles 'nodejs\node.exe' }
    $candidates += Join-Path $RuntimeDir 'node.exe'
    foreach ($candidate in $candidates) {
      if (Test-Node $candidate) { return $candidate }
    }
    return $null
  }

  # Downloads the pinned Node.js into the data folder and returns its path.
  function Get-PinnedNode([string]$Arch) {
    $name = "node-v$NodeVersion-win-$Arch"
    $mirror = if ($env:AGY_PLUS_NODE_MIRROR) { $env:AGY_PLUS_NODE_MIRROR.TrimEnd('/') } else { 'https://nodejs.org/dist' }
    $url = "$mirror/v$NodeVersion/$name.zip"
    $file = Join-Path $Work "$name.zip"
    Say 'node-download' $MinNodeMajor $NodeVersion
    Write-Host "  $url"
    try {
      Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $file
    } catch {
      Stop-Here 'node-download-failed' $_.Exception.Message
    }

    $expected = $NodeSha256[$Arch]
    $actual = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actual -ne $expected) { Stop-Here 'node-checksum' $expected $actual }

    # Only node.exe and its license are taken from the archive.
    $unpacked = Join-Path $Work 'node'
    $parts = @('node.exe', 'LICENSE')
    try {
      New-Item -ItemType Directory -Path $unpacked -Force | Out-Null
      Add-Type -AssemblyName System.IO.Compression.FileSystem
      $zip = [IO.Compression.ZipFile]::OpenRead($file)
      try {
        foreach ($part in $parts) {
          $entry = $zip.GetEntry("$name/$part")
          if (-not $entry) { throw "$part is not in the archive" }
          [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, (Join-Path $unpacked $part), $true)
        }
      } finally {
        $zip.Dispose()
      }
    } catch {
      Stop-Here 'node-unpack-failed' $_.Exception.Message
    }
    if (-not (Test-Node (Join-Path $unpacked 'node.exe'))) { Stop-Here 'node-broken' }

    # agy-plus install uses runtime\node.exe as it is, without copying it again.
    try {
      New-Item -ItemType Directory -Path $RuntimeDir -Force | Out-Null
      foreach ($part in $parts) {
        Move-Item -LiteralPath (Join-Path $unpacked $part) -Destination (Join-Path $RuntimeDir $part) -Force
      }
    } catch {
      Stop-Here 'write-failed' $RuntimeDir $_.Exception.Message
    }
    return (Join-Path $RuntimeDir 'node.exe')
  }

  # The Node.js that the task starts, when it is still there.
  function Get-TaskNode {
    $task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    if (-not $task) { return $null }
    foreach ($action in @($task.Actions)) {
      if ($action.Arguments -match '^--headless "([^"]+)"' -and (Test-Node $Matches[1])) { return $Matches[1] }
    }
    return $null
  }

  # ---- the program ------------------------------------------------------------------------

  # The folder that holds the agy-plus source to install from.
  function Get-Source {
    if ($env:AGY_PLUS_SOURCE) {
      if (-not (Test-Path -LiteralPath (Join-Path $env:AGY_PLUS_SOURCE 'bin\agy-plus.mjs'))) { Stop-Here 'source-bad' }
      return $env:AGY_PLUS_SOURCE
    }
    # The folder this script lies in, when it is run as a file from a clone.
    if ($ScriptFile) {
      $here = Split-Path -Parent $ScriptFile
      if ((Test-Path -LiteralPath (Join-Path $here 'bin\agy-plus.mjs')) -and (Test-Path -LiteralPath (Join-Path $here 'package.json'))) { return $here }
    }

    $url = "https://github.com/$Repo/archive/refs/heads/$Branch.zip"
    $file = Join-Path $Work 'agy-plus.zip'
    Say 'source-download'
    try {
      Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $file
    } catch {
      Stop-Here 'source-download-failed' $_.Exception.Message
    }
    $unpacked = Join-Path $Work 'src'
    try {
      Add-Type -AssemblyName System.IO.Compression.FileSystem
      [IO.Compression.ZipFile]::ExtractToDirectory($file, $unpacked)
    } catch {
      Stop-Here 'source-unpack-failed'
    }
    # GitHub puts everything into one folder named after the repository and the branch.
    $top = @(Get-ChildItem -LiteralPath $unpacked -Directory)
    if ($top.Count -ne 1 -or -not (Test-Path -LiteralPath (Join-Path $top[0].FullName 'bin\agy-plus.mjs'))) { Stop-Here 'source-incomplete' }
    return $top[0].FullName
  }

  function Install-AgyPlus([string]$Arch) {
    Say 'installing'
    $node = Find-Node
    if (-not $node) { $node = Get-PinnedNode $Arch }
    $source = Get-Source

    $result = Invoke-Captured $node @((Join-Path $source 'bin\agy-plus.mjs'), 'install')
    if ($result.Code -ne 0) {
      if ($result.Output) { Write-Host $result.Output }
      Stop-Here 'install-failed'
    }

    if (-not (Test-Path -LiteralPath $ClientExe)) { Say 'no-client' (Split-Path -Parent $ClientExe) }
    Write-Host ''
    Say 'done'
    Say 'next'
    Say 'step1'
    Say 'step2'
    Say 'step3'
    Write-Host ''
    Say 'how-to-remove'
    Write-Host "  $OneLiner uninstall"
  }

  # ---- status -----------------------------------------------------------------------------

  # Runs one command of the installed program. Installs nothing and restarts nothing.
  function Invoke-Installed([string[]]$Arguments) {
    $node = Get-TaskNode
    if (-not $node) { $node = Find-Node }
    if (-not $node -or -not (Test-Path -LiteralPath $AppScript)) { Stop-Here 'not-installed' }
    Invoke-Live $node (@($AppScript) + $Arguments) | Out-Null
  }

  # ---- removal ----------------------------------------------------------------------------

  function Test-ClientRunning {
    $folder = Split-Path -Parent $ClientExe
    $found = @(Get-Process -Name Antigravity -ErrorAction SilentlyContinue | Where-Object { $_.Path -and (Test-Inside $_.Path $folder) })
    return $found.Count -gt 0
  }

  # Used only when the program itself can no longer run: remove the task, stop the daemon,
  # clear the variables that still point at our ports, put the builtin skills back, and
  # remove the files.
  function Remove-ByHand([bool]$Purge) {
    $ErrorActionPreference = 'Continue'
    Disable-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue | Out-Null
    Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
    $taskLeft = [bool](Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue)
    $app = Join-Path $DataDir 'app'
    Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
      Where-Object { $_.CommandLine -and $_.CommandLine.Contains($app) -and $_.CommandLine.Contains(' daemon') } |
      ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }

    # The ports in config.json, else the default ones.
    $ports = @{ cloudcode = 47931; aicode = 47932; devui = 47933 }
    try {
      $saved = (Get-Content -LiteralPath (Join-Path $DataDir 'config.json') -Raw -ErrorAction Stop | ConvertFrom-Json).ports
      foreach ($name in @($ports.Keys)) {
        $property = $saved.PSObject.Properties[$name]
        $port = 0
        if ($property -and [int]::TryParse([string]$property.Value, [ref]$port) -and $port -ge 1024 -and $port -le 65535) { $ports[$name] = $port }
      }
    } catch { }
    $ours = [ordered]@{
      CLOUD_CODE_URL      = "http://127.0.0.1:$($ports['cloudcode'])"
      AICODE_ENDPOINT_URL = "http://127.0.0.1:$($ports['aicode'])"
      AGY_DEV_UI_URL      = "http://127.0.0.1:$($ports['devui'])"
    }
    foreach ($name in $ours.Keys) {
      if ([Environment]::GetEnvironmentVariable($name, 'User') -eq $ours[$name]) {
        [Environment]::SetEnvironmentVariable($name, $null, 'User')
      }
    }

    # A skill folder is moved back, never copied and deleted: one that cannot be moved (a file
    # in it is in use) stays in the backup, and the data folder then stays too.
    $builtin = if ($env:AGY_BUILTIN_DIR) { $env:AGY_BUILTIN_DIR } else { Join-Path $HOME '.gemini\antigravity\builtin' }
    $backup = Join-Path $DataDir 'skills-backup'
    $skillsLeft = $false
    if ((Test-Path -LiteralPath $backup) -and (Test-Path -LiteralPath $builtin)) {
      $skills = Join-Path $builtin 'skills'
      New-Item -ItemType Directory -Path $skills -Force | Out-Null
      foreach ($folder in @(Get-ChildItem -LiteralPath $backup -Directory)) {
        $target = Join-Path $skills $folder.Name
        try {
          # The app has unpacked the folder again: the backup is not needed.
          if (Test-Path -LiteralPath $target) { Remove-Item -LiteralPath $folder.FullName -Recurse -Force -ErrorAction Stop }
          else { Move-Item -LiteralPath $folder.FullName -Destination $target -ErrorAction Stop }
        } catch {
          $skillsLeft = $true
        }
      }
      if ($skillsLeft) {
        Say 'skills-left1' $backup
        Say 'skills-left2' $skills
      } else {
        Remove-Item -LiteralPath $backup -Recurse -Force -ErrorAction SilentlyContinue
      }
    }
    foreach ($folder in @($app, "$app.new", "$app.old")) { Remove-Item -LiteralPath $folder -Recurse -Force -ErrorAction SilentlyContinue }
    if ($Purge -and -not $skillsLeft) { Remove-Item -LiteralPath $DataDir -Recurse -Force -ErrorAction SilentlyContinue }
    if (Test-ClientRunning) { Say 'client-running' }
    # Said last: the variables are cleared and the daemon is stopped, but the task is still there.
    if ($taskLeft) { Stop-Here 'task-left' $TaskName }
  }

  function Uninstall-AgyPlus([string[]]$Options) {
    $purge = $Options -contains '--purge'
    $byHand = $false
    $node = Get-TaskNode
    if (-not $node) { $node = Find-Node }

    if ($node -and (Test-Path -LiteralPath $AppScript)) {
      # Windows cannot delete a program while it runs, and uninstall deletes runtime\node.exe.
      if (Test-Inside $node $DataDir) {
        $copy = Join-Path $Work 'node.exe'
        Copy-Item -LiteralPath $node -Destination $copy
        $node = $copy
      }
      # Antigravity is restarted when it still runs through agy-plus: without that it could
      # no longer reach its servers.
      $arguments = @($AppScript, 'uninstall', '--restart-client')
      if ($purge) { $arguments += '--purge' }
      if ((Invoke-Live $node $arguments) -ne 0) {
        Remove-ByHand $purge
        $byHand = $true
      }
    } else {
      Remove-ByHand $purge
      $byHand = $true
    }
    Remove-Item -LiteralPath $RuntimeDir -Recurse -Force -ErrorAction SilentlyContinue

    Write-Host ''
    Say 'removed'
    if (-not $purge -and (Test-Path -LiteralPath $DataDir)) {
      Say 'kept'
      Write-Host "  $DataDir"
      Say 'how-to-purge'
      Write-Host "  $OneLiner uninstall --purge"
    }
    # The program says this too, in English.
    if ($Zh -or $byHand) {
      Say 'stale1'
      Say 'stale2'
    }
  }

  # ---- checks -----------------------------------------------------------------------------

  # A PowerShell window opened with the password of another account runs as that account:
  # agy-plus would then be installed for that account and never start for this one.
  function Assert-OwnAccount {
    $me = [Security.Principal.WindowsIdentity]::GetCurrent()
    if (-not (New-Object Security.Principal.WindowsPrincipal $me).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { return }
    $session = (Get-Process -Id $PID).SessionId
    $shell = @(Get-CimInstance Win32_Process -Filter "Name='explorer.exe' AND SessionId=$session" -ErrorAction SilentlyContinue) | Select-Object -First 1
    if (-not $shell) { return }
    $owner = Invoke-CimMethod -InputObject $shell -MethodName GetOwner -ErrorAction SilentlyContinue
    if (-not $owner -or $owner.ReturnValue -ne 0) { return }
    if ("$($owner.Domain)\$($owner.User)" -ne $me.Name) { Stop-Here 'other-account' $me.Name }
  }

  # uninstall --purge deletes the data folder. Refuse a folder that cannot be the one of agy-plus.
  function Assert-DataDir {
    $full = [IO.Path]::GetFullPath($DataDir).TrimEnd('\')
    $unsafe = @($HOME, $env:USERPROFILE, $LocalAppData, $env:APPDATA, $env:TEMP, [IO.Path]::GetTempPath(), $env:SystemRoot, $env:ProgramFiles) |
      Where-Object { $_ } | ForEach-Object { [IO.Path]::GetFullPath($_).TrimEnd('\') }
    if ($full.Length -le 3 -or $unsafe -contains $full) { Stop-Here 'bad-home' }
  }

  # ---- entry ------------------------------------------------------------------------------

  function Invoke-Main([object[]]$Arguments) {
    if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) { Stop-Here 'not-windows' }
    if ([Environment]::OSVersion.Version.Build -lt 17763) { Stop-Here 'old-windows' }
    $machine = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
    $arch = if ($machine -eq 'AMD64') { 'x64' } elseif ($machine -eq 'ARM64') { 'arm64' } else { $null }
    if (-not $arch) { Stop-Here 'bad-arch' $machine }
    Assert-OwnAccount
    Assert-DataDir

    $command = if ($Arguments.Count -gt 0) { [string]$Arguments[0] } else { 'install' }
    $rest = @($Arguments | Select-Object -Skip 1 | ForEach-Object { [string]$_ })
    if ($command -eq 'install') { Install-AgyPlus $arch }
    elseif ($command -eq 'status') { Invoke-Installed @('status') }
    elseif ($command -eq 'uninstall') { Uninstall-AgyPlus $rest }
    elseif (@('-h', '--help', 'help') -contains $command) { Say 'usage' }
    else { Stop-Here 'unknown-argument' $command }
  }

  $failed = $false
  # Node stops at once when OPENSSL_CONF names a file it cannot read: a removed OpenSSL leaves
  # such a variable behind, and over SSH Windows does not follow the folder links that scoop
  # makes. The variable is taken out of this window only, and put back at the end.
  $opensslConf = $env:OPENSSL_CONF
  try {
    if ($opensslConf -and -not (Test-Path -LiteralPath $opensslConf -PathType Leaf)) { Remove-Item Env:OPENSSL_CONF }
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    $Work = Join-Path ([IO.Path]::GetTempPath()) ('agy-plus-install-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
    New-Item -ItemType Directory -Path $Work | Out-Null
    Invoke-Main $args
  } catch {
    $failed = $true
    if ("$_" -ne $Stopped) { Write-Host (Get-Message 'error' $_.Exception.Message) -ForegroundColor Red }
  } finally {
    if ($opensslConf) { $env:OPENSSL_CONF = $opensslConf }
    if ($Work -and (Test-Path -LiteralPath $Work)) { Remove-Item -LiteralPath $Work -Recurse -Force -ErrorAction SilentlyContinue }
  }
  # Run as a file (powershell -File install.ps1), a failure gives a non-zero exit code.
  if ($failed -and $ScriptFile) { exit 1 }
} @args
