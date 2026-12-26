!macro customInstall
  !ifdef MENU_FILENAME
    !define BO_MENU_DIR "$SMPROGRAMS\${MENU_FILENAME}"
  !else
    !define BO_MENU_DIR "$SMPROGRAMS\FF-AD5X BambOrca"
  !endif

  CreateDirectory "${BO_MENU_DIR}"
  SetOutPath "$INSTDIR"
  CreateShortCut "${BO_MENU_DIR}\${SHORTCUT_NAME}.lnk" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
  CreateShortCut "$DESKTOP\${SHORTCUT_NAME}.lnk" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
  ClearErrors
  WinShell::SetLnkAUMI "${BO_MENU_DIR}\${SHORTCUT_NAME}.lnk" "${APP_ID}"
  WinShell::SetLnkAUMI "$DESKTOP\${SHORTCUT_NAME}.lnk" "${APP_ID}"

  SetOutPath "$INSTDIR\resources\ai-segmenter"
  CreateShortCut "${BO_MENU_DIR}\Instalar Motor IA (RTX 3060).lnk" "$INSTDIR\resources\ai-segmenter\install_rtx3060.bat" "" "$SYSDIR\cmd.exe" 0 "" "" "Instala e inicia o motor de segmentacao 3D IA na RTX 3060 12GB"
  CreateShortCut "${BO_MENU_DIR}\Iniciar Worker IA (RTX 3060).lnk" "$INSTDIR\resources\ai-segmenter\start_worker.bat" "" "$SYSDIR\cmd.exe" 0 "" "" "Inicia o worker Python CUDA da RTX 3060 12GB"

  SetOutPath "$INSTDIR"
  CreateShortCut "${BO_MENU_DIR}\Desinstalar ${SHORTCUT_NAME}.lnk" "$INSTDIR\${UNINSTALL_FILENAME}" "" "$INSTDIR\${UNINSTALL_FILENAME}" 0 "" "" "Desinstalar ${SHORTCUT_NAME}"
  ClearErrors
  System::Call 'Shell32::SHChangeNotify(i 0x8000000, i 0, i 0, i 0)'
  !undef BO_MENU_DIR
!macroend

!macro customUnInstall
  !ifdef MENU_FILENAME
    !define BO_MENU_DIR "$SMPROGRAMS\${MENU_FILENAME}"
  !else
    !define BO_MENU_DIR "$SMPROGRAMS\FF-AD5X BambOrca"
  !endif

  Delete "$DESKTOP\${SHORTCUT_NAME}.lnk"
  Delete "${BO_MENU_DIR}\${SHORTCUT_NAME}.lnk"
  Delete "${BO_MENU_DIR}\Instalar Motor IA (RTX 3060).lnk"
  Delete "${BO_MENU_DIR}\Iniciar Worker IA (RTX 3060).lnk"
  Delete "${BO_MENU_DIR}\Desinstalar ${SHORTCUT_NAME}.lnk"
  RMDir "${BO_MENU_DIR}"
  ClearErrors
  System::Call 'Shell32::SHChangeNotify(i 0x8000000, i 0, i 0, i 0)'
  !undef BO_MENU_DIR
!macroend
