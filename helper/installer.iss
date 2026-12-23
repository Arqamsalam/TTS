; Makes Aloud-Setup.exe. It installs for the current user only, so it needs no administrator.
[Setup]
AppId={{7E1C6B0E-5C0B-4B56-9C1F-0A10D6A10D01}
AppName=Aloud
; Raise this number to publish a new download.
AppVersion=1.0.0
DefaultDirName={autopf}\Aloud
PrivilegesRequired=lowest
DisableProgramGroupPage=yes
DisableDirPage=yes
OutputDir=..\dist
OutputBaseFilename=Aloud-Setup
SetupIconFile=..\build\aloud.ico
UninstallDisplayIcon={app}\Aloud.exe
Compression=lzma2
SolidCompression=yes
AppMutex=AloudHelper
WizardStyle=modern

[Tasks]
Name: startup; Description: "Start Aloud when Windows starts"

[Files]
Source: "..\dist\Aloud\*"; DestDir: "{app}"; Flags: recursesubdirs ignoreversion
Source: "..\build\Licences.txt"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{userprograms}\Aloud"; Filename: "{app}\Aloud.exe"

[Registry]
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: string; ValueName: "Aloud"; ValueData: """{app}\Aloud.exe"""; Tasks: startup
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: none; ValueName: "Aloud"; Flags: uninsdeletevalue dontcreatekey

[Run]
Filename: "{app}\Aloud.exe"; Description: "Open Aloud"; Flags: nowait postinstall skipifsilent

[UninstallDelete]
Type: filesandordirs; Name: "{localappdata}\Aloud"
