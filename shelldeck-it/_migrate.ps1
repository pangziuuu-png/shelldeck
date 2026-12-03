# Copy the ShellDeck projects to D:\Project\ShellDeck. Copy, not move: the originals stay until
# the new location is verified. Skips build output and installed packages (reinstalled there).
$ErrorActionPreference = 'Stop'
$src = 'C:\Users\Administrator\.lark-channel-workspaces\claude\default'
$dst = 'D:\Project\ShellDeck'
foreach ($d in 'shelldeck', 'shelldeck-server', 'shelldeck-it', 'design') {
  $from = Join-Path $src $d
  $to = Join-Path $dst $d
  & robocopy $from $to /E /XD node_modules release dist .cache /NFL /NDL /NJH /NP /R:1 /W:1 | Select-Object -Last 8
  Write-Output "== $d robocopy exit $LASTEXITCODE (0-7 = ok)"
}
