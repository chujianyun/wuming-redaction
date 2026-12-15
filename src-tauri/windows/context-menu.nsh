; Explorer 右键菜单「加入悟鸣脱敏队列」，并出现在「打开方式」列表里。不改动默认打开程序。
; Player：一次最多可选 100 个文件（默认上限 15 个）。

!define WR_VERB "WumingRedaction"
!define WR_APP_KEY "Software\Classes\Applications\${MAINBINARYNAME}.exe"

!macro WR_ADD_EXT EXT
  WriteRegStr SHCTX "Software\Classes\SystemFileAssociations\${EXT}\shell\${WR_VERB}" "" "加入悟鸣脱敏队列"
  WriteRegStr SHCTX "Software\Classes\SystemFileAssociations\${EXT}\shell\${WR_VERB}" "Icon" "$INSTDIR\${MAINBINARYNAME}.exe"
  WriteRegStr SHCTX "Software\Classes\SystemFileAssociations\${EXT}\shell\${WR_VERB}" "MultiSelectModel" "Player"
  WriteRegStr SHCTX "Software\Classes\SystemFileAssociations\${EXT}\shell\${WR_VERB}\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" "%1"'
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
  WriteRegStr SHCTX "Software\Classes\Directory\shell\${WR_VERB}" "" "加入悟鸣脱敏队列"
  WriteRegStr SHCTX "Software\Classes\Directory\shell\${WR_VERB}" "Icon" "$INSTDIR\${MAINBINARYNAME}.exe"
  WriteRegStr SHCTX "Software\Classes\Directory\shell\${WR_VERB}" "MultiSelectModel" "Player"
  WriteRegStr SHCTX "Software\Classes\Directory\shell\${WR_VERB}\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" "%1"'
  WriteRegStr SHCTX "${WR_APP_KEY}" "FriendlyAppName" "${PRODUCTNAME}"
  WriteRegStr SHCTX "${WR_APP_KEY}\shell\open\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" "%1"'
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro WR_EACH_EXT WR_REMOVE_EXT
  DeleteRegKey SHCTX "Software\Classes\Directory\shell\${WR_VERB}"
  DeleteRegKey SHCTX "${WR_APP_KEY}"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend
