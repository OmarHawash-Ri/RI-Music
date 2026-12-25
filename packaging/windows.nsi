; Windows installer (.exe). makensis /DVERSION=1.2.3 /DSRC=<folder with the files> /DOUT=<setup.exe> windows.nsi
; Installs for the current user only, so Windows asks for no administrator password.
Unicode true
!include "MUI2.nsh"
Name "RI Music"
OutFile "${OUT}"
InstallDir "$LOCALAPPDATA\Programs\RI Music"
RequestExecutionLevel user
SetCompressor /SOLID lzma
!define UNKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\RI Music"
!define MUI_ICON "..\src-tauri\icons\icon.ico"
!define MUI_UNICON "..\src-tauri\icons\icon.ico"
!define MUI_FINISHPAGE_RUN "$INSTDIR\ri-music.exe"
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Section
  SetOutPath "$INSTDIR"
  File "${SRC}\ri-music.exe"
  File "${SRC}\yt-dlp.exe"
  File "${SRC}\README.md"
  File "${SRC}\LICENSE"
  File "${SRC}\NOTICE"
  WriteUninstaller "$INSTDIR\uninstall.exe"
  CreateShortcut "$SMPROGRAMS\RI Music.lnk" "$INSTDIR\ri-music.exe"
  CreateShortcut "$DESKTOP\RI Music.lnk" "$INSTDIR\ri-music.exe"
  WriteRegStr HKCU "${UNKEY}" "DisplayName" "RI Music"
  WriteRegStr HKCU "${UNKEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNKEY}" "Publisher" "Ri"
  WriteRegStr HKCU "${UNKEY}" "DisplayIcon" "$INSTDIR\ri-music.exe"
  WriteRegStr HKCU "${UNKEY}" "UninstallString" '"$INSTDIR\uninstall.exe"'
  WriteRegDWORD HKCU "${UNKEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNKEY}" "NoRepair" 1
SectionEnd

; only the files we put there: your library and settings stay
Section "Uninstall"
  Delete "$INSTDIR\ri-music.exe"
  Delete "$INSTDIR\yt-dlp.exe"
  Delete "$INSTDIR\README.md"
  Delete "$INSTDIR\LICENSE"
  Delete "$INSTDIR\NOTICE"
  Delete "$INSTDIR\uninstall.exe"
  RMDir "$INSTDIR"
  Delete "$SMPROGRAMS\RI Music.lnk"
  Delete "$DESKTOP\RI Music.lnk"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "RI Music"
  DeleteRegKey HKCU "${UNKEY}"
SectionEnd
