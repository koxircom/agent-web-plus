$ErrorActionPreference = 'Stop'
$helperPath = Join-Path (Split-Path -Parent $PSScriptRoot) 'bin\windows-private-config-store.ps1'
$root = Join-Path $env:USERPROFILE ('.awp-windows-acl-candidate-' + [Guid]::NewGuid().ToString('N'))
$agentDir = Join-Path $root 'agent'
$powerShell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$script:StoreLock = $null
$script:RequestId = 0

function Invoke-StoreRequest($request) {
    if (-not $script:StoreLock -or $script:StoreLock.HasExited) { throw '测试事务未持有 Windows 配置锁' }
    $script:RequestId++
    $request.id = $script:RequestId
    $script:StoreLock.StandardInput.WriteLine((ConvertTo-Json -InputObject $request -Depth 5 -Compress))
    $line = $script:StoreLock.StandardOutput.ReadLine()
    if ($null -eq $line) { throw '持锁辅助进程意外关闭输出' }
    $reply = $line | ConvertFrom-Json
    if (-not $reply.ok) {
        throw ('AWP_CONFIG_ERROR:' + $reply.error.code + ':' + $reply.error.message)
    }
    $reply.result
}

function Start-StoreLock([string]$directory, [int]$timeoutMs) {
    $start = [Diagnostics.ProcessStartInfo]::new()
    $start.FileName = $powerShell
    $start.Arguments = '-NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File "' + $helperPath + '"'
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardInput = $true
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    $start.EnvironmentVariables['AWP_CONFIG_LOCK_MODE'] = '1'
    $start.EnvironmentVariables['AWP_CONFIG_LOCK_DIR'] = $directory
    $start.EnvironmentVariables['AWP_CONFIG_LOCK_TIMEOUT_MS'] = [string]$timeoutMs
    $process = [Diagnostics.Process]::new()
    $process.StartInfo = $start
    if (-not $process.Start()) { throw '无法启动 Windows 配置锁测试进程' }
    $lineTask = $process.StandardOutput.ReadLineAsync()
    if (-not $lineTask.Wait(10000) -or $lineTask.Result -ne 'LOCKED') {
        if (-not $process.HasExited) { $process.Kill() }
        $errorText = $process.StandardError.ReadToEnd()
        throw ('Windows 配置锁未按期取得: ' + $errorText.Trim())
    }
    $process
}

function Stop-StoreLock($process) {
    $process.StandardInput.Close()
    if (-not $process.WaitForExit(10000)) { $process.Kill(); throw 'Windows 配置锁释放超时' }
    $stderr = $process.StandardError.ReadToEnd()
    if ($process.ExitCode -ne 0) { throw ('Windows 配置锁退出异常: ' + $stderr.Trim()) }
    $process.Dispose()
}

function Assert-StoreLockBusy([string]$directory, [int]$timeoutMs) {
    $start = [Diagnostics.ProcessStartInfo]::new()
    $start.FileName = $powerShell
    $start.Arguments = '-NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File "' + $helperPath + '"'
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardInput = $true
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    $start.EnvironmentVariables['AWP_CONFIG_LOCK_MODE'] = '1'
    $start.EnvironmentVariables['AWP_CONFIG_LOCK_DIR'] = $directory
    $start.EnvironmentVariables['AWP_CONFIG_LOCK_TIMEOUT_MS'] = [string]$timeoutMs
    $process = [Diagnostics.Process]::new()
    $process.StartInfo = $start
    if (-not $process.Start()) { throw '无法启动 Windows 配置锁竞争进程' }
    $process.StandardInput.Close()
    $stdout = $process.StandardOutput.ReadToEnd()
    $stderr = $process.StandardError.ReadToEnd()
    $process.WaitForExit()
    $exitCode = $process.ExitCode
    $process.Dispose()
    if ($exitCode -eq 0 -or ($stderr -notmatch 'AWP_CONFIG_ERROR:LOCK_BUSY:')) {
        throw '竞争进程没有以 LOCK_BUSY 安全失败'
    }
}

try {
    [void][IO.Directory]::CreateDirectory($agentDir)
    $script:StoreLock = Start-StoreLock $agentDir 5000
    $first = '{"defaultEngine":"pi","codex":{"password":"synthetic-one"}}'
    $firstRequest = @{
        operation = 'write'
        agentDir = $agentDir
        fileName = 'execution-engines.json'
        tempFileName = '.execution-engines.json.' + [Guid]::NewGuid().ToString() + '.tmp'
        contentsBase64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($first))
    }
    $writeResult = Invoke-StoreRequest $firstRequest
    if (-not $writeResult.ok) { throw '首次原子写入未确认成功' }

    $read = Invoke-StoreRequest @{ operation = 'read'; agentDir = $agentDir; fileName = 'execution-engines.json' }
    $readText = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($read.contentsBase64))
    if (-not $read.exists -or $readText -ne $first) { throw '句柄读取内容与首次写入不一致' }

    $acl = Get-Acl (Join-Path $agentDir 'execution-engines.json')
    $expectedSid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    if ([Security.Principal.NTAccount]::new($acl.Owner).Translate([Security.Principal.SecurityIdentifier]).Value -ne $expectedSid) {
        throw '配置文件所有者不是当前 Windows 用户'
    }
    if (-not $acl.AreAccessRulesProtected) { throw '配置文件 DACL 未关闭目录继承' }
    $allowed = @($expectedSid, 'S-1-5-18', 'S-1-5-32-544')
    foreach ($rule in $acl.Access) {
        if ($rule.AccessControlType -eq [Security.AccessControl.AccessControlType]::Allow) {
            $sid = $rule.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value
            if ($sid -notin $allowed) { throw '配置文件 DACL 授权了额外主体' }
        }
    }

    $second = '{"defaultEngine":"codex","codex":{"password":"synthetic-two"}}'
    $secondRequest = $firstRequest.Clone()
    $secondRequest.tempFileName = '.execution-engines.json.' + [Guid]::NewGuid().ToString() + '.tmp'
    $secondRequest.contentsBase64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($second))
    $writeResult = Invoke-StoreRequest $secondRequest
    $read = Invoke-StoreRequest @{ operation = 'read'; agentDir = $agentDir; fileName = 'execution-engines.json' }
    $readText = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($read.contentsBase64))
    if (-not $writeResult.ok -or $readText -ne $second) { throw '原子替换后的内容不一致' }
    if (@(Get-ChildItem -LiteralPath $agentDir -Filter '*.tmp').Count -ne 0) { throw '原子写入留下临时文件' }

    Stop-StoreLock $script:StoreLock
    $script:StoreLock = $null
    $lockOwner = Start-StoreLock $agentDir 5000
    try { Assert-StoreLockBusy $agentDir 150 } finally { Stop-StoreLock $lockOwner }
    $lockAfterRelease = Start-StoreLock $agentDir 5000
    Stop-StoreLock $lockAfterRelease
    $script:StoreLock = Start-StoreLock $agentDir 5000

    $targetDir = Join-Path $root 'reparse-target'
    $junction = Join-Path $agentDir 'reparse-agent'
    [void][IO.Directory]::CreateDirectory($targetDir)
    $mklink = [Diagnostics.ProcessStartInfo]::new()
    $mklink.FileName = $env:ComSpec
    $mklink.Arguments = '/c mklink /J "' + $junction + '" "' + $targetDir + '"'
    $mklink.UseShellExecute = $false
    $mklink.CreateNoWindow = $true
    $mklink.RedirectStandardOutput = $true
    $mklink.RedirectStandardError = $true
    $linkProcess = [Diagnostics.Process]::Start($mklink)
    $linkOutput = $linkProcess.StandardOutput.ReadToEnd()
    $linkError = $linkProcess.StandardError.ReadToEnd()
    $linkProcess.WaitForExit()
    $linkProcess.Dispose()
    if (-not (Test-Path -LiteralPath $junction)) { throw ('无法创建合成 junction: ' + $linkOutput + $linkError) }
    $reparseRejected = $false
    try {
        $junctionLock = Start-StoreLock $junction 5000
        Stop-StoreLock $junctionLock
    } catch {
        $reparseRejected = $_.Exception.Message -match 'CONFIG_SYMLINK'
        if (-not $reparseRejected) { throw }
    }
    if (-not $reparseRejected) { throw '配置目录 junction 未被拒绝' }
    $removeJunction = [Diagnostics.Process]::Start($env:ComSpec, '/c rmdir "' + $junction + '"')
    $removeJunction.WaitForExit()
    $removeJunction.Dispose()

    $acpContents = '{"enabled":true,"defaultModel":""}'
    $acpWrite = @{
        operation = 'write'
        agentDir = $agentDir
        fileName = 'acp-settings.json'
        tempFileName = '.acp-settings.json.' + [Guid]::NewGuid().ToString() + '.tmp'
        contentsBase64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($acpContents))
    }
    [void](Invoke-StoreRequest $acpWrite)
    $acpRead = Invoke-StoreRequest @{ operation = 'read'; agentDir = $agentDir; fileName = 'acp-settings.json' }
    if (-not $acpRead.exists) { throw 'acp-settings.json 写入后未找到' }
    $acpDecoded = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($acpRead.contentsBase64))
    if ($acpDecoded -ne $acpContents) { throw 'acp-settings.json 往返内容不一致' }

    $registryContents = '{"schemaVersion":1,"revision":1,"selectedConnectionId":null,"connections":[],"retiredConnectionIds":[]}'
    $registryRequest = @{
        operation = 'write'
        agentDir = $agentDir
        fileName = 'codex-connections.json'
        tempFileName = '.codex-connections.json.' + [Guid]::NewGuid().ToString() + '.tmp'
        contentsBase64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($registryContents))
    }
    [void](Invoke-StoreRequest $registryRequest)
    $registryPath = Join-Path $agentDir 'codex-connections.json'
    $unsafeAcl = Get-Acl $registryPath
    $group = [Security.Principal.NTAccount]::new("$env:COMPUTERNAME\CodexSandboxUsers")
    $unsafeRule = [Security.AccessControl.FileSystemAccessRule]::new(
        $group, [Security.AccessControl.FileSystemRights]::ReadAndExecute,
        [Security.AccessControl.AccessControlType]::Allow)
    $unsafeAcl.AddAccessRule($unsafeRule)
    Set-Acl -LiteralPath $registryPath -AclObject $unsafeAcl
    $aclBeforeRead = (Get-Acl -LiteralPath $registryPath).Sddl
    $unsafeRejected = $false
    try {
        [void](Invoke-StoreRequest @{ operation = 'read'; agentDir = $agentDir; fileName = 'codex-connections.json' })
    } catch {
        $unsafeRejected = $_.Exception.Message -match 'CONFIG_PERMISSIONS_TOO_WIDE'
        if (-not $unsafeRejected) { throw }
    }
    if (-not $unsafeRejected) { throw '继承式宽 DACL 未被拒绝' }
    if ((Get-Acl -LiteralPath $registryPath).Sddl -ne $aclBeforeRead) { throw '读取检查意外修改了配置 DACL' }

    [Console]::WriteLine('PASS: protected owner/DACL, native handle read/write, atomic durable replacement, reparse rejection, cross-process lock, broad-DACL refusal')
} finally {
    if ($script:StoreLock -and -not $script:StoreLock.HasExited) {
        try { Stop-StoreLock $script:StoreLock } catch { $script:StoreLock.Kill() }
    }
    if (Test-Path -LiteralPath $root) { Remove-Item -LiteralPath $root -Recurse -Force }
}
