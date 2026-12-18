[Setup]
AppId=com.coder42y.scenix
AppName=Scenix
AppVersion={#ScenixVersion}
DefaultDirName={localappdata}\Programs\Scenix
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
UninstallDisplayIcon={app}\Scenix.exe
DisableProgramGroupPage=yes
DisableDirPage=yes
CloseApplications=no
RestartApplications=no
WizardStyle=modern
Compression=lzma2/fast
SolidCompression=yes

[Files]
Source: "..\out\Scenix-win32-x64\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\Scenix"; Filename: "{app}\Scenix.exe"; WorkingDir: "{app}"; AppUserModelID: "com.coder42y.scenix"

[Run]
Filename: "{app}\Scenix.exe"; Description: "{cm:LaunchProgram,Scenix}"; Flags: nowait postinstall skipifsilent
