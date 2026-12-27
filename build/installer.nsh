!macro customHeader
  ShowInstDetails show
!ifdef BUILD_UNINSTALLER
  ShowUninstDetails show
!else
  Var boAiBackupDir
  Var boAiBackupDone
  Var boAiSourceDir
  Var boAiHasVenv
  Var boAiHasSam2
  Var boAiHasHunyuan

  Function boCheckCandidateAiDir
    Exch $R0
    Push $R1
    ${If} $boAiSourceDir == ""
    ${AndIf} $R0 != ""
      ${Do}
        StrCpy $R1 $R0 1 -1
        ${If} $R1 == "\"
          StrCpy $R0 $R0 -1
        ${Else}
          ${Break}
        ${EndIf}
      ${Loop}
      ${If} ${FileExists} "$R0\resources\ai-segmenter\.venv\*.*"
      ${OrIf} ${FileExists} "$R0\resources\ai-segmenter\sam2_weights\*.*"
      ${OrIf} ${FileExists} "$R0\resources\ai-segmenter\Hunyuan3D-Part\*.*"
        StrCpy $boAiSourceDir "$R0"
      ${EndIf}
    ${EndIf}
    Pop $R1
    Pop $R0
  FunctionEnd

  # Input on stack: folder name inside resources\ai-segmenter
  # Output on stack: "0" (absent), "1" (preserved), or "ABORT" (locked & cancelled)
  Function boBackupOneAiFolder
    Exch $R0
    Push $R1
    Push $R2
    Push $R3
    Push $R4
    Push $R5

    StrCpy $R1 "$boAiSourceDir\resources\ai-segmenter\$R0"
    StrCpy $R2 "$boAiBackupDir\$R0"
    ${IfNot} ${FileExists} "$R1\*.*"
      StrCpy $R0 "0"
      Goto bo_bk_done
    ${EndIf}

    DetailPrint "Preservando pasta IA: $R0 ..."
    StrCpy $R5 0

    bo_bk_retry:
      ClearErrors
      Rename "$R1" "$R2"
      ${IfNot} ${Errors}
        StrCpy $R0 "1"
        Goto bo_bk_done
      ${EndIf}

      StrCpy $R3 $R1 2
      StrCpy $R4 $R2 2
      ${If} $R3 != $R4
        ClearErrors
        CreateDirectory "$R2"
        CopyFiles /SILENT "$R1\*.*" "$R2"
        ${IfNot} ${Errors}
          RMDir /r "$R1"
          StrCpy $R0 "1"
          Goto bo_bk_done
        ${EndIf}
        StrCpy $R0 "ABORT"
        Goto bo_bk_done
      ${EndIf}

      IntOp $R5 $R5 + 1
      ${If} $R5 <= 2
        Sleep 1000
        Goto bo_bk_retry
      ${EndIf}

      ${IfNot} ${Silent}
        MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "Nao foi possivel mover a pasta IA '$R0' para backup.$\r$\nFeche o Worker IA (janela do Python) ou qualquer Explorer aberto nessa pasta e clique em Repetir.$\r$\nClique em Cancelar para abortar sem perder seus arquivos." /SD IDCANCEL IDRETRY bo_bk_retry
      ${EndIf}
      StrCpy $R0 "ABORT"

    bo_bk_done:
    Pop $R5
    Pop $R4
    Pop $R3
    Pop $R2
    Pop $R1
    Exch $R0
  FunctionEnd

  # Input on stack (push order): destAiDir, folderName
  Function boRestoreOneAiFolder
    Exch $R0
    Exch 1
    Exch $R1
    Push $R2
    Push $R3

    StrCpy $R2 "$boAiBackupDir\$R0"
    StrCpy $R3 "$R1\$R0"
    ${If} ${FileExists} "$R2\*.*"
      DetailPrint "Restaurando pasta IA: $R0 ..."
      RMDir "$R3"
      ClearErrors
      Rename "$R2" "$R3"
      ${If} ${Errors}
        ClearErrors
        CreateDirectory "$R3"
        CopyFiles /SILENT "$R2\*.*" "$R3"
        ${IfNot} ${Errors}
          RMDir /r "$R2"
        ${Else}
          DetailPrint "AVISO: Nao foi possivel concluir a restauracao de $R0. Backup mantido em: $R2"
        ${EndIf}
      ${EndIf}
    ${EndIf}

    Pop $R3
    Pop $R2
    Pop $R1
    Pop $R0
  FunctionEnd

  # Input on stack: destAiDir
  Function boRestoreAiToDir
    Exch $R0
    ${If} $boAiBackupDone == "1"
    ${AndIf} $boAiBackupDir != ""
      CreateDirectory "$R0"
      ${If} $boAiHasVenv == "1"
        Push "$R0"
        Push ".venv"
        Call boRestoreOneAiFolder
      ${EndIf}
      ${If} $boAiHasSam2 == "1"
        Push "$R0"
        Push "sam2_weights"
        Call boRestoreOneAiFolder
      ${EndIf}
      ${If} $boAiHasHunyuan == "1"
        Push "$R0"
        Push "Hunyuan3D-Part"
        Call boRestoreOneAiFolder
      ${EndIf}
      # Non-recursive RMDir: only removes backup folder when completely empty
      RMDir "$boAiBackupDir"
      StrCpy $boAiBackupDone "0"
    ${EndIf}
    Pop $R0
  FunctionEnd

  # Runs strictly BEFORE Section "install" (and before uninstallOldVersion removes old $INSTDIR)
  Section "-PreserveAIWorkerData"
    StrCpy $boAiBackupDir ""
    StrCpy $boAiBackupDone "0"
    StrCpy $boAiSourceDir ""
    StrCpy $boAiHasVenv "0"
    StrCpy $boAiHasSam2 "0"
    StrCpy $boAiHasHunyuan "0"

    !ifndef INSTALL_MODE_PER_ALL_USERS
      !ifndef ONE_CLICK
        ${If} $hasPerMachineInstallation == "1"
        ${AndIf} ${Silent}
          ${IfNot} ${UAC_IsAdmin}
            Goto bo_preserve_end
          ${EndIf}
        ${EndIf}
      !endif
    !endif

    ${IfNot} ${Silent}
      SetDetailsView show
      SetDetailsPrint both
    ${EndIf}
    DetailPrint "Preparando instalacao do ${PRODUCT_NAME} em $INSTDIR..."

    Push "$INSTDIR"
    Call boCheckCandidateAiDir
    ReadRegStr $R0 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
    Push "$R0"
    Call boCheckCandidateAiDir
    ReadRegStr $R0 HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation
    Push "$R0"
    Call boCheckCandidateAiDir

    ${If} $boAiSourceDir != ""
      DetailPrint "Detectados dados do Motor IA (RTX 3060) em: $boAiSourceDir\resources\ai-segmenter"
      DetailPrint "Verificando/encerrando processos do Worker IA em execucao..."
      nsExec::Exec `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -Command "Get-CimInstance -ClassName Win32_Process | Where-Object { $$_.Path -and $$_.Path.StartsWith('$boAiSourceDir\resources\ai-segmenter', 'CurrentCultureIgnoreCase') } | ForEach-Object { Stop-Process -Id $$_.ProcessId -Force -ErrorAction SilentlyContinue }"`
      Pop $R9
      Sleep 500

      StrCpy $boAiBackupDir "$boAiSourceDir.ai-backup"
      ${If} ${FileExists} "$boAiBackupDir\*.*"
        StrCpy $boAiBackupDir "$boAiSourceDir.ai-backup-new"
      ${EndIf}
      ClearErrors
      CreateDirectory "$boAiBackupDir"
      ${If} ${Errors}
        StrCpy $boAiBackupDir "$LOCALAPPDATA\FF-AD5X-BambOrca-AI-Backup"
        ClearErrors
        CreateDirectory "$boAiBackupDir"
      ${EndIf}

      Push ".venv"
      Call boBackupOneAiFolder
      Pop $boAiHasVenv
      ${If} $boAiHasVenv == "ABORT"
        Goto bo_preserve_abort
      ${EndIf}
      ${If} $boAiHasVenv == "1"
        StrCpy $boAiBackupDone "1"
      ${EndIf}

      Push "sam2_weights"
      Call boBackupOneAiFolder
      Pop $boAiHasSam2
      ${If} $boAiHasSam2 == "ABORT"
        Goto bo_preserve_abort
      ${EndIf}
      ${If} $boAiHasSam2 == "1"
        StrCpy $boAiBackupDone "1"
      ${EndIf}

      Push "Hunyuan3D-Part"
      Call boBackupOneAiFolder
      Pop $boAiHasHunyuan
      ${If} $boAiHasHunyuan == "ABORT"
        Goto bo_preserve_abort
      ${EndIf}
      ${If} $boAiHasHunyuan == "1"
        StrCpy $boAiBackupDone "1"
      ${EndIf}

      Goto bo_preserve_after_backup

      bo_preserve_abort:
        ${If} $boAiBackupDone == "1"
          DetailPrint "Abortando instalacao e restaurando pastas IA originais..."
          Push "$boAiSourceDir\resources\ai-segmenter"
          Call boRestoreAiToDir
        ${EndIf}
        SetErrorLevel 1
        Quit

      bo_preserve_after_backup:
        ${If} $boAiBackupDone == "1"
          DetailPrint "Pastas IA preservadas com seguranca em: $boAiBackupDir"
        ${EndIf}
    ${EndIf}

    DetailPrint "Removendo versao anterior (se existir)..."
    bo_preserve_end:
  SectionEnd

  !macro BO_HANDLE_UNINSTALL_RESULT PRINT_EXTRACT_MSG
    ${If} ${Errors}
      ClearErrors
      DetailPrint `Uninstall was not successful. Not able to launch uninstaller!`
    ${ElseIf} $R0 != 0
      ${If} $boAiBackupDone == "1"
        DetailPrint "Falha ao remover versao anterior. Restaurando pastas IA..."
        Push "$boAiSourceDir\resources\ai-segmenter"
        Call boRestoreAiToDir
      ${EndIf}
      MessageBox MB_OK|MB_ICONEXCLAMATION "$(uninstallFailed): $R0"
      DetailPrint `Uninstall was not successful. Uninstaller error code: $R0.`
      SetErrorLevel 2
      Quit
    ${EndIf}
    ${IfNot} ${Silent}
      SetDetailsView show
      SetDetailsPrint both
    ${EndIf}
    !if "${PRINT_EXTRACT_MSG}" == "1"
      DetailPrint "Extraindo e copiando arquivos do ${PRODUCT_NAME} + OrcaSlicer C++ v2.5.4..."
    !else
      ${If} $installMode != "all"
        DetailPrint "Extraindo e copiando arquivos do ${PRODUCT_NAME} + OrcaSlicer C++ v2.5.4..."
      ${EndIf}
    !endif
  !macroend

  !macro customUnInstallCheck
    !insertmacro BO_HANDLE_UNINSTALL_RESULT "0"
  !macroend

  !macro customUnInstallCheckCurrentUser
    !insertmacro BO_HANDLE_UNINSTALL_RESULT "1"
  !macroend
!endif
!macroend

!macro customInstall
  ${IfNot} ${Silent}
    SetDetailsView show
    SetDetailsPrint both
  ${EndIf}
  DetailPrint "Arquivos principais instalados: $INSTDIR\${APP_EXECUTABLE_FILENAME}"
  DetailPrint "Motor OrcaSlicer C++ v2.5.4: $INSTDIR\resources\orca-engine\orca-slicer.exe"
  DetailPrint "Worker IA RTX 3060: $INSTDIR\resources\ai-segmenter\server.py"

  Push "$INSTDIR\resources\ai-segmenter"
  Call boRestoreAiToDir

  DetailPrint "Criando atalhos no Menu Iniciar e Area de Trabalho..."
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
  DetailPrint "Instalacao do ${PRODUCT_NAME} concluida com sucesso!"
!macroend

!macro customUnInstall
  ${IfNot} ${Silent}
    SetDetailsView show
    SetDetailsPrint both
  ${EndIf}
  DetailPrint "Removendo atalhos do Menu Iniciar e Area de Trabalho..."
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
  DetailPrint "Removendo arquivos do ${PRODUCT_NAME} em $INSTDIR..."
!macroend
