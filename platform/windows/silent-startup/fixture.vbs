Option Explicit
Dim shell, q, command, result
Set shell = CreateObject("WScript.Shell")
q = Chr(34)
command = q & "C:\Windows\System32\cmd.exe" & q & " /d /s /c " & q & q & "C:\Program Files\nodejs\node.exe" & q & " " & q & "C:\Users\KOXIR\silent-window-investigation\fixture.js" & q & " >> " & q & "C:\Users\KOXIR\silent-window-investigation\fixture.log" & q & " 2>&1" & q
result = shell.Run(command, 0, True)
WScript.Quit result
