# TwinFolders — protege este PC do time: o funcionário (conta padrão do
# Windows) usa a sincronização, mas não consegue removê-la nem mudá-la.
#
# O caminho normal é pelo app: Preferências → "Reforçar com o administrador do
# Windows". Para rodar à mão, abra o PowerShell COMO ADMINISTRADOR, com o
# funcionário conectado ao Windows (ele pode ficar em segundo plano):
#   powershell -ExecutionPolicy Bypass -File "C:\Program Files\TwinFolders\scripts\protect-windows.ps1" -AccountName "PC\ana"
#   powershell -ExecutionPolicy Bypass -File "C:\Program Files\TwinFolders\scripts\protect-windows.ps1" -AccountName "PC\ana" -Undo
#
# O que faz, nesta ordem (tudo é conferido antes da primeira mudança):
#   1. confere a conta, a instalação (.msi), a senha da central e o convite
#   2. guarda a senha (embaralhada) e a central em C:\ProgramData\TwinFolders,
#      onde só administradores escrevem
#   3. põe o Syncthing em C:\Program Files\TwinFolders\bin
#   4. firewall: entrada para esse programa, só em redes privadas
#   5. recria a tarefa, na conta do funcionário, mas que só um administrador
#      muda; ela volta sozinha em até 5 minutos se alguém encerrar o programa
# Se algo falhar, tudo volta a ser como era.
param(
  # The employee's account (DOMAIN\user). Default: whoever runs this.
  [string]$AccountName = "",
  # The employee's app config folder. Default: found from the account's profile.
  [string]$AppConfig = "",
  # Optional: a syncthing.exe the administrator downloaded and trusts, used
  # instead of the employee's copy (and without checking its signature).
  [string]$SyncthingExe = "",
  # Keeps the window open at the end (used by the app's button).
  [switch]$Pause,
  [switch]$Undo
)
$ErrorActionPreference = "Stop"

function Say($t)  { Write-Host "`n$t" -ForegroundColor White }
function Info($t) { Write-Host "  $t" }
function Warn($t) { Write-Host "  ATENÇÃO: $t" -ForegroundColor Yellow }
function Finish([int]$code) {
  if ($Pause) { Read-Host "`nPressione Enter para fechar" | Out-Null }
  exit $code
}
function Die($t)  { Write-Host "`nErro: $t" -ForegroundColor Red; Finish 1 }

$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) { Die "abra o PowerShell como administrador (botão direito → Executar como administrador)." }
if ($PSVersionTable.PSEdition -eq "Core") { Die "use o Windows PowerShell (powershell.exe), não o PowerShell 7 (pwsh)." }
if ([Environment]::Is64BitOperatingSystem -and -not [Environment]::Is64BitProcess) { Die "use o PowerShell de 64 bits, não o '(x86)'." }

# Asked from Windows, not from environment variables. These are machine-wide
# folders; the employee's own folders come from the account's profile.
$programFiles = [Environment]::GetFolderPath("ProgramFiles")
$programData  = [Environment]::GetFolderPath("CommonApplicationData")
$installDir = Join-Path $programFiles "TwinFolders"
$binDir     = Join-Path $installDir "bin"
$binExe     = Join-Path $binDir "syncthing.exe"
$lockDir    = Join-Path $programData "TwinFolders"
$lockPath   = Join-Path $lockDir "lock.json"
$rule       = "TwinFolders-Syncthing"
$taskFolder = "TwinFolders"
$taskName   = "Syncthing"

$SYSTEM = "S-1-5-18"
$ADMINS = "S-1-5-32-544"
$lockDirSddl  = "O:BAG:BAD:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;0x1200a9;;;BU)"
$lockFileSddl = "O:BAG:BAD:P(A;;FA;;;SY)(A;;FA;;;BA)(A;;0x1200a9;;;BU)"
$stageSddl    = "O:BAG:BAD:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)"
# Anything that writes, deletes or changes permissions.
$WRITE_BITS = 0x500D0156

# ---------- accounts ----------

function Resolve-Sid([string]$name) {
  if ($name -match '^S-1-[0-9-]+\z') { return (New-Object Security.Principal.SecurityIdentifier $name).Value }
  if ($name.StartsWith(".\")) { $name = [Environment]::MachineName + $name.Substring(1) }
  try {
    (New-Object Security.Principal.NTAccount $name).Translate([Security.Principal.SecurityIdentifier]).Value
  } catch { throw "a conta '$name' não existe neste PC. Confira com o comando whoami na sessão do funcionário." }
}

function Get-AccountOf([string]$sid) {
  (New-Object Security.Principal.SecurityIdentifier $sid).Translate([Security.Principal.NTAccount]).Value
}

# $true, $false, or $null when the group cannot be read. Only direct members.
function Test-LocalAdmin([string]$sid) {
  try {
    $found = @(Get-LocalGroupMember -SID $ADMINS | Where-Object { $_.SID.Value -eq $sid })
    return ($found.Count -gt 0)
  } catch { return $null }
}

function Get-ProfileDir([string]$sid) {
  $key = "HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList\$sid"
  $p = (Get-ItemProperty -LiteralPath $key -Name ProfileImagePath -ErrorAction SilentlyContinue).ProfileImagePath
  if (-not $p) { throw "essa conta nunca entrou neste PC. Entre com ela uma vez, abra o TwinFolders e use o convite." }
  $p
}

# ---------- files the employee could have prepared ----------

# Full local path with no link (junction, symlink) in any component.
function Resolve-PlainPath([string]$path) {
  if ($path -notmatch '^[A-Za-z]:\\' -or $path -match '[\x00-\x1f"<>|?*]') { throw "caminho recusado (precisa ser uma pasta deste PC): $path" }
  $full = [IO.Path]::GetFullPath($path)
  $p = $full
  while ($p -and [IO.Path]::GetPathRoot($p) -ne $p) {
    if (([int][IO.File]::GetAttributes($p)) -band ([int][IO.FileAttributes]::ReparsePoint)) { throw "caminho recusado, há um atalho (link) nele: $p" }
    $p = [IO.Path]::GetDirectoryName($p)
  }
  $full
}

function Read-SmallText([string]$path) {
  $full = Resolve-PlainPath $path
  $share = [IO.FileShare]([int][IO.FileShare]::ReadWrite -bor [int][IO.FileShare]::Delete)
  $fs = New-Object IO.FileStream($full, [IO.FileMode]::Open, [IO.FileAccess]::Read, $share)
  try {
    $buf = New-Object byte[] 65537
    $n = 0
    while ($n -lt $buf.Length) {
      $r = $fs.Read($buf, $n, $buf.Length - $n)
      if ($r -le 0) { break }
      $n += $r
    }
  } finally { $fs.Dispose() }
  if ($n -gt 65536) { throw "arquivo grande demais: $path" }
  (New-Object Text.UTF8Encoding($false, $true)).GetString($buf, 0, $n).TrimStart([char]0xFEFF)
}

# Only strings that match exactly get through; the rest is never shown nor copied.
function Read-Json([string]$path) {
  try { $j = ConvertFrom-Json -InputObject (Read-SmallText $path) } catch { throw "não foi possível ler ${path}: $($_.Exception.Message)" }
  if ($j -isnot [Management.Automation.PSCustomObject]) { throw "conteúdo inesperado em $path" }
  $j
}

function Assert-Verifier($v) {
  if ($v -isnot [string] -or $v -cnotmatch '^pbkdf2-sha256\$([1-9][0-9]{5,6})\$[0-9a-fA-F]{32}\$[0-9a-fA-F]{64}\z') { throw "o registro da senha da central está danificado. Crie a senha de novo na central e use um convite novo." }
  $n = [int]$Matches[1]
  if ($n -lt 100000 -or $n -gt 2000000) { throw "o registro da senha da central tem um valor fora do permitido." }
  $v
}

function Assert-HubId($v) {
  if ($v -isnot [string] -or $v -cnotmatch '^[A-Z2-7]{7}(-[A-Z2-7]{7}){7}\z') { throw "este PC ainda não entrou num time (falta a central). Use o convite da central antes de proteger." }
  $v
}

# Only shown to people: invisible characters are dropped, not refused.
function Get-CleanName($v) {
  if ($v -isnot [string]) { return "" }
  $v = ($v -replace '[\p{Cc}\p{Cf}]', '').Trim()
  if ($v.Length -gt 100) { $v = $v.Substring(0, 100) }
  $v
}

# ---------- administrator-only files ----------

function New-Acl([string]$type, [string]$sddl) {
  $acl = New-Object $type
  # Without the audit section, which would need one more privilege.
  $acl.SetSecurityDescriptorSddlForm($sddl, [Security.AccessControl.AccessControlSections]"Access, Owner, Group")
  $acl
}

function Test-AdminOnly([string]$path) {
  # Unreadable counts as not ours.
  try { $acl = Get-Acl -LiteralPath $path } catch { return $false }
  $owner = $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value
  if (@($SYSTEM, $ADMINS) -notcontains $owner) { return $false }
  foreach ($r in $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
    if ($r.AccessControlType -ne "Allow" -or @($SYSTEM, $ADMINS) -contains $r.IdentityReference.Value) { continue }
    if (([int]$r.FileSystemRights) -band $WRITE_BITS) { return $false }
  }
  $true
}

function Test-Link([string]$path) {
  (([int][IO.File]::GetAttributes($path)) -band ([int][IO.FileAttributes]::ReparsePoint)) -ne 0
}

# The lock already installed by an administrator, or $null.
function Get-TrustedLock {
  if (-not (Test-Path -LiteralPath $lockPath -PathType Leaf)) { return $null }
  if ((Test-Link $lockDir) -or (Test-Link $lockPath)) { return $null }
  if (-not (Test-AdminOnly $lockDir) -or -not (Test-AdminOnly $lockPath)) { return $null }
  $j = Read-Json $lockPath
  @{ verifier = (Assert-Verifier $j.verifier); hubId = (Assert-HubId $j.hubId); hubName = (Get-CleanName $j.hubName) }
}

# ---------- scheduled task ----------

$service = New-Object -ComObject Schedule.Service
$service.Connect()
$rootFolder = $service.GetFolder("\")

function Get-TaskFolderOrNull { try { $service.GetFolder("\$taskFolder") } catch { $null } }
function Get-TaskOrNull { try { $service.GetFolder("\$taskFolder").GetTask($taskName) } catch { $null } }

# What the task runs. The employee can write this task until it is protected,
# so only the shape TwinFolders itself generates is accepted.
function Read-Task($task) {
  $doc = New-Object Xml.XmlDocument
  $doc.XmlResolver = $null
  $doc.LoadXml($task.Xml)
  $ns = New-Object Xml.XmlNamespaceManager $doc.NameTable
  $ns.AddNamespace("t", "http://schemas.microsoft.com/windows/2004/02/mit/task")
  $user = $doc.SelectSingleNode("/t:Task/t:Principals/t:Principal/t:UserId", $ns)
  $actions = @($doc.SelectNodes("/t:Task/t:Actions/*", $ns))
  if (-not $user -or $actions.Count -ne 1 -or $actions[0].LocalName -ne "Exec") { throw "a tarefa \$taskFolder\$taskName não é a que o TwinFolders cria. No app, desligue e ligue a sincronização, e rode de novo." }
  $command = $actions[0].SelectSingleNode("t:Command", $ns).InnerText.Trim().Trim('"')
  $argsNode = $actions[0].SelectSingleNode("t:Arguments", $ns)
  $arguments = if ($argsNode) { $argsNode.InnerText } else { "" }

  $token = '"[^"]*"|[^\s"]+'
  if ([regex]::Replace($arguments, $token, "").Trim()) { throw "a tarefa tem opções que o TwinFolders não usa." }
  $words = @([regex]::Matches($arguments, $token) | ForEach-Object { $_.Value.Trim('"') })
  $homeDir = ""; $port = 0
  for ($i = 0; $i -lt $words.Count; $i++) {
    $w = $words[$i]
    if ($i -eq 0 -and $w -ceq "serve") { continue }
    if ($w -match '(^|[\\=])\.\.(\\|\z)') { throw "a tarefa tem opções que o TwinFolders não usa." }
    if ($w -cmatch '^--home=([A-Za-z]:\\[^<>|?*\x00-\x1f]+)\z') { $homeDir = $Matches[1]; continue }
    if ($w -cmatch '^--gui-address=https://127\.0\.0\.1:([0-9]{2,5})\z') { $port = [int]$Matches[1]; continue }
    if ($w -cmatch '^--log-file=[A-Za-z]:\\[^<>|?*\x00-\x1f]+\z') { continue }
    if ($w -cmatch '^--log-max-(size|old-files)=[0-9]{1,12}\z') { continue }
    if ($w -cmatch '^--no-(browser|restart|upgrade|port-probing|console)\z') { continue }
    throw "a tarefa tem opções que o TwinFolders não usa."
  }
  if (-not $homeDir -or -not $port -or $words[0] -cne "serve") { throw "a tarefa tem opções que o TwinFolders não usa." }
  @{ sid = (Resolve-Sid $user.InnerText); command = $command; arguments = $arguments; homeDir = $homeDir; port = $port }
}

# Same as windows_task_xml in core/src/service.rs. The second trigger brings
# it back within 5 minutes; IgnoreNew makes it a no-op while running.
function New-TaskXml([string]$account, [string]$exe, $t) {
  $esc = { param($s) [Security.SecurityElement]::Escape($s) }
  @"
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>TwinFolders: Syncthing em segundo plano (sincronizacao de pastas)</Description>
  </RegistrationInfo>
  <Triggers>
    <LogonTrigger>
      <Enabled>true</Enabled>
      <UserId>$(& $esc $account)</UserId>
    </LogonTrigger>
    <TimeTrigger>
      <Repetition>
        <Interval>PT5M</Interval>
        <StopAtDurationEnd>false</StopAtDurationEnd>
      </Repetition>
      <StartBoundary>2020-01-01T00:00:00</StartBoundary>
      <Enabled>true</Enabled>
    </TimeTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <UserId>$(& $esc $account)</UserId>
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>true</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <IdleSettings>
      <StopOnIdleEnd>false</StopOnIdleEnd>
      <RestartOnIdle>false</RestartOnIdle>
    </IdleSettings>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>false</Hidden>
    <RunOnlyIfIdle>false</RunOnlyIfIdle>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>7</Priority>
    <RestartOnFailure>
      <Interval>PT1M</Interval>
      <Count>999</Count>
    </RestartOnFailure>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>$(& $esc $exe)</Command>
      <Arguments>$(& $esc $t.arguments)</Arguments>
      <WorkingDirectory>$(& $esc $t.homeDir)</WorkingDirectory>
    </Exec>
  </Actions>
</Task>
"@
}

# The folder was created by the employee, who therefore owns it: it has to go
# and be created again, or they could still replace what is inside.
function Remove-TaskAndFolder {
  $f = Get-TaskFolderOrNull
  if (-not $f) { return }
  if (Get-TaskOrNull) { $f.DeleteTask($taskName, 0) }
  $rootFolder.DeleteFolder($taskFolder, 0)
}

function Assert-OnlyOurTask {
  $f = Get-TaskFolderOrNull
  if (-not $f) { return }
  $others = @($f.GetTasks(1) | Where-Object { $_.Name -ne $taskName })
  if ($others.Count -or @($f.GetFolders(0)).Count) { throw "há outras tarefas na pasta \$taskFolder do Agendador de Tarefas. Apague-as (Agendador de Tarefas → Biblioteca → $taskFolder) e rode de novo." }
}

# $protected: the employee may see and start the task, not change it.
function Register-Task([string]$account, [string]$sid, [string]$exe, $t, [bool]$protected) {
  $rights = if ($protected) { "GRGX" } else { "FA" }
  $f = Get-TaskFolderOrNull
  if (-not $f) { $f = $rootFolder.CreateFolder($taskFolder, "D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;$rights;;;$sid)") }
  # 0x6 create or update; 0x10 do not add rights for the task's own account;
  # 3 = only in that account's session, no password stored.
  $xml = New-TaskXml $account $exe $t
  $f.RegisterTask($taskName, $xml, 0x16, $account, $null, 3, "D:P(A;;FA;;;SY)(A;;FA;;;BA)(A;;$rights;;;$sid)") | Out-Null
}

function Assert-Protected($object, [string]$sid, [bool]$employeeIsAdmin) {
  $sd = New-Object Security.AccessControl.RawSecurityDescriptor ($object.GetSecurityDescriptor(5)) # owner + access list
  if ($sd.Owner -and $sd.Owner.Value -eq $sid -and -not $employeeIsAdmin) { throw "a tarefa continuou pertencendo ao funcionário." }
  if (-not $sd.DiscretionaryAcl) { throw "a tarefa ficou sem permissões definidas." }
  foreach ($ace in $sd.DiscretionaryAcl) {
    if ($ace.AceType -ne "AccessAllowed" -or @($SYSTEM, $ADMINS) -contains $ace.SecurityIdentifier.Value) { continue }
    if ($ace.AccessMask -band $WRITE_BITS) { throw "a tarefa ainda pode ser mudada por $($ace.SecurityIdentifier.Value)." }
  }
}

# Our Syncthing only: this account's, with TwinFolders' data folder. A
# personal Syncthing of the same person is left alone.
function Get-OurProcess([string]$sid, $t) {
  @(Get-CimInstance Win32_Process -Filter "Name='syncthing.exe'" | Where-Object {
    $_.CommandLine -and $_.CommandLine.IndexOf("--home=$($t.homeDir)", [StringComparison]::OrdinalIgnoreCase) -ge 0 -and
    (Invoke-CimMethod -InputObject $_ -MethodName GetOwnerSid -ErrorAction SilentlyContinue).Sid -eq $sid
  })
}

function Stop-Ours([string]$sid, $t) {
  $task = Get-TaskOrNull
  if ($task) { $task.Stop(0) }
  for ($i = 0; $i -lt 20; $i++) {
    if (-not @(Get-OurProcess $sid $t).Count) { return }
    # Stopping the task may leave the program behind.
    if ($i -ge 6) { Get-OurProcess $sid $t | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue } }
    Start-Sleep -Milliseconds 500
  }
  throw "não foi possível parar o Syncthing para trocá-lo."
}

function Start-Ours { (Get-TaskOrNull).Run($null) | Out-Null }

# Empty $exe: any path (winget starts it through a link, reported as its target).
function Wait-Ours([string]$sid, $t, [string]$exe) {
  $end = (Get-Date).AddSeconds(90)
  while ((Get-Date) -lt $end) {
    $ids = @(Get-OurProcess $sid $t | Where-Object { -not $exe -or $_.ExecutablePath -eq $exe } | ForEach-Object { $_.ProcessId })
    if ($ids.Count) {
      $l = @(Get-NetTCPConnection -LocalPort $t.port -State Listen -ErrorAction SilentlyContinue | Where-Object { $ids -contains $_.OwningProcess })
      if ($l.Count) { return $true }
    }
    Start-Sleep -Seconds 1
  }
  $false
}

# ---------- firewall ----------

function Remove-Rule { Get-NetFirewallRule -Name $rule -ErrorAction SilentlyContinue | Remove-NetFirewallRule }

function Add-Rule([string]$exe) {
  Remove-Rule
  New-NetFirewallRule -Name $rule -DisplayName "TwinFolders Syncthing (redes privadas)" -Direction Inbound -Program $exe -Profile Private -Action Allow | Out-Null
}

# ---------- undo ----------

if ($Undo) {
  Say "Tirando a proteção do TwinFolders"
  $problems = @()
  try {
    $task = Get-TaskOrNull
    if ($task) {
      $t = Read-Task $task
      if ($AccountName -and (Resolve-Sid $AccountName) -ne $t.sid) { throw "a sincronização deste PC é da conta $(Get-AccountOf $t.sid), não de $AccountName." }
      $account = Get-AccountOf $t.sid
      Assert-OnlyOurTask
      $wasRunning = @(Get-OurProcess $t.sid $t).Count -gt 0
      Stop-Ours $t.sid $t
      try {
        Remove-TaskAndFolder
      } finally {
        # The old task may have started it again since it was stopped.
        try { Stop-Ours $t.sid $t } catch { }
        Register-Task $account $t.sid $t.command $t $false
        if ($wasRunning) { Start-Ours }
      }
      if ($wasRunning -and -not (Wait-Ours $t.sid $t "")) { throw "a tarefa foi devolvida, mas a sincronização não voltou. Reinicie o PC." }
      Info "A tarefa voltou a ser da conta $account."
    } else { Info "Não havia tarefa registrada." }
  } catch { $problems += "tarefa: $($_.Exception.Message)" }

  try { Remove-Rule; Info "Regra de firewall removida." } catch { $problems += "firewall: $($_.Exception.Message)" }

  try {
    if (Test-Path -LiteralPath $lockDir) {
      if (Test-Link $lockDir) { throw "$lockDir é um atalho; apague-o à mão." }
      if (Test-Path -LiteralPath $lockPath) { [IO.File]::Delete($lockPath) }
      if (-not @(Get-ChildItem -LiteralPath $lockDir -Force).Count) { [IO.Directory]::Delete($lockDir) }
    }
    Info "Senha fixada pelo administrador removida."
  } catch { $problems += "senha: $($_.Exception.Message)" }

  if ($problems.Count) { Die "parte da proteção continua: $($problems -join ' | '). Corrija e rode de novo com -Undo." }
  Say "Pronto"
  Info "As pastas, os arquivos e os dados do Syncthing não foram tocados."
  Info "O app deste PC ainda pede a senha da central. Se ela foi esquecida, veja"
  Info "'Se esquecer a senha' no guia do escritório (docs/implantacao-escritorio.md)."
  Info "Sem a regra de firewall, o Windows pode perguntar de novo sobre o syncthing.exe."
  Finish 0
}

# ---------- protect ----------

$rollback = New-Object Collections.Stack
$stage = ""
try {
  Say "1/5 · Conferindo (nada muda ainda)"
  if (-not $AccountName) { $AccountName = [Security.Principal.WindowsIdentity]::GetCurrent().Name }
  $sid = Resolve-Sid $AccountName
  $account = Get-AccountOf $sid
  $employeeIsAdmin = Test-LocalAdmin $sid
  Info "Conta do funcionário: $account"
  if ($employeeIsAdmin) {
    Warn "$account é ADMINISTRADOR deste PC. Um administrador consegue desfazer"
    Warn "qualquer proteção. Troque a conta para 'Usuário Padrão' (guia do escritório) e rode de novo."
  } elseif ($null -eq $employeeIsAdmin) {
    Warn "não deu para ler o grupo Administradores. Confira à mão que $account é 'Usuário Padrão'."
  }

  if (-not @("twinfolders-app.exe", "TwinFolders.exe" | Where-Object { Test-Path -LiteralPath (Join-Path $installDir $_) -PathType Leaf }).Count) {
    throw "o TwinFolders não está instalado para todos os usuários (em $installDir). Instale pelo arquivo .msi, não pelo -setup.exe, e rode de novo."
  }
  $profileDir = Get-ProfileDir $sid
  if (@(Get-ChildItem -Path (Join-Path $profileDir "AppData\Local\TwinFolders\*.exe") -ErrorAction SilentlyContinue).Count) {
    Warn "há também uma cópia do TwinFolders instalada só para essa conta (pelo -setup.exe). Desinstale essa cópia."
  }

  if (-not $AppConfig) { $AppConfig = Join-Path $profileDir "AppData\Roaming\dev.twinfolders.app" }
  $trusted = Get-TrustedLock
  $employeeLock = Join-Path $AppConfig "lock.json"
  if (-not $trusted) {
    if (-not (Test-Path -LiteralPath $employeeLock)) { throw "este PC não tem a senha da central. Crie a senha na central ANTES de gerar o convite e entre no time com um convite novo." }
    $verifier = Assert-Verifier (Read-Json $employeeLock).verifier
    $ws = Read-Json (Join-Path $AppConfig "workspace.json")
    if ($ws.role -isnot [string] -or $ws.role -cne "member") { throw "este PC não está como 'Computador do time'. Entre no time com o convite da central e rode de novo." }
    $hubId = Assert-HubId $ws.hubId
    $hubName = Get-CleanName $ws.hubName
  } else {
    # Already protected: what the administrator fixed stays. The employee's
    # copy may have been edited since.
    $verifier = $trusted.verifier; $hubId = $trusted.hubId; $hubName = $trusted.hubName
    if (Test-Path -LiteralPath $employeeLock) {
      $now = $null
      try { $now = Assert-Verifier (Read-Json $employeeLock).verifier } catch { }
      if ($now -cne $verifier) { Warn "a senha guardada na conta do funcionário é diferente da já fixada; vale a já fixada. Para trocar, rode com -Undo antes." }
    }
  }
  $shownHub = if ($hubName) { "$hubName ($($hubId.Substring(0, 7)))" } else { $hubId.Substring(0, 7) }
  Info "Central: $shownHub"

  $task = Get-TaskOrNull
  if (-not $task) { throw "a sincronização ainda não foi ligada neste PC. Abra o TwinFolders na conta do funcionário, clique em 'Ligar agora' e rode de novo." }
  $t = Read-Task $task
  if ($t.sid -ne $sid) { throw "a sincronização deste PC é da conta $(Get-AccountOf $t.sid). Use -AccountName com ela." }
  Assert-OnlyOurTask
  $wasRunning = @(Get-OurProcess $sid $t).Count -gt 0

  # The program: from Program Files as it is, or a copy checked in a folder
  # only administrators can open. It is never run here.
  $exe = $binExe
  $source = if ($SyncthingExe) { $SyncthingExe } else { $t.command }
  if ($source -notmatch '^[A-Za-z]:\\') { throw "o programa da tarefa não tem um caminho completo: $source" }
  if (-not (Test-Path -LiteralPath $source -PathType Leaf)) { throw "programa não encontrado: $source" }
  if (Test-Link $source) {
    # winget puts a link on the PATH; follow it once.
    $target = @((Get-Item -LiteralPath $source -Force).Target)[0]
    if (-not $target) { throw "não foi possível seguir o atalho $source" }
    if (-not [IO.Path]::IsPathRooted($target)) { $target = Join-Path (Split-Path -Parent $source) $target }
    $source = $target
  }
  $source = Resolve-PlainPath $source
  # Other folders in Program Files may be writable by everyone.
  $needCopy = -not (($source -eq $binExe) -and (Test-AdminOnly $binDir) -and (Test-AdminOnly $binExe))
  if (-not $needCopy) {
    $exe = $source
    Info "Programa já protegido: $exe"
  } else {
    if (-not (Test-Path -LiteralPath $binDir)) { [IO.Directory]::CreateDirectory($binDir, (New-Acl "Security.AccessControl.DirectorySecurity" $lockDirSddl)) | Out-Null }
    $binDir = Resolve-PlainPath $binDir
    $stage = Join-Path $binDir ("conferindo-" + [guid]::NewGuid().ToString("N"))
    [IO.Directory]::CreateDirectory($stage, (New-Acl "Security.AccessControl.DirectorySecurity" $stageSddl)) | Out-Null
    $staged = Join-Path $stage "syncthing.exe"
    [IO.File]::Copy($source, $staged)
    if ($SyncthingExe) {
      Info "Usando o syncthing.exe escolhido pelo administrador: $source"
    } else {
      # The employee can write to that place, so the file must prove that it
      # is Syncthing's own release (signed by its publisher).
      $sig = Get-AuthenticodeSignature -LiteralPath $staged
      $publisher = if ($sig.SignerCertificate) { $sig.SignerCertificate.GetNameInfo([Security.Cryptography.X509Certificates.X509NameType]::SimpleName, $false) } else { "" }
      if ($sig.Status -ne "Valid" -or @("Stifelsen Syncthing", "Syncthing Foundation", "Kastelo AB") -notcontains $publisher) {
        throw "o syncthing.exe da conta do funcionário não tem a assinatura digital do Syncthing (situação: $($sig.Status); assinado por: '$publisher'). Baixe o oficial em https://syncthing.net/downloads/, extraia numa pasta sua e rode de novo com -SyncthingExe <caminho do syncthing.exe>."
      }
      Info "Syncthing conferido: assinado por $publisher."
    }
  }
  if ((Test-Path -LiteralPath $lockDir) -and (Test-Link $lockDir)) { throw "$lockDir é um atalho (link) e não deveria. Apague-o e rode de novo." }

  Say "2/5 · Senha e central, onde só o administrador escreve"
  if ($trusted) {
    Info "Já estavam fixadas; mantidas."
  } else {
    if ((Test-Path -LiteralPath $lockDir) -and ((Test-Link $lockDir) -or -not (Test-AdminOnly $lockDir))) {
      # Standard users can create folders in ProgramData. Never change the
      # permissions of one that is there: it can be swapped for a link to any
      # other folder at that moment. Start from a new one.
      $aside = "$lockDir.antiga-" + [guid]::NewGuid().ToString("N").Substring(0, 8)
      [IO.Directory]::Move($lockDir, $aside)
      Warn "já havia uma pasta $lockDir criada por outra conta. Foi guardada como $aside; pode apagar."
    }
    if (-not (Test-Path -LiteralPath $lockDir)) {
      [IO.Directory]::CreateDirectory($lockDir, (New-Acl "Security.AccessControl.DirectorySecurity" $lockDirSddl)) | Out-Null
      $rollback.Push({ if (-not @(Get-ChildItem -LiteralPath $lockDir -Force).Count) { [IO.Directory]::Delete($lockDir) } })
    }
    # CreateDirectory succeeds on one that appeared meanwhile: check again.
    if ((Test-Link $lockDir) -or -not (Test-AdminOnly $lockDir)) { throw "a pasta $lockDir não ficou só do administrador." }
    if (Test-Path -LiteralPath $lockPath) { [IO.File]::Delete($lockPath) }

    $data = [ordered]@{ verifier = $verifier; hubId = $hubId }
    if ($hubName) { $data.hubName = $hubName }
    $bytes = (New-Object Text.UTF8Encoding $false).GetBytes((ConvertTo-Json -InputObject $data))
    $rollback.Push({ if (Test-Path -LiteralPath $lockPath) { [IO.File]::Delete($lockPath) } })
    $fs = New-Object IO.FileStream($lockPath, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
    try { $fs.Write($bytes, 0, $bytes.Length) } finally { $fs.Dispose() }
    (Get-Item -LiteralPath $lockPath -Force).SetAccessControl((New-Acl "Security.AccessControl.FileSecurity" $lockFileSddl))
    if (-not (Test-AdminOnly $lockPath)) { throw "o arquivo da senha não ficou só do administrador." }
    Info $lockPath
  }

  # From here the running service changes; on error it goes back to the old
  # program, and to the old permissions (protected only if it already was).
  $rollback.Push({
    try { Stop-Ours $sid $t } catch { }
    try { Remove-TaskAndFolder } catch { }
    Register-Task $account $sid $t.command $t ([bool]$trusted)
    if ($wasRunning) { Start-Ours }
  })
  Stop-Ours $sid $t

  Say "3/5 · Programa em Program Files"
  if ($needCopy) {
    if (Test-Path -LiteralPath $exe) {
      $previous = Join-Path $stage "anterior.exe"
      [IO.File]::Copy($exe, $previous)
      # Pushed after the task step, so it runs before the old task starts.
      $rollback.Push({ try { Stop-Ours $sid $t } catch { }; [IO.File]::Copy($previous, $exe, $true) })
    } else {
      $rollback.Push({ try { Stop-Ours $sid $t } catch { }; [IO.File]::Delete($exe) })
    }
    [IO.File]::Copy($staged, $exe, $true)
  }
  Info $exe

  Say "4/5 · Firewall: só redes privadas"
  $oldRule = Get-NetFirewallRule -Name $rule -ErrorAction SilentlyContinue
  $oldProgram = if ($oldRule) { ($oldRule | Get-NetFirewallApplicationFilter).Program } else { "" }
  $rollback.Push({ if ($oldProgram) { Add-Rule $oldProgram } else { Remove-Rule } })
  Add-Rule $exe
  Info "Entrada liberada para esse programa quando a rede é 'Privada'."
  $blocked = @(Get-NetFirewallApplicationFilter -Program $exe -ErrorAction SilentlyContinue | Get-NetFirewallRule -ErrorAction SilentlyContinue | Where-Object { $_.Action -eq "Block" -and $_.Enabled -eq "True" })
  if ($blocked.Count) { Warn "há uma regra do Windows bloqueando esse programa ('$($blocked[0].DisplayName)'); apague-a no Firewall do Windows." }
  foreach ($n in @(Get-NetConnectionProfile -ErrorAction SilentlyContinue | Where-Object { $_.NetworkCategory -ne "Private" })) {
    Warn "a rede '$($n.Name)' ($($n.InterfaceAlias)) está como '$($n.NetworkCategory)', não como Privada: por ela, os outros computadores não conseguem iniciar a conexão com este."
  }

  Say "5/5 · Tarefa que só o administrador muda"
  Remove-TaskAndFolder
  # The old task may have started it again since it was stopped.
  Stop-Ours $sid $t
  Register-Task $account $sid $exe $t $true
  Assert-Protected (Get-TaskFolderOrNull) $sid ([bool]$employeeIsAdmin)
  Assert-Protected (Get-TaskOrNull) $sid ([bool]$employeeIsAdmin)
  $running = $false
  try { Start-Ours; $running = Wait-Ours $sid $t $exe } catch { if ($wasRunning) { throw } }
  if ($wasRunning -and -not $running) { throw "a sincronização não voltou a funcionar com a proteção." }
  Info "Roda na conta $account, sem poderes de administrador, e volta em até 5 minutos se for encerrada."
} catch {
  $why = $_.Exception.Message
  $left = @()
  $changed = $rollback.Count -gt 0
  while ($rollback.Count) {
    $step = $rollback.Pop()
    try { & $step } catch { $left += $_.Exception.Message }
  }
  if ($stage) { Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue }
  if ($left.Count) { Die "$why`nE nem tudo voltou ao que era: $($left -join ' | '). Reinicie o PC e confira se a sincronização está ligada." }
  if ($changed) { Die "$why`nTudo voltou a ser como era antes; a sincronização continua, sem a proteção nova." }
  Die "$why`nNada foi mudado."
}
if ($stage) { Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue }

Say "Pronto: este PC está protegido"
Info "Conta do funcionário:  $account"
Info "Central:               $shownHub  ← confira se é a sua"
Info "Sincronização:         $(if ($running) { 'funcionando' } else { 'começa quando o funcionário entrar no Windows' })"
if ($employeeIsAdmin) { Warn "a conta ainda é de ADMINISTRADOR: a proteção só vale depois de trocá-la para 'Usuário Padrão'." }
Info "Agora confira, na conta do funcionário: no TwinFolders, a SUA senha tem que abrir as mudanças."
Info "Se não abrir, a senha foi trocada antes da proteção: rode com -Undo e refaça o convite."
Info "Para desfazer: execute este script, como administrador, com -Undo"
Finish 0
