; Cyanide Windows Installer Custom NSIS Hooks
!macro customInstall
  ; Register custom cyanide:// URI protocol for deep links & desktop launch
  WriteRegStr HKCU "Software\Classes\cyanide" "" "URL:Cyanide Music Protocol"
  WriteRegStr HKCU "Software\Classes\cyanide" "URL Protocol" ""
  WriteRegStr HKCU "Software\Classes\cyanide\shell\open\command" "" '"$INSTDIR\Cyanide.exe" "%1"'
!macroend

!macro customUnInstall
  DeleteRegKey HKCU "Software\Classes\cyanide"
!macroend
