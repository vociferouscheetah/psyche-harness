' Psyche keeper -- silent wrapper. This is what the Psyche-Daemon logon task
' runs, and what the desktop icons start when nothing holds port 8899.
' wscript is a windowed host, so no console ever appears: not for this file,
' not for the keeper powershell, not for the node daemon it starts hidden.
'
' The last argument is True: wscript WAITS for the keeper. That keeps this
' process alive for as long as the keeper runs, so Task Scheduler sees the
' task as Running and Stop-ScheduledTask (or launcher\psyche-stop.ps1) ends
' the whole tree -- wscript, the keeper, the daemon -- in one act.
Set sh = CreateObject("Wscript.Shell")
here = CreateObject("Scripting.FileSystemObject").GetParentFolderName(WScript.ScriptFullName)
sh.Run "powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & here & "\psyche-daemon.ps1""", 0, True
