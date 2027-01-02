; Explorer 右键级联菜单「悟鸣文档脱敏 → 加入脱敏队列 / 加入还原队列」，并出现在「打开方式」列表里。不改动默认打开程序。
; Player：一次最多可选 100 个文件（默认上限 15 个）。
; 升级防失效：写入前先删除旧版 WumingRedaction 子树，避免 v0.3.95 遗留 \command 导致级联 SubCommands 失效或出现重复项。

!define WR_VERB "WumingRedaction"
!define WR_APP_KEY "Software\Classes\Applications\${MAINBINARYNAME}.exe"

!macro WR_WRITE_CASCADE BASE_KEY
  DeleteRegKey SHCTX "${BASE_KEY}"
  WriteRegStr SHCTX "${BASE_KEY}" "MUIVerb" "悟鸣文档脱敏"
  WriteRegStr SHCTX "${BASE_KEY}" "Icon" "$INSTDIR\${MAINBINARYNAME}.exe"
  WriteRegStr SHCTX "${BASE_KEY}" "SubCommands" ""
  WriteRegStr SHCTX "${BASE_KEY}" "MultiSelectModel" "Player"

  WriteRegStr SHCTX "${BASE_KEY}\shell\01_redact" "MUIVerb" "加入脱敏队列"
  WriteRegStr SHCTX "${BASE_KEY}\shell\01_redact" "Icon" "$INSTDIR\${MAINBINARYNAME}.exe"
  WriteRegStr SHCTX "${BASE_KEY}\shell\01_redact" "MultiSelectModel" "Player"
  WriteRegStr SHCTX "${BASE_KEY}\shell\01_redact\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" --action=redact "%1"'

  WriteRegStr SHCTX "${BASE_KEY}\shell\02_restore" "MUIVerb" "加入还原队列"
  WriteRegStr SHCTX "${BASE_KEY}\shell\02_restore" "Icon" "$INSTDIR\${MAINBINARYNAME}.exe"
  WriteRegStr SHCTX "${BASE_KEY}\shell\02_restore" "MultiSelectModel" "Player"
  WriteRegStr SHCTX "${BASE_KEY}\shell\02_restore\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" --action=restore "%1"'
!macroend

!macro WR_ADD_EXT EXT
  !insertmacro WR_WRITE_CASCADE "Software\Classes\SystemFileAssociations\${EXT}\shell\${WR_VERB}"
  WriteRegStr SHCTX "${WR_APP_KEY}\SupportedTypes" "${EXT}" ""
!macroend

!macro WR_REMOVE_EXT EXT
  DeleteRegKey SHCTX "Software\Classes\SystemFileAssociations\${EXT}\shell\${WR_VERB}"
!macroend

!macro WR_EACH_EXT MACRO
  !insertmacro ${MACRO} ".docx"
  !insertmacro ${MACRO} ".doc"
  !insertmacro ${MACRO} ".wps"
  !insertmacro ${MACRO} ".xlsx"
  !insertmacro ${MACRO} ".xls"
  !insertmacro ${MACRO} ".et"
  !insertmacro ${MACRO} ".pptx"
  !insertmacro ${MACRO} ".ppt"
  !insertmacro ${MACRO} ".dps"
  !insertmacro ${MACRO} ".csv"
  !insertmacro ${MACRO} ".pdf"
  !insertmacro ${MACRO} ".md"
  !insertmacro ${MACRO} ".markdown"
  !insertmacro ${MACRO} ".txt"
!macroend

!macro NSIS_HOOK_POSTINSTALL
  !insertmacro WR_EACH_EXT WR_ADD_EXT
  DeleteRegKey SHCTX "Software\Classes\Directory\shell\${WR_VERB}"
  !insertmacro WR_WRITE_CASCADE "Software\Classes\Directory\shell\${WR_VERB}"

  DeleteRegKey SHCTX "Software\Classes\SystemFileAssociations\.wmap\shell\${WR_VERB}"
  WriteRegStr SHCTX "Software\Classes\SystemFileAssociations\.wmap\shell\${WR_VERB}" "" "用悟鸣载入还原钥匙"
  WriteRegStr SHCTX "Software\Classes\SystemFileAssociations\.wmap\shell\${WR_VERB}" "Icon" "$INSTDIR\${MAINBINARYNAME}.exe"
  WriteRegStr SHCTX "Software\Classes\SystemFileAssociations\.wmap\shell\${WR_VERB}" "MultiSelectModel" "Player"
  WriteRegStr SHCTX "Software\Classes\SystemFileAssociations\.wmap\shell\${WR_VERB}\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" --action=restore "%1"'
  WriteRegStr SHCTX "${WR_APP_KEY}\SupportedTypes" ".wmap" ""

  WriteRegStr SHCTX "${WR_APP_KEY}" "FriendlyAppName" "${PRODUCTNAME}"
  WriteRegStr SHCTX "${WR_APP_KEY}\shell\open\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" "%1"'
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro WR_EACH_EXT WR_REMOVE_EXT
  DeleteRegKey SHCTX "Software\Classes\SystemFileAssociations\.wmap\shell\${WR_VERB}"
  DeleteRegKey SHCTX "Software\Classes\Directory\shell\${WR_VERB}"
  DeleteRegKey SHCTX "${WR_APP_KEY}"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend
