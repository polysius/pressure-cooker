// Puts a Janko shortcut on the Owner's desktop. Usage: npm run shortcut
// The shortcut runs scripts/launch.vbs, which builds the latest code and opens the app with no terminal window.
// JANKO_SHORTCUT_DIR writes the shortcut to another folder instead of the Desktop.
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const repo = path.resolve(import.meta.dirname, '..');

// PowerShell writes in the console code page, not UTF-8, so a Desktop path with non-ASCII letters would come back
// garbled. Switching its output to UTF-8 makes the utf8 decoding below correct.
const utf8Output = '[Console]::OutputEncoding = [Text.Encoding]::UTF8; ';

function powershell(script, env = {}) {
  return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', utf8Output + script], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
  }).trim();
}

// Asking Windows, not guessing %USERPROFILE%\Desktop, so a OneDrive-redirected desktop works.
const folder = process.env.JANKO_SHORTCUT_DIR ?? powershell("[Environment]::GetFolderPath('Desktop')");
const shortcutPath = path.join(folder, 'Janko.lnk');

// The script text is fixed. Paths travel in environment variables, so no path can break out of a string.
const createShortcut = `
$shell = New-Object -ComObject WScript.Shell
$link = $shell.CreateShortcut($env:JANKO_LNK_PATH)
$link.TargetPath = Join-Path $env:SystemRoot 'System32\\wscript.exe'
# No //B: batch mode silences MsgBox, and the launcher needs its error boxes. wscript opens no console anyway.
$link.Arguments = '"' + $env:JANKO_LAUNCHER + '"'
$link.WorkingDirectory = $env:JANKO_REPO
$link.IconLocation = $env:JANKO_ICON
$link.Description = 'Open Janko with the latest code'
$link.Save()
`;

powershell(createShortcut, {
  JANKO_LNK_PATH: shortcutPath,
  JANKO_LAUNCHER: path.join(repo, 'scripts', 'launch.vbs'),
  JANKO_REPO: repo,
  JANKO_ICON: path.join(repo, 'build', 'icon.ico'),
});
console.log(`Shortcut written to ${shortcutPath}`);
