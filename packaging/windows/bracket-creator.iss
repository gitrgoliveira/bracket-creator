; Inno Setup script for the Windows installer of Bracket Creator.
;
; Build it with packaging/windows/build-installer.ps1, which passes the
; settings below on the ISCC command line; it wraps the bracket-creator.exe
; goreleaser built (from its Windows zip), so the installer and the zip carry
; the same program file.
;
; What it does:
;   - installs for everyone on the computer, in Program Files, asking for
;     administrator approval once;
;   - adds a Start-menu entry for all users, pointing at that program file,
;     whose own icon is the logo;
;   - adds one Windows Firewall inbound rule for the installed program, on
;     private and public networks, so courts, screens and phones can connect
;     on the first launch with no firewall prompt. Any rule of the same name
;     for the same program is deleted first, so an upgrade or a reinstall
;     leaves exactly one; the uninstaller removes it;
;   - refuses to go ahead while the program runs (AppMutex: the program holds
;     the named mutex BracketCreatorRunning) and asks the organiser to quit it
;     from its tray icon and try again. It never ends a running tournament by
;     itself (CloseApplications=no);
;   - never touches a tournament data folder or the remembered-folder file
;     (%APPDATA%\bracket-creator\launcher.json): the installer writes only into
;     its own folder in Program Files, and the uninstaller removes only what
;     the installer put there.
;
; Settings (ISCC /D<name>=<value>):
;   SourceExe       path to the bracket-creator.exe to install (required)
;   AppVersion      the version shown in Apps and Features (required)
;   NumericVersion  the same version as four numbers, a.b.c.d, for the
;                   installer file's own version resource (required)
;   OutputName      the installer's file name without .exe (required)

#ifndef SourceExe
  #error SourceExe is not set: pass /DSourceExe=<path to bracket-creator.exe>
#endif
#ifndef AppVersion
  #error AppVersion is not set: pass /DAppVersion=<version>
#endif
#ifndef NumericVersion
  #error NumericVersion is not set: pass /DNumericVersion=<a.b.c.d>
#endif
#ifndef OutputName
  #error OutputName is not set: pass /DOutputName=<installer file name>
#endif

#define AppName "Bracket Creator"
#define ExeName "bracket-creator.exe"
#define FirewallRule "Bracket Creator"
#define RepoRoot AddBackslash(SourcePath) + "..\.."

[Setup]
; AppId names this program to Windows across versions: an upgrade finds the
; earlier install by it. Never change it.
AppId={{4015c89c-4091-4c5a-b6db-afea52008412}
AppName={#AppName}
AppVersion={#AppVersion}
AppVerName={#AppName} {#AppVersion}
AppPublisher=gitrgoliveira
AppPublisherURL=https://github.com/gitrgoliveira/bracket-creator
AppSupportURL=https://github.com/gitrgoliveira/bracket-creator/issues
AppUpdatesURL=https://github.com/gitrgoliveira/bracket-creator/releases
VersionInfoVersion={#NumericVersion}
VersionInfoProductName={#AppName}
VersionInfoProductTextVersion={#AppVersion}
; Everyone on the computer, in Program Files, with one administrator approval.
PrivilegesRequired=admin
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
DefaultDirName={autopf}\{#AppName}
DisableDirPage=auto
DisableProgramGroupPage=yes
UsePreviousAppDir=yes
; The program holds this mutex while it runs; Setup and the uninstaller wait
; for the organiser to quit it rather than replace a running program.
AppMutex=BracketCreatorRunning
; Never offer to close the running program: that would end a tournament.
CloseApplications=no
RestartApplications=no
SetupIconFile={#RepoRoot}\logo\icons\app.ico
UninstallDisplayIcon={app}\{#ExeName}
UninstallDisplayName={#AppName}
WizardStyle=modern
OutputBaseFilename={#OutputName}
Compression=lzma2
SolidCompression=yes

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Messages]
SetupAppRunningError=%1 is running, so it cannot be replaced now. Quit it first: click its icon in the notification area at the right of the taskbar (behind the ^ arrow if it is hidden) and choose Quit, or press Ctrl+C in the command window it runs in. Then click OK to carry on, or Cancel to stop.
UninstallAppRunningError=%1 is running, so it cannot be removed now. Quit it first: click its icon in the notification area at the right of the taskbar (behind the ^ arrow if it is hidden) and choose Quit, or press Ctrl+C in the command window it runs in. Then click OK to carry on, or Cancel to stop.

[Files]
Source: "{#SourceExe}"; DestDir: "{app}"; DestName: "{#ExeName}"; Flags: ignoreversion
Source: "{#RepoRoot}\LICENSE"; DestDir: "{app}"; DestName: "LICENSE.txt"; Flags: ignoreversion
Source: "{#RepoRoot}\README.md"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{autoprograms}\{#AppName}"; Filename: "{app}\{#ExeName}"; Comment: "Open a kendo tournament and run it from this computer"

[Run]
; Delete any earlier rule for this program first (it fails harmlessly when
; there is none), then add the one rule, so an upgrade leaves exactly one.
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""{#FirewallRule}"" program=""{app}\{#ExeName}"""; Flags: runhidden waituntilterminated; StatusMsg: "Allowing courts, screens and phones to connect..."
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall add rule name=""{#FirewallRule}"" dir=in action=allow program=""{app}\{#ExeName}"" enable=yes profile=private,public"; Flags: runhidden waituntilterminated; StatusMsg: "Allowing courts, screens and phones to connect..."
; The last page's "Launch" box, run as the organiser rather than as the
; administrator Setup runs as; a silent install skips it.
Filename: "{app}\{#ExeName}"; Description: "Launch {#AppName}"; Flags: nowait postinstall skipifsilent runasoriginaluser

[UninstallRun]
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""{#FirewallRule}"" program=""{app}\{#ExeName}"""; Flags: runhidden waituntilterminated; RunOnceId: "DeleteFirewallRule"
