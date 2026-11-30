' Psyche doorway — silent wrapper so no console window ever flashes.
Set sh = CreateObject("Wscript.Shell")
here = CreateObject("Scripting.FileSystemObject").GetParentFolderName(WScript.ScriptFullName)
sh.Run "powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & here & "\psyche-launch.ps1""", 0, False
