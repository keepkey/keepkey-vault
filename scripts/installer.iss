; KeepKey Vault - Inno Setup Installer Script
; This file is generated/maintained alongside build-windows-production.ps1
; NOTE: Install dir uses "KeepKeyVault" (no space) because Bun Workers
; silently fail when the file path contains spaces.

#define MyAppName "KeepKey Vault"
#define MyAppDirName "KeepKeyVault"
#define MyAppPublisher "KEY HODLERS LLC"
#define MyAppURL "https://github.com/keepkey/keepkey-vault"
#define MyAppExeName "KeepKeyVault.exe"

; Version and source dir are passed via /D command line defines
; e.g. ISCC /DMyAppVersion=1.0.0 /DMySourceDir=C:\path\to\build

[Setup]
AppId={{B8E3F2A1-5C7D-4E9F-A1B2-3C4D5E6F7A8B}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppVerName={#MyAppName} {#MyAppVersion}
AppPublisher={#MyAppPublisher}
AppPublisherURL={#MyAppURL}
AppSupportURL={#MyAppURL}
; Per-user install ONLY. The bundled Bun runtime opens its own program files with
; a write-class right (FILE_WRITE_ATTRIBUTES) even for read-only reads; a normal
; (non-elevated, medium-integrity) process is denied that on a read-only Program
; Files ACL, so the app hangs at the splash on launch. Installing under the user's
; writable LOCALAPPDATA avoids this. Do NOT change back to {autopf} -- an elevated
; "all users" install lands in read-only Program Files and breaks the app.
DefaultDirName={localappdata}\Programs\{#MyAppDirName}
DefaultGroupName={#MyAppName}
DisableProgramGroupPage=yes
OutputDir={#MyOutputDir}
#ifdef Compact
OutputBaseFilename=KeepKey-Vault-{#MyAppVersion}-win-x64-compact-setup
#else
OutputBaseFilename=KeepKey-Vault-{#MyAppVersion}-win-x64-setup
#endif
SetupIconFile={#MySourceDir}\Resources\app-real.ico
Compression=lzma2
SolidCompression=yes
; Produce a true one-file x64 installer. Signing must happen *inside* ISCC, not
; only after compilation: Inno then signs Setup, its extracted temporary engine,
; and the generated uninstaller. This is required by Smart App Control / WDAC.
UseSetupLdr=x64
#ifdef EnableSigning
SignTool=keepkey
SignedUninstaller=yes
#else
SignedUninstaller=no
#endif
WizardStyle=modern
WizardImageFile={#MyScriptDir}\installer-wizard.bmp
WizardSmallImageFile={#MyScriptDir}\installer-small.bmp
; Never request elevation and never offer the "all users" choice -- an elevated /
; Program Files install lands in a read-only location the runtime cannot start
; from (see the DefaultDirName note above). Removing
; PrivilegesRequiredOverridesAllowed=dialog removes the all-users option entirely.
PrivilegesRequired=lowest
UninstallDisplayIcon={app}\Resources\app-real.ico
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.17763
SetupLogging=yes

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"

; Upgrades between the two profiles share the same app ID. Retire only the
; previous worker, never any wallet, chain or user-provided data.
[InstallDelete]
#ifdef Compact
Type: files; Name: "{app}\Resources\app\monero-cli.exe"
#else
Type: files; Name: "{app}\Resources\app\monero-cli.js"
#endif

[Files]
Source: "{#MySourceDir}\KeepKeyVault.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#MySourceDir}\KeepKeyVault.exe.manifest"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#MySourceDir}\bin\*"; DestDir: "{app}\bin"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "{#MySourceDir}\Resources\*"; DestDir: "{app}\Resources"; Flags: ignoreversion recursesubdirs createallsubdirs
#ifndef Compact
; Full offline WebView2 runtime installer. The old Evergreen bootstrapper could
; silently fail behind proxies or Edge Update policy, leaving a splash-only app.
Source: "{#MySourceDir}\MicrosoftEdgeWebView2RuntimeInstallerX64.exe"; DestDir: "{tmp}"; Flags: ignoreversion deleteafterinstall
#endif

[Icons]
Name: "{group}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; IconFilename: "{app}\Resources\app-real.ico"
Name: "{group}\Uninstall {#MyAppName}"; Filename: "{uninstallexe}"
Name: "{autodesktop}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; IconFilename: "{app}\Resources\app-real.ico"; Tasks: desktopicon

[Run]
Filename: "{app}\{#MyAppExeName}"; Description: "{cm:LaunchProgram,{#StringChange(MyAppName, '&', '&&')}}"; Flags: nowait postinstall skipifsilent

[Code]
{ Defense in depth for the per-user install requirement (see [Setup] notes). }
function IsUnderProgramFiles(Path: String): Boolean;
var
  L, Pf, Pf32: String;
begin
  L := Lowercase(Path);
  Pf := Lowercase(ExpandConstant('{commonpf}'));
  Pf32 := Lowercase(ExpandConstant('{commonpf32}'));
  Result := ((Pf <> '') and (Pos(Pf, L) = 1)) or ((Pf32 <> '') and (Pos(Pf32, L) = 1));
end;

#ifdef Compact
{ EdgeUpdate uses the 32-bit registry view for the per-machine client on x64.
  A stale registration or an orphaned file alone must not qualify. }
function HasEvergreen(RootKey: HKEY; Root: String): Boolean;
var
  VersionText: String;
  Version: Int64;
begin
  Result := RegQueryStringValue(RootKey,
    'Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}',
    'pv', VersionText) and StrToVersion(VersionText, Version) and (Version > 0) and
    FileExists(AddBackslash(Root) + 'Microsoft\EdgeWebView\Application\' +
      VersionToStr(Version) + '\msedgewebview2.exe');
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := '';
  if not (HasEvergreen(HKLM32, ExpandConstant('{commonpf32}')) or
          HasEvergreen(HKCU, ExpandConstant('{localappdata}'))) then
  begin
    Result := 'Compact setup requires Microsoft Edge WebView2 Runtime. ' +
      'Use the full KeepKey Vault installer or install WebView2 from Microsoft and retry.';
    Log(Result);
  end;
end;
#else
function WebView2InstalledIn(Root: String): Boolean;
var
  FindRec: TFindRec;
  ApplicationDir: String;
begin
  Result := False;
  ApplicationDir := AddBackslash(Root) + 'Microsoft\EdgeWebView\Application';
  if FindFirst(ApplicationDir + '\*', FindRec) then
  begin
    try
      repeat
        if ((FindRec.Attributes and FILE_ATTRIBUTE_DIRECTORY) <> 0) and
           (FindRec.Name <> '.') and (FindRec.Name <> '..') and
           FileExists(ApplicationDir + '\' + FindRec.Name + '\msedgewebview2.exe') then
        begin
          Result := True;
          Exit;
        end;
      until not FindNext(FindRec);
    finally
      FindClose(FindRec);
    end;
  end;
end;

function WebView2Installed(): Boolean;
begin
  Result := WebView2InstalledIn(ExpandConstant('{commonpf32}')) or
            WebView2InstalledIn(ExpandConstant('{localappdata}'));
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  ResultCode: Integer;
  InstallerPath: String;
begin
  if (CurStep <> ssPostInstall) or WebView2Installed() then
    Exit;

  ResultCode := -1;
  InstallerPath := ExpandConstant('{tmp}\MicrosoftEdgeWebView2RuntimeInstallerX64.exe');
  WizardForm.StatusLabel.Caption := 'Installing the Microsoft WebView2 Runtime...';
  if (not Exec(InstallerPath, '/silent /install', '', SW_HIDE, ewWaitUntilTerminated, ResultCode)) or
     (not WebView2Installed()) then
    RaiseException('Microsoft WebView2 Runtime could not be installed (exit code ' +
      IntToStr(ResultCode) + '). KeepKey Vault was not launched because WebView2 is required.');
end;

#endif

function InitializeSetup(): Boolean;
var
  StaleDir: String;
begin
  Result := True;
  { Warn about a previous broken system-wide ("all users") install in Program Files. }
  StaleDir := ExpandConstant('{commonpf}\{#MyAppDirName}');
  { Skip the prompt on /SILENT|/VERYSILENT -- /SUPPRESSMSGBOXES does NOT suppress a
    Code-section MsgBox, so an unattended install would hang here. The install still
    proceeds; the warning is informational only. }
  if DirExists(StaleDir) and (not WizardSilent) then
    MsgBox('A previous system-wide installation was found at:' + #13#10 + StaleDir + #13#10#13#10 +
           'That copy cannot start when launched normally because it lives in a read-only location.' + #13#10#13#10 +
           'This installer will set up a working per-user copy. Afterwards, please remove the old one ' +
           'from Settings > Apps (removing it requires administrator).',
           mbInformation, MB_OK);
end;

function NextButtonClick(CurPageID: Integer): Boolean;
begin
  Result := True;
  { Refuse a Program Files target even if the user browses to one or runs setup }
  { elevated -- the runtime cannot launch from a read-only directory. }
  { NextButtonClick also fires on silent installs (Inno simulates the clicks), so
    a /SILENT /DIR="C:\Program Files\..." is still rejected here -- but suppress the
    blocking MsgBox when silent so the abort is clean rather than a hang. }
  if CurPageID = wpSelectDir then
    if IsUnderProgramFiles(WizardDirValue) then
    begin
      if not WizardSilent then
        MsgBox('KeepKey Vault must be installed in a writable, per-user location ' +
               '(not under Program Files).' + #13#10#13#10 +
               'Please choose a folder under your user profile, for example:' + #13#10 +
               ExpandConstant('{localappdata}\Programs\{#MyAppDirName}'),
               mbError, MB_OK);
      Result := False;
    end;
end;
