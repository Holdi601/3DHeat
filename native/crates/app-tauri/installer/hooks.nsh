; The NSIS installer's own checks (tauri.conf.json: bundle.windows.nsis.installerHooks).
;
; Before anything is copied: 64-bit Windows 10 (1809) or 11, else a clear message
; and no install. The WebView2 runtime is checked and installed by Tauri's own
; step (webviewInstallMode: embedBootstrapper). The Visual C++ runtime is linked
; into the programs, so no redistributable is needed (docs/native-app.md).
;
; Once the files are in place: the app checks the graphics card itself
; (`3dheat-app --check-requirements`: a DirectX 12 device, Vulkan, memory) and
; the installer shows what is missing, with the card maker's driver page.
; Drivers cannot be installed from here. Silent installs (the updater's) skip
; the message.
;
; The video's faster way (UDP, docs/multiplayer.md): the installer adds the same
; inbound rule as the session panel's "Let video through the firewall" button
; (native/crates/server/src/firewall.rs, a test keeps the two equal): "3DHeat
; video UDP", inbound UDP, any port, this program only. This is a per-user
; install, so Windows asks for an administrator's OK once; declining it only
; leaves the button. Skipped when the rule is already there, on updates and on
; silent installs (nobody to answer). The uninstaller removes it again (only
; the rule for this folder's program, not on updates).

!include WinVer.nsh
!include x64.nsh

; $R3 = 0 when the video rule is there (reading needs no administrator; hidden, no window).
!macro HEAT3D_VIDEO_RULE_PRESENT
  nsExec::ExecToStack '"$SYSDIR\netsh.exe" advfirewall firewall show rule name="3DHeat video UDP"'
  Pop $R3
  Pop $R4
!macroend

!macro NSIS_HOOK_PREINSTALL
  ${IfNot} ${RunningX64}
    MessageBox MB_ICONSTOP|MB_OK "3DHeat needs 64-bit Windows 10 (version 1809 or later) or Windows 11." /SD IDOK
    Abort
  ${EndIf}
  ${IfNot} ${AtLeastWin10}
    MessageBox MB_ICONSTOP|MB_OK "3DHeat needs Windows 10 (version 1809 or later) or Windows 11." /SD IDOK
    Abort
  ${EndIf}
  ${IfNot} ${AtLeastBuild} 17763
    MessageBox MB_ICONSTOP|MB_OK "3DHeat needs Windows 10 version 1809 or later. Please update Windows first." /SD IDOK
    Abort
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTINSTALL
  StrCpy $R8 "$TEMP\3dheat-requirements.txt"
  Delete $R8
  ClearErrors
  ExecWait '"$INSTDIR\3dheat-app.exe" --check-requirements --report "$R8"' $R9
  ${If} $R9 == 1
    StrCpy $R7 ""
    ClearErrors
    FileOpen $R6 $R8 r
    ${IfNot} ${Errors}
      heat3d_req_read:
        FileRead $R6 $R5
        IfErrors heat3d_req_done
        StrCpy $R7 "$R7$R5"
        Goto heat3d_req_read
      heat3d_req_done:
      FileClose $R6
    ${EndIf}
    MessageBox MB_ICONEXCLAMATION|MB_OK "$R7" /SD IDOK
  ${EndIf}
  Delete $R8
  ; The 3DHeat Library's own Start menu entry (the app with --library, docs/library.md).
  CreateShortcut "$SMPROGRAMS\3DHeat Library.lnk" "$INSTDIR\3dheat-app.exe" "--library" "$INSTDIR\3dheat-app.exe" 0
  ; When 3DHeat does not start: the ZIP for a problem report (docs/crash-reports.md).
  CreateShortcut "$SMPROGRAMS\3DHeat Problem Report.lnk" "$INSTDIR\3dheat-app.exe" "problem-report" "$INSTDIR\3dheat-app.exe" 0
  ; The video's UDP rule (see the top). runas: Windows' administrator prompt.
  ${IfNot} ${Silent}
  ${AndIf} $UpdateMode <> 1
    !insertmacro HEAT3D_VIDEO_RULE_PRESENT
    ${If} $R3 <> 0
      ExecShellWait "runas" "$SYSDIR\netsh.exe" 'advfirewall firewall add rule name="3DHeat video UDP" dir=in action=allow protocol=UDP program="$INSTDIR\3dheat-app.exe" enable=yes' SW_HIDE
      !insertmacro HEAT3D_VIDEO_RULE_PRESENT
      ${If} $R3 = 0
        DetailPrint "Video through the firewall: allowed."
      ${Else}
        DetailPrint "Video through the firewall: not allowed now (the session panel has a button for it)."
      ${EndIf}
    ${EndIf}
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  Delete "$SMPROGRAMS\3DHeat Library.lnk"
  Delete "$SMPROGRAMS\3DHeat Problem Report.lnk"
  ; The video's UDP rule, only this folder's program's (an update keeps it).
  ${If} $UpdateMode <> 1
    !insertmacro HEAT3D_VIDEO_RULE_PRESENT
    ${If} $R3 = 0
      ExecShellWait "runas" "$SYSDIR\netsh.exe" 'advfirewall firewall delete rule name="3DHeat video UDP" program="$INSTDIR\3dheat-app.exe"' SW_HIDE
    ${EndIf}
  ${EndIf}
!macroend
