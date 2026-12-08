Unicode True
!include "MUI2.nsh"
!include "x64.nsh"

Name "MinionHub"
OutFile "${OUTPUT_FILE}"
InstallDir "$LOCALAPPDATA\Programs\MinionHub"
InstallDirRegKey HKCU "Software\MinionHub" "InstallDir"
RequestExecutionLevel user
SetCompressor /SOLID zlib
VIProductVersion "${APP_VERSION}.0"
VIAddVersionKey "ProductName" "MinionHub"
VIAddVersionKey "FileDescription" "MinionHub Setup"
VIAddVersionKey "FileVersion" "${APP_VERSION}"
VIAddVersionKey "ProductVersion" "${APP_VERSION}"
VIAddVersionKey "LegalCopyright" "MinionHub"

!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN "$INSTDIR\MinionHub.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Запустить MinionHub"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "Russian"
!insertmacro MUI_LANGUAGE "English"

Function .onInit
  ${IfNot} ${RunningX64}
    MessageBox MB_ICONSTOP "MinionHub требует 64-разрядную Windows."
    Abort
  ${EndIf}
FunctionEnd

Section "MinionHub"
  SetShellVarContext current
  IfFileExists "$INSTDIR\MinionHub.exe" 0 files
  ClearErrors
  FileOpen $0 "$INSTDIR\MinionHub.exe" a
  IfErrors running
  FileClose $0
  Goto files
running:
  MessageBox MB_ICONEXCLAMATION "Закройте MinionHub перед обновлением." /SD IDOK
  Abort
files:
  SetOutPath "$INSTDIR"
  File /r "${PAYLOAD_DIRECTORY}\*"
  IfErrors failed
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  WriteRegStr HKCU "Software\MinionHub" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\MinionHub" "DisplayName" "MinionHub"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\MinionHub" "DisplayVersion" "${APP_VERSION}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\MinionHub" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\MinionHub" "DisplayIcon" "$INSTDIR\MinionHub.exe"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\MinionHub" "UninstallString" '$\"$INSTDIR\Uninstall.exe$\"'
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\MinionHub" "NoModify" 1
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\MinionHub" "NoRepair" 1
  CreateDirectory "$SMPROGRAMS\MinionHub"
  CreateShortCut "$SMPROGRAMS\MinionHub\MinionHub.lnk" "$INSTDIR\MinionHub.exe"
  CreateShortCut "$DESKTOP\MinionHub.lnk" "$INSTDIR\MinionHub.exe"
  Goto finished
failed:
  MessageBox MB_ICONSTOP "Не удалось установить MinionHub. Проверьте доступ к выбранной папке и повторите установку." /SD IDOK
  SetErrorLevel 1
  Abort
finished:
SectionEnd

Section "Uninstall"
  SetShellVarContext current
  !include "${UNINSTALL_MANIFEST}"
  Delete "$INSTDIR\Uninstall.exe"
  Delete "$SMPROGRAMS\MinionHub\MinionHub.lnk"
  RMDir "$SMPROGRAMS\MinionHub"
  Delete "$DESKTOP\MinionHub.lnk"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\MinionHub"
  DeleteRegKey HKCU "Software\MinionHub"
  RMDir "$INSTDIR"
SectionEnd
