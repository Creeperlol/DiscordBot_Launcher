' Starts DiscordBot Launcher in the system tray (no console window).
' Any argument (e.g. /background) starts it without opening the browser.
Set sh = CreateObject("WScript.Shell")
dir = CreateObject("Scripting.FileSystemObject").GetParentFolderName(WScript.ScriptFullName)
extra = ""
If WScript.Arguments.Count > 0 Then extra = " -Background"
sh.Run "powershell.exe -NoProfile -STA -WindowStyle Hidden -ExecutionPolicy Bypass -File """ & dir & "\tray.ps1""" & extra, 0, False
