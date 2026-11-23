$ErrorActionPreference = 'Stop'

$nativeSource = @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

public static class AwpPrivateConfigNative
{
    [StructLayout(LayoutKind.Sequential)]
    public struct FileAttributeTagInfo
    {
        public uint FileAttributes;
        public uint ReparseTag;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct SecurityAttributes
    {
        public int Length;
        public IntPtr SecurityDescriptor;
        [MarshalAs(UnmanagedType.Bool)] public bool InheritHandle;
    }

    [DllImport("kernel32.dll", EntryPoint = "CreateFileW", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern SafeFileHandle CreateFile(
        string path, uint desiredAccess, uint shareMode, IntPtr securityAttributes,
        uint creationDisposition, uint flagsAndAttributes, IntPtr templateFile);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool GetFileInformationByHandleEx(
        SafeFileHandle file, int informationClass, out FileAttributeTagInfo information, uint bufferSize);

    [DllImport("advapi32.dll", SetLastError = true)]
    public static extern uint GetSecurityInfo(
        IntPtr handle, int objectType, uint securityInformation,
        out IntPtr owner, out IntPtr group, out IntPtr dacl, out IntPtr sacl, out IntPtr securityDescriptor);

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool ConvertStringSecurityDescriptorToSecurityDescriptor(
        string descriptor, uint revision, out IntPtr securityDescriptor, IntPtr size);

    [DllImport("kernel32.dll")]
    public static extern IntPtr LocalFree(IntPtr memory);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool MoveFileEx(string existingName, string newName, uint flags);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool DeleteFile(string path);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool FlushFileBuffers(SafeFileHandle file);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool WriteFile(
        SafeFileHandle file, byte[] buffer, uint bytesToWrite, out uint bytesWritten, IntPtr overlapped);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool GetFileSizeEx(SafeFileHandle file, out long size);

    [DllImport("advapi32.dll")]
    public static extern uint GetSecurityDescriptorLength(IntPtr securityDescriptor);
}
'@

[void](Add-Type -TypeDefinition $nativeSource -Language CSharp -PassThru)

$script:FileReadAttributes = [uint32]0x00000080
$script:ReadControl = [uint32]0x00020000
$script:GenericRead = [uint32]0x80000000L
$script:GenericWrite = [uint32]0x40000000
$script:ShareRead = [uint32]0x00000001
$script:ShareWrite = [uint32]0x00000002
$script:ShareDelete = [uint32]0x00000004
$script:OpenExisting = [uint32]3
$script:CreateNew = [uint32]1
$script:OpenAlways = [uint32]4
$script:OpenReparsePoint = [uint32]0x00200000
$script:BackupSemantics = [uint32]0x02000000
$script:WriteThrough = [uint32]0x80000000L
$script:FileAttributeDirectory = [uint32]0x00000010
$script:FileAttributeReparsePoint = [uint32]0x00000400
$script:FileAttributeTagInfoClass = 9
$script:FileObjectType = 1
$script:OwnerSecurityInformation = [uint32]0x00000001
$script:DaclSecurityInformation = [uint32]0x00000004
$script:MoveReplaceExisting = [uint32]0x00000001
$script:MoveWriteThrough = [uint32]0x00000008
$script:MaxConfigBytes = 8MB
$script:AccessDenied = 5
$script:FileNotFound = 2
$script:PathNotFound = 3
$script:SharingViolation = 32
$script:LockViolation = 33
$script:CurrentSid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$script:AllowedFileSids = @($script:CurrentSid, 'S-1-5-18', 'S-1-5-32-544')
$script:DirectoryWriteMask = [int64]0x00000002 -bor [int64]0x00000004 -bor [int64]0x00000010 -bor
    [int64]0x00000040 -bor [int64]0x00000100 -bor [int64]0x00010000 -bor [int64]0x00040000 -bor
    [int64]0x00080000 -bor [int64]0x40000000 -bor [int64]0x10000000

function Stop-WithCode([string]$code, [string]$message) {
    throw [InvalidOperationException]::new("AWP_CONFIG_ERROR:$code`:$message")
}

function Get-LastErrorCode {
    [Runtime.InteropServices.Marshal]::GetLastWin32Error()
}

function New-SecureFileSecurityAttributes {
    $sddl = "O:$($script:CurrentSid)D:P(A;;FA;;;$($script:CurrentSid))(A;;FA;;;SY)(A;;FA;;;BA)"
    $securityDescriptor = [IntPtr]::Zero
    if (-not [AwpPrivateConfigNative]::ConvertStringSecurityDescriptorToSecurityDescriptor($sddl, 1, [ref]$securityDescriptor, [IntPtr]::Zero)) {
        Stop-WithCode 'SAFE_OPEN_UNAVAILABLE' '无法创建受保护的 Windows 文件 ACL'
    }
    $attributes = [AwpPrivateConfigNative+SecurityAttributes]::new()
    $attributes.Length = [Runtime.InteropServices.Marshal]::SizeOf($attributes)
    $attributes.SecurityDescriptor = $securityDescriptor
    $attributes.InheritHandle = $false
    $pointer = [Runtime.InteropServices.Marshal]::AllocHGlobal($attributes.Length)
    [Runtime.InteropServices.Marshal]::StructureToPtr($attributes, $pointer, $false)
    @{ Pointer = $pointer; SecurityDescriptor = $securityDescriptor }
}

function Release-SecurityAttributes($attributes) {
    if ($attributes.Pointer -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::FreeHGlobal($attributes.Pointer) }
    if ($attributes.SecurityDescriptor -ne [IntPtr]::Zero) { [void][AwpPrivateConfigNative]::LocalFree($attributes.SecurityDescriptor) }
}

function Open-NativeFile([string]$path, [uint32]$access, [uint32]$share, [uint32]$disposition, [uint32]$flags, [IntPtr]$securityAttributes = [IntPtr]::Zero) {
    $handle = [AwpPrivateConfigNative]::CreateFile($path, $access, $share, $securityAttributes, $disposition, $flags, [IntPtr]::Zero)
    $lastError = [Runtime.InteropServices.Marshal]::GetLastWin32Error()
    if ($handle.IsInvalid) {
        $code = $lastError
        $handle.Dispose()
        $exception = [ComponentModel.Win32Exception]::new($code)
        $exception.Data['Win32Code'] = $code
        throw $exception
    }
    $handle
}

function Get-FileAttributes($handle) {
    $information = [AwpPrivateConfigNative+FileAttributeTagInfo]::new()
    $size = [uint32][Runtime.InteropServices.Marshal]::SizeOf($information)
    if (-not [AwpPrivateConfigNative]::GetFileInformationByHandleEx($handle, $script:FileAttributeTagInfoClass, [ref]$information, $size)) {
        Stop-WithCode 'SAFE_OPEN_UNAVAILABLE' '无法核验 Windows 文件句柄属性'
    }
    $information
}

function Assert-NotReparsePoint($handle, [bool]$directory) {
    $information = Get-FileAttributes $handle
    if (($information.FileAttributes -band $script:FileAttributeReparsePoint) -ne 0) {
        Stop-WithCode 'CONFIG_SYMLINK' '配置路径不能经过重解析点'
    }
    $isDirectory = ($information.FileAttributes -band $script:FileAttributeDirectory) -ne 0
    if ($isDirectory -ne $directory) {
        Stop-WithCode 'CONFIG_NOT_REGULAR_FILE' '配置路径类型不正确'
    }
    $information
}

function Get-SecurityDescriptor($handle) {
    $owner = [IntPtr]::Zero
    $group = [IntPtr]::Zero
    $dacl = [IntPtr]::Zero
    $sacl = [IntPtr]::Zero
    $securityDescriptor = [IntPtr]::Zero
    $result = [AwpPrivateConfigNative]::GetSecurityInfo(
        $handle.DangerousGetHandle(), $script:FileObjectType,
        ($script:OwnerSecurityInformation -bor $script:DaclSecurityInformation),
        [ref]$owner, [ref]$group, [ref]$dacl, [ref]$sacl, [ref]$securityDescriptor)
    if ($result -ne 0) { Stop-WithCode 'SAFE_OPEN_UNAVAILABLE' '无法读取 Windows 文件所有者和 DACL' }
    try {
        $length = [AwpPrivateConfigNative]::GetSecurityDescriptorLength($securityDescriptor)
        if ($length -le 0 -or $length -gt 65536) { Stop-WithCode 'SAFE_OPEN_UNAVAILABLE' 'Windows 安全描述符长度异常' }
        $bytes = New-Object byte[] $length
        [Runtime.InteropServices.Marshal]::Copy($securityDescriptor, $bytes, 0, $length)
        [System.Security.AccessControl.RawSecurityDescriptor]::new($bytes, 0)
    } finally {
        [void][AwpPrivateConfigNative]::LocalFree($securityDescriptor)
    }
}

function Assert-OwnerAndDacl($handle, [bool]$file, [bool]$requireCurrentOwner) {
    $raw = Get-SecurityDescriptor $handle
    if (($file -and $raw.Owner.Value -ne $script:CurrentSid) -or
        (-not $file -and $requireCurrentOwner -and $raw.Owner.Value -notin $script:AllowedFileSids)) {
        Stop-WithCode 'CONFIG_OWNER_MISMATCH' '配置所有者与当前 Windows 用户不一致'
    }
    if ($null -eq $raw.DiscretionaryAcl) {
        Stop-WithCode 'CONFIG_PERMISSIONS_TOO_WIDE' '配置 DACL 为空，无法确认访问范围'
    }
    if ($file -and (($raw.ControlFlags -band [Security.AccessControl.ControlFlags]::DiscretionaryAclProtected) -eq 0)) {
        Stop-WithCode 'CONFIG_PERMISSIONS_TOO_WIDE' '配置文件 DACL 仍继承目录权限'
    }
    foreach ($ace in $raw.DiscretionaryAcl) {
        $isAllow = $ace.AceType.ToString() -in @('AccessAllowed', 'AccessAllowedObject', 'AccessAllowedCallback', 'AccessAllowedCallbackObject')
        if (-not $isAllow) { continue }
        $sid = $ace.SecurityIdentifier.Value
        if ($file) {
            if ($sid -notin $script:AllowedFileSids) {
                Stop-WithCode 'CONFIG_PERMISSIONS_TOO_WIDE' '配置文件 DACL 授权了非受信 Windows 主体'
            }
            continue
        }
        if ($sid -notin $script:AllowedFileSids -and (([int64]$ace.AccessMask -band $script:DirectoryWriteMask) -ne 0)) {
            Stop-WithCode 'CONFIG_PERMISSIONS_TOO_WIDE' '配置目录允许非受信 Windows 主体写入'
        }
    }
}

function Get-SafeConfigDirectory([string]$agentDir, [bool]$create) {
    $full = [IO.Path]::GetFullPath($agentDir)
    if ($full -notmatch '^[A-Za-z]:\\') {
        Stop-WithCode 'SAFE_OPEN_UNAVAILABLE' '私密配置仅支持本地盘符目录'
    }
    $root = $full.Substring(0, 3)
    $parts = @($full.Substring(3).Trim('\').Split('\', [StringSplitOptions]::RemoveEmptyEntries))
    $current = $root
    $handles = New-Object 'System.Collections.Generic.List[Microsoft.Win32.SafeHandles.SafeFileHandle]'
    try {
        $rootHandle = Open-NativeFile $current ($script:FileReadAttributes -bor $script:ReadControl) ($script:ShareRead -bor $script:ShareWrite) $script:OpenExisting ($script:BackupSemantics -bor $script:OpenReparsePoint)
        [void](Assert-NotReparsePoint $rootHandle $true)
        $handles.Add($rootHandle)
        foreach ($part in $parts) {
            $current = [IO.Path]::Combine($current, $part)
            if (-not [IO.Directory]::Exists($current)) {
                if (-not $create) { Stop-WithCode 'CONFIG_DIRECTORY_MISSING' '配置目录不存在' }
                [void][IO.Directory]::CreateDirectory($current)
            }
            $handle = Open-NativeFile $current ($script:FileReadAttributes -bor $script:ReadControl) ($script:ShareRead -bor $script:ShareWrite) $script:OpenExisting ($script:BackupSemantics -bor $script:OpenReparsePoint)
            [void](Assert-NotReparsePoint $handle $true)
            $isFinal = [string]::Equals($current.TrimEnd('\'), $full.TrimEnd('\'), [StringComparison]::OrdinalIgnoreCase)
            Assert-OwnerAndDacl $handle $false $isFinal
            $handles.Add($handle)
        }
        if ($parts.Count -eq 0) { Stop-WithCode 'INVALID_STORAGE_PATH' '配置目录不能是盘符根目录' }
        @{ Path = $full; Handles = $handles }
    } catch {
        foreach ($handle in $handles) { $handle.Dispose() }
        throw
    }
}

function Assert-SafeConfigFile([string]$path) {
    $handle = $null
    try {
        $handle = Open-NativeFile $path ($script:GenericRead -bor $script:ReadControl) $script:ShareRead $script:OpenExisting $script:OpenReparsePoint
    } catch {
        if ($_.Exception.Data['Win32Code'] -in @($script:FileNotFound, $script:PathNotFound)) { return $null }
        if ($_.Exception.Data['Win32Code'] -eq $script:AccessDenied) { Stop-WithCode 'CONFIG_PERMISSIONS_TOO_WIDE' '配置文件访问被 Windows 拒绝' }
        throw
    }
    try {
        [void](Assert-NotReparsePoint $handle $false)
        Assert-OwnerAndDacl $handle $true $true
        $handle
    } catch {
        $handle.Dispose()
        throw
    }
}

function Read-PrivateConfig($request) {
    try {
        $directoryInfo = Get-SafeConfigDirectory $request.agentDir $false
    } catch {
        if ($_.Exception.Message -match '^AWP_CONFIG_ERROR:CONFIG_DIRECTORY_MISSING:') {
            return @{ exists = $false }
        }
        throw
    }
    $directoryHandles = $directoryInfo.Handles
    try {
        $name = [string]$request.fileName
        if ([IO.Path]::GetFileName($name) -ne $name -or $name -notin @('execution-engines.json', 'codex-connections.json')) {
            Stop-WithCode 'INVALID_STORAGE_PATH' '私密配置文件名不受支持'
        }
        $path = [IO.Path]::Combine($directoryInfo.Path, $name)
        $handle = Assert-SafeConfigFile $path
        if ($null -eq $handle) { return @{ exists = $false } }
        try {
            $length = [int64]0
            if (-not [AwpPrivateConfigNative]::GetFileSizeEx($handle, [ref]$length) -or $length -lt 0) {
                Stop-WithCode 'SAFE_OPEN_UNAVAILABLE' '无法核验配置文件长度'
            }
            if ($length -gt $script:MaxConfigBytes) {
                Stop-WithCode 'CONFIG_TOO_LARGE' '配置文件超过安全读取上限'
            }
            $stream = [IO.FileStream]::new($handle, [IO.FileAccess]::Read, 4096, $false)
            try {
                $memory = [IO.MemoryStream]::new()
                try {
                    $stream.CopyTo($memory)
                    return @{ exists = $true; contentsBase64 = [Convert]::ToBase64String($memory.ToArray()) }
                } finally { $memory.Dispose() }
            } finally { $stream.Dispose() }
        } finally { if (-not $handle.IsClosed) { $handle.Dispose() } }
    } finally { foreach ($handle in $directoryHandles) { $handle.Dispose() } }
}

function Write-PrivateConfig($request) {
    $directoryInfo = Get-SafeConfigDirectory $request.agentDir $true
    $directoryHandles = $directoryInfo.Handles
    $tempPath = $null
    $committed = $false
    $writeHandle = $null
    try {
        $name = [string]$request.fileName
        $tempName = [string]$request.tempFileName
        if ([IO.Path]::GetFileName($name) -ne $name -or $name -notin @('execution-engines.json', 'codex-connections.json') -or
            [IO.Path]::GetFileName($tempName) -ne $tempName -or $tempName -notmatch '^\.(execution-engines|codex-connections)\.json\.[0-9a-f-]{36}\.tmp$') {
            Stop-WithCode 'INVALID_STORAGE_PATH' '私密配置目标路径不受支持'
        }
        $directory = $directoryInfo.Path
        $targetPath = [IO.Path]::Combine($directory, $name)
        $existing = Assert-SafeConfigFile $targetPath
        if ($null -ne $existing) { $existing.Dispose() }

        $tempPath = [IO.Path]::Combine($directory, $tempName)
        $attributes = New-SecureFileSecurityAttributes
        try {
            $writeHandle = Open-NativeFile $tempPath ($script:GenericRead -bor $script:GenericWrite -bor $script:ReadControl) $script:ShareDelete $script:CreateNew ($script:OpenReparsePoint -bor $script:WriteThrough) $attributes.Pointer
        } finally { Release-SecurityAttributes $attributes }
        [void](Assert-NotReparsePoint $writeHandle $false)
        Assert-OwnerAndDacl $writeHandle $true $true

        $bytes = [Convert]::FromBase64String([string]$request.contentsBase64)
        if ($bytes.Length -gt $script:MaxConfigBytes) {
            Stop-WithCode 'CONFIG_TOO_LARGE' '配置数据超过安全写入上限'
        }
        $written = [uint32]0
        if (-not [AwpPrivateConfigNative]::WriteFile($writeHandle, $bytes, [uint32]$bytes.Length, [ref]$written, [IntPtr]::Zero) -or
            $written -ne [uint32]$bytes.Length) {
            Stop-WithCode 'CONFIG_WRITE_FAILED' '配置数据未完整写入，尚未替换目标文件'
        }
        if (-not [AwpPrivateConfigNative]::FlushFileBuffers($writeHandle)) {
            Stop-WithCode 'CONFIG_FLUSH_FAILED' '配置内容持久化失败，尚未替换目标文件'
        }
        if (-not [AwpPrivateConfigNative]::MoveFileEx($tempPath, $targetPath, ($script:MoveReplaceExisting -bor $script:MoveWriteThrough))) {
            $errorCode = [Runtime.InteropServices.Marshal]::GetLastWin32Error()
            if ($errorCode -eq $script:AccessDenied) { Stop-WithCode 'CONFIG_PERMISSIONS_TOO_WIDE' '配置目标权限不允许安全替换' }
            Stop-WithCode 'CONFIG_REPLACE_FAILED' 'Windows 原子替换配置文件失败'
        }
        $committed = $true
        if (-not [AwpPrivateConfigNative]::FlushFileBuffers($writeHandle)) {
            Stop-WithCode 'COMMIT_RESULT_UNCERTAIN' '配置已替换，但 Windows 无法确认最终持久化状态'
        }
        $writeHandle.Dispose()
        $verified = Assert-SafeConfigFile $targetPath
        if ($null -eq $verified) { Stop-WithCode 'COMMIT_RESULT_UNCERTAIN' '配置替换后无法重新打开目标文件' }
        $verified.Dispose()
        @{ ok = $true }
    } catch {
        if ($writeHandle -and -not $writeHandle.IsClosed) { $writeHandle.Dispose() }
        if (-not $committed -and $tempPath) { [void][AwpPrivateConfigNative]::DeleteFile($tempPath) }
        throw
    } finally {
        if ($writeHandle -and -not $writeHandle.IsClosed) { $writeHandle.Dispose() }
        foreach ($handle in $directoryHandles) { $handle.Dispose() }
    }
}

function Acquire-PrivateConfigLock([string]$agentDir, [int]$timeoutMs) {
    $directoryInfo = $null
    $lockHandle = $null
    try {
        $directoryInfo = Get-SafeConfigDirectory $agentDir $true
        $lockPath = [IO.Path]::Combine($directoryInfo.Path, '.agent-state-mutex-win')
        $deadline = [DateTime]::UtcNow.AddMilliseconds([Math]::Max(1, $timeoutMs))
        while ($null -eq $lockHandle) {
            $attributes = New-SecureFileSecurityAttributes
            try {
                $lockHandle = Open-NativeFile $lockPath ($script:GenericRead -bor $script:GenericWrite -bor $script:ReadControl) 0 $script:OpenAlways $script:OpenReparsePoint $attributes.Pointer
            } catch {
                $code = $_.Exception.Data['Win32Code']
                if ($code -notin @($script:SharingViolation, $script:LockViolation)) { throw }
            } finally { Release-SecurityAttributes $attributes }
            if ($null -eq $lockHandle) {
                if ([DateTime]::UtcNow -ge $deadline) { Stop-WithCode 'LOCK_BUSY' 'Windows 配置锁等待超时' }
                Start-Sleep -Milliseconds 15
            }
        }
        [void](Assert-NotReparsePoint $lockHandle $false)
        Assert-OwnerAndDacl $lockHandle $true $true
        return [pscustomobject]@{
            Path = $directoryInfo.Path
            LockHandle = $lockHandle
            DirectoryHandles = $directoryInfo.Handles
        }
    } catch {
        if ($lockHandle -and -not $lockHandle.IsClosed) { $lockHandle.Dispose() }
        if ($directoryInfo) { foreach ($handle in $directoryInfo.Handles) { $handle.Dispose() } }
        throw
    }
}

function Release-PrivateConfigLock($lockState) {
    if ($lockState.LockHandle -and -not $lockState.LockHandle.IsClosed) { $lockState.LockHandle.Dispose() }
    foreach ($handle in $lockState.DirectoryHandles) { $handle.Dispose() }
}

function Assert-LockDirectory([string]$requestedPath, [string]$lockedPath) {
    if ([string]::IsNullOrWhiteSpace($requestedPath)) {
        Stop-WithCode 'INVALID_STORAGE_PATH' '私密配置请求目录不可用'
    }
    try {
        $requestedFull = [IO.Path]::GetFullPath($requestedPath)
        $lockedFull = [IO.Path]::GetFullPath($lockedPath)
    } catch {
        Stop-WithCode 'INVALID_STORAGE_PATH' '私密配置请求目录不受支持'
    }
    if ($requestedFull.TrimEnd('\', '/') -ne $lockedFull.TrimEnd('\', '/')) {
        Stop-WithCode 'INVALID_STORAGE_PATH' '私密配置请求目录与当前锁目录不一致'
    }
}

function Get-ProtocolMessage([string]$code) {
    $messages = @{
        CONFIG_DIRECTORY_MISSING = '配置目录不存在，已拒绝访问配置'
        CONFIG_NOT_REGULAR_FILE = '配置路径类型不正确，已拒绝访问配置'
        CONFIG_SYMLINK = '配置路径包含重解析点，已拒绝访问配置'
        CONFIG_OWNER_MISMATCH = '配置所有者与当前 Windows 用户不一致'
        CONFIG_PERMISSIONS_TOO_WIDE = '配置 ACL 授权范围过宽，已拒绝访问配置'
        CONFIG_TOO_LARGE = '配置文件超过安全读写上限'
        CONFIG_WRITE_FAILED = '配置数据未完整写入，原文件保持不变'
        CONFIG_FLUSH_FAILED = '配置内容持久化失败，原文件保持不变'
        CONFIG_REPLACE_FAILED = 'Windows 原子替换配置文件失败'
        COMMIT_RESULT_UNCERTAIN = '配置写入结果待确认，请先重新读取，不要自动重试'
        LOCK_BUSY = 'Windows 配置锁等待超时'
        INVALID_STORAGE_PATH = '配置路径不受支持'
        INVALID_OPERATION = '私密配置操作不受支持'
        INVALID_INPUT = '私密配置请求格式不正确'
        TRANSACTION_ACTIVE = 'Windows 私密配置事务正在执行'
        TRANSACTION_REQUIRED = '私密配置操作必须属于有效事务'
        TRANSACTION_ALREADY_ACTIVE = 'Windows 私密配置辅助程序已有活动事务'
        STALE_TRANSACTION = '私密配置事务标识已失效'
        SAFE_OPEN_UNAVAILABLE = '无法安全核验 Windows 配置文件'
    }
    if ($messages.ContainsKey($code)) { return $messages[$code] }
    'Windows 私密配置操作失败'
}

function Get-ProtocolError($errorRecord) {
    $code = 'SAFE_OPEN_UNAVAILABLE'
    if ($errorRecord.Exception.Message -match '^AWP_CONFIG_ERROR:([A-Z_]+):') { $code = $Matches[1] }
    @{ code = $code; message = (Get-ProtocolMessage $code) }
}

function Write-ProtocolReply([long]$id, $transactionId, [bool]$ok, $result, $error) {
    $reply = @{ id = $id; transactionId = $transactionId; ok = $ok }
    if ($ok) { $reply.result = $result } else { $reply.error = $error }
    [Console]::Out.WriteLine((ConvertTo-Json -InputObject $reply -Depth 6 -Compress))
    [Console]::Out.Flush()
}

function Invoke-ProtocolOperation($request, [string]$lockedPath) {
    Assert-LockDirectory ([string]$request.agentDir) $lockedPath
    switch ([string]$request.operation) {
        'read' { Read-PrivateConfig $request }
        'write' { Write-PrivateConfig $request }
        default { Stop-WithCode 'INVALID_OPERATION' '私密配置操作不受支持' }
    }
}

function Assert-ProtocolRequest($request) {
    if ($request.id -isnot [long] -and $request.id -isnot [int]) {
        Stop-WithCode 'INVALID_INPUT' '私密配置请求标识不正确'
    }
    if ([long]$request.id -le 0) { Stop-WithCode 'INVALID_INPUT' '私密配置请求标识不正确' }
}

[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$activeLockState = $null
$activeTransactionId = $null
$exitCode = 0

try {
    if ($env:AWP_CONFIG_PERSISTENT_MODE -eq '1') {
        [Console]::Out.WriteLine('READY')
        [Console]::Out.Flush()
        while ($true) {
            $line = [Console]::In.ReadLine()
            if ($null -eq $line) { break }
            if ($line.Length -gt ($script:MaxConfigBytes * 2)) { Stop-WithCode 'INVALID_INPUT' '私密配置请求超过安全大小限制' }

            $request = ConvertFrom-Json -InputObject $line -ErrorAction Stop
            Assert-ProtocolRequest $request
            $requestId = [long]$request.id
            $transactionId = if ($null -eq $request.transactionId) { $null } else { [string]$request.transactionId }
            $command = [string]$request.command

            if ($command -eq 'begin') {
                if ($null -ne $activeLockState) {
                    $error = @{ code = 'TRANSACTION_ALREADY_ACTIVE'; message = (Get-ProtocolMessage 'TRANSACTION_ALREADY_ACTIVE') }
                    Write-ProtocolReply $requestId $transactionId $false $null $error
                    continue
                }
                if ($transactionId -notmatch '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$') {
                    $error = @{ code = 'INVALID_INPUT'; message = (Get-ProtocolMessage 'INVALID_INPUT') }
                    Write-ProtocolReply $requestId $transactionId $false $null $error
                    continue
                }
                try {
                    $timeoutMs = [int]$request.timeoutMs
                    $newLock = Acquire-PrivateConfigLock ([string]$request.agentDir) $timeoutMs
                    $activeLockState = $newLock
                    $activeTransactionId = $transactionId
                    Write-ProtocolReply $requestId $transactionId $true @{ state = 'locked' } $null
                } catch {
                    $protocolError = Get-ProtocolError $_
                    Write-ProtocolReply $requestId $transactionId $false $null $protocolError
                }
                continue
            }

            if ($command -eq 'shutdown') {
                if ($null -ne $activeLockState) {
                    $error = @{ code = 'TRANSACTION_ACTIVE'; message = (Get-ProtocolMessage 'TRANSACTION_ACTIVE') }
                    Write-ProtocolReply $requestId $transactionId $false $null $error
                } else {
                    Write-ProtocolReply $requestId $transactionId $true @{ state = 'shutdown' } $null
                    break
                }
                continue
            }

            if ($null -eq $activeLockState) {
                $error = @{ code = 'TRANSACTION_REQUIRED'; message = (Get-ProtocolMessage 'TRANSACTION_REQUIRED') }
                Write-ProtocolReply $requestId $transactionId $false $null $error
                continue
            }
            if ($transactionId -ne $activeTransactionId) {
                $error = @{ code = 'STALE_TRANSACTION'; message = (Get-ProtocolMessage 'STALE_TRANSACTION') }
                Write-ProtocolReply $requestId $transactionId $false $null $error
                continue
            }

            if ($command -eq 'end') {
                Assert-LockDirectory ([string]$request.agentDir) $activeLockState.Path
                Release-PrivateConfigLock $activeLockState
                $activeLockState = $null
                $activeTransactionId = $null
                Write-ProtocolReply $requestId $transactionId $true @{ state = 'released' } $null
                continue
            }

            try {
                $result = Invoke-ProtocolOperation $request $activeLockState.Path
                Write-ProtocolReply $requestId $transactionId $true $result $null
            } catch {
                $protocolError = Get-ProtocolError $_
                Write-ProtocolReply $requestId $transactionId $false $null $protocolError
            }
        }
    } elseif ($env:AWP_CONFIG_LOCK_MODE -eq '1') {
        # One-transaction mode retained for the native helper test harness.
        $legacyAgentDir = $env:AWP_CONFIG_LOCK_DIR
        $legacyTimeoutMs = [int]$env:AWP_CONFIG_LOCK_TIMEOUT_MS
        $activeLockState = Acquire-PrivateConfigLock $legacyAgentDir $legacyTimeoutMs
        [Console]::Out.WriteLine('LOCKED')
        [Console]::Out.Flush()
        while ($true) {
            $line = [Console]::In.ReadLine()
            if ($null -eq $line) { break }
            if ($line.Length -gt ($script:MaxConfigBytes * 2)) { Stop-WithCode 'INVALID_INPUT' '私密配置请求超过安全大小限制' }
            $request = ConvertFrom-Json -InputObject $line -ErrorAction Stop
            Assert-ProtocolRequest $request
            $requestId = [long]$request.id
            try {
                $result = Invoke-ProtocolOperation $request $activeLockState.Path
                Write-ProtocolReply $requestId $null $true $result $null
            } catch {
                $protocolError = Get-ProtocolError $_
                Write-ProtocolReply $requestId $null $false $null $protocolError
            }
        }
    } else {
        Stop-WithCode 'WINDOWS_CONFIG_LOCK_REQUIRED' '私密配置操作必须通过持锁辅助进程执行'
    }
} catch {
    $message = $_.Exception.Message
    if ($message -notmatch '^AWP_CONFIG_ERROR:([A-Z_]+):') {
        $message = 'AWP_CONFIG_ERROR:SAFE_OPEN_UNAVAILABLE:Windows 私密配置操作失败'
    }
    [Console]::Error.WriteLine($message)
    $exitCode = 2
} finally {
    if ($activeLockState) {
        try { Release-PrivateConfigLock $activeLockState } catch { $exitCode = 2 }
    }
}

if ($exitCode -ne 0) { exit $exitCode }
exit 0
