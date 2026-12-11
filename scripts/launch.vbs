' Builds the latest Janko and opens it, with no terminal window. The desktop shortcut runs this through wscript.exe.
Option Explicit

Dim shell, fso, repo, electron, logFile, quote, exitCode
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
quote = Chr(34)

' The repo is the folder above this script, so the shortcut keeps working wherever the repo is cloned.
repo = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
electron = repo & "\node_modules\electron\dist\electron.exe"
logFile = shell.ExpandEnvironmentStrings("%TEMP%") & "\janko-build.log"

' Without the electron package there is nothing to start, and the build would fail with a less helpful message.
If Not fso.FolderExists(repo & "\node_modules\electron") Then
  MsgBox "Janko is not installed yet. Run npm install in " & repo & " first.", vbExclamation, "Janko"
  WScript.Quit 1
End If

' npm installs the package without running its install script, so the binary arrives on first use. Fetch it now, hidden.
If Not fso.FileExists(electron) Then
  shell.CurrentDirectory = repo
  shell.Run "node " & quote & repo & "\node_modules\electron\install.js" & quote, 0, True
End If
If Not fso.FileExists(electron) Then
  MsgBox "Janko could not download Electron. Run npm start in " & repo & " once to see why.", vbExclamation, "Janko"
  WScript.Quit 1
End If

' Window style 0 hides the console and True waits for the build, so the app always starts on fresh code.
' cmd /c is needed for the > redirect, and the outer quotes are how cmd keeps the inner ones.
shell.CurrentDirectory = repo
exitCode = shell.Run("cmd /c " & quote & "npm run build > " & quote & logFile & quote & " 2>&1" & quote, 0, True)

' The Owner cannot see build errors without a console, so point at where they went.
If exitCode <> 0 Then
  MsgBox "Janko could not be built. The build output is in " & logFile, vbExclamation, "Janko"
  WScript.Quit 1
End If

' Not waiting lets this script end while the app runs. A second click is handled by Janko's single-instance lock.
shell.Run quote & electron & quote & " .", 1, False
