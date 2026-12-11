' Builds the latest Pressure Cooker and opens it, with no terminal window. The desktop shortcut runs this through wscript.exe.
Option Explicit

Dim shell, fso, repo, electron, logFile, quote, exitCode, port
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
quote = Chr(34)

' The repo is the folder above this script, so the shortcut keeps working wherever the repo is cloned.
repo = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
electron = repo & "\node_modules\electron\dist\electron.exe"
logFile = shell.ExpandEnvironmentStrings("%TEMP%") & "\pressure-cooker-build.log"

' Without the electron package there is nothing to start, and the build would fail with a less helpful message.
If Not fso.FolderExists(repo & "\node_modules\electron") Then
  MsgBox "Pressure Cooker is not installed yet. Run npm install in " & repo & " first.", vbExclamation, "Pressure Cooker"
  WScript.Quit 1
End If

' npm installs the package without running its install script, so the binary arrives on first use. Fetch it now, hidden.
If Not fso.FileExists(electron) Then
  shell.CurrentDirectory = repo
  shell.Run "node " & quote & repo & "\node_modules\electron\install.js" & quote, 0, True
End If
If Not fso.FileExists(electron) Then
  MsgBox "Pressure Cooker could not download Electron. Run npm start in " & repo & " once to see why.", vbExclamation, "Pressure Cooker"
  WScript.Quit 1
End If

' A second click while Pressure Cooker is open must not rebuild dist/ under the running app: it would swap the files the open
' window serves and overwrite the build log. If the health route answers, skip the build and start electron.exe
' anyway, so the single-instance lock brings the open window forward.
port = shell.ExpandEnvironmentStrings("%PRESSURE_COOKER_PORT%")
If port = "%PRESSURE_COOKER_PORT%" Or port = "" Then port = "4317"
If Not AppIsRunning(port) Then
  BuildApp
End If

' Not waiting lets this script end while the app runs. A second click is handled by Pressure Cooker's single-instance lock.
shell.Run quote & electron & quote & " .", 1, False

Function AppIsRunning(port)
  AppIsRunning = False
  On Error Resume Next
  Dim http
  Set http = CreateObject("MSXML2.ServerXMLHTTP")
  ' Resolve, connect, send and receive timeouts in milliseconds. A closed port answers at once, so this only
  ' waits the full time when something is listening and not answering.
  http.setTimeouts 1500, 1500, 1500, 1500
  http.open "GET", "http://127.0.0.1:" & port & "/api/health", False
  http.send
  If Err.Number = 0 Then
    If http.status = 200 Then AppIsRunning = True
  End If
  On Error GoTo 0
End Function

Sub BuildApp
' Window style 0 hides the console and True waits for the build, so the app always starts on fresh code.
' cmd /c is needed for the > redirect, and the outer quotes are how cmd keeps the inner ones.
shell.CurrentDirectory = repo
exitCode = shell.Run("cmd /c " & quote & "npm run build > " & quote & logFile & quote & " 2>&1" & quote, 0, True)

' The Owner cannot see build errors without a console, so point at where they went.
If exitCode <> 0 Then
  MsgBox "Pressure Cooker could not be built. The build output is in " & logFile, vbExclamation, "Pressure Cooker"
  WScript.Quit 1
End If
End Sub
