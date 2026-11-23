Option Explicit
Dim shell, q, command, result
Set shell = CreateObject("WScript.Shell")
shell.CurrentDirectory = "C:\Users\KOXIR\.pi\agent\scripts"
q = Chr(34)
command = q & "C:\Windows\System32\cmd.exe" & q & " /d /s /c " & q & q & "C:\Program Files\nodejs\node.exe" & q & " " & q & "C:\Users\KOXIR\.pi\agent\scripts\launch_pi_web_1317.js" & q & " >> " & q & "C:\Users\KOXIR\.pi\agent\upgrade-agent-web-20261023\startup-runtime.log" & q & " 2>&1" & q
result = shell.Run(command, 0, True)
WScript.Quit result

