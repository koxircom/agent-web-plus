# Windows AWP silent startup, reviewed host profile

Target: DESKTOP-FTLBLFH, existing `Pi Web Background Startup` task only.
This is a fixed-path host profile, not a general installer.

The original task directly starts console-subsystem node.exe in an interactive session. Task Scheduler's Hidden flag does not hide its console. Existing runtime child launches already use windowsHide; this wrapper addresses the top-level launch.

`launch_pi_web_silent.vbs` uses the Windows GUI script host and WScript.Shell.Run(windowStyle=0, waitOnReturn=true). The fixed node command appends stdout and stderr to startup-runtime.log and returns its exit status to the task. Runtime/web/gateway logs are unchanged.

Run install-action.ps1 only after reviewing current task and source hash. It backs up XML and any prior wrapper, requires the original exact action, copies the wrapper, changes only Action, verifies every other XML element is unchanged, and confirms the runtime owner PID stayed the same. It does not stop or start a service or change principal, elevation, ACL, trigger, or retry policy. If any command response is uncertain, read the task before retrying.

Rollback: read task-before.xml from the local apply-* backup, restore only its reviewed Execute/Arguments/WorkingDirectory using New-ScheduledTaskAction and Set-ScheduledTask -Action. Do not re-register the full XML or stop running services. Restore launcher-before.vbs if present; otherwise leave the unused new wrapper in place.

Isolated tests: fixture.js writes stdout+stderr and exits 7 after four seconds; fixture.vbs uses the same quoting/wait/hidden behavior. Both streams preserved, exit 7 preserved, twelve native visible-window samples found zero AWP-SILENT-FIXTURE windows. Installer PowerShell parser passed. No production restart was used for testing. Subsequent real startup observation remains separate from this isolated result.

Do not package local task XML, logs, or account metadata into the portable runtime. Archive this host profile's source with the master so later deployment does not revert to a direct node action.
