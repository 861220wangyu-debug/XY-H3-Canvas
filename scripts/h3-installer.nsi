; H3-Canvas 安装程序（NSIS 3.0.4，electron-builder 缓存里的 makensis）
; 只做一件事：把 dist\H3-Canvas-win32-x64 整个自包含目录装到用户选的目录，建开始菜单/桌面快捷方式，
; 自动识别安装路径（不写死任何盘符），带卸载程序并保留用户配置目录。
;
; 为什么不用 electron-builder：本机没有 npm/pnpm（node 是 dsh 运行时自带的裸 node.exe，无 npm），
; 也没有 Inno Setup；直接用已缓存的 makensis 编译脚本是最短路径。
Unicode true

!define APP_NAME "H3-Canvas"
!define APP_EXE "H3-Canvas.exe"
!ifndef APP_VER
!define APP_VER "2.1.6"
!endif
!ifndef APP_VER_NUM
!define APP_VER_NUM "2.1.6.0"
!endif
!define APP_PUBLISHER "H3-Canvas"
!define APP_ID "H3Canvas"

Name "${APP_NAME} ${APP_VER}"
OutFile "H3-Canvas-安装程序.exe"
InstallDir "$LOCALAPPDATA\Programs\${APP_ID}"
InstallDirRegKey HKCU "Software\${APP_ID}" "InstallDir"
RequestExecutionLevel user
SetCompressor /SOLID lzma
SetCompressorDictSize 64
ShowInstDetails show

VIProductVersion "${APP_VER_NUM}"
VIAddVersionKey "ProductName" "${APP_NAME}"
VIAddVersionKey "FileDescription" "${APP_NAME} 安装程序"
VIAddVersionKey "ProductVersion" "${APP_VER}"
VIAddVersionKey "CompanyName" "${APP_PUBLISHER}"
VIAddVersionKey "LegalCopyright" "${APP_PUBLISHER}"

!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "FileFunc.nsh"

!define MUI_ABORTWARNING
; 图标用工程自带的 resources\icon.ico：electron-builder 缓存里的 NSIS 是裁剪版，
; Contrib\Graphics\Icons 下没有 application.ico，用默认名会直接 abort。
; 用 ${__FILEDIR} 相对定位，工程目录改名后不用再动这里。
; 图标路径可由构建脚本用 /DH3_ICON=... 注入（makensis 3.04 在部分环境下无法解析 __FILEDIR 相对路径）
!ifndef H3_ICON
  !define H3_ICON "${__FILEDIR}\..\resources\icon.ico"
!endif
!define MUI_ICON "${H3_ICON}"
!define MUI_UNICON "${H3_ICON}"
!define MUI_FINISHPAGE_RUN "$INSTDIR\${APP_EXE}"
!define MUI_FINISHPAGE_RUN_TEXT "立即启动 ${APP_NAME}"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"

; ---------------------------------------------------------------- 安装
Section "主程序" SecMain
  SectionIn RO
  ; 先关掉正在跑的实例，否则 tela.exe / electron 文件被占用会写不进去
  ExecWait 'taskkill /F /IM "${APP_EXE}" /T' $0
  ExecWait 'taskkill /F /IM "tela.exe" /T' $0
  Sleep 800

  ; 升级安装：先清掉旧版运行时里会被新文件覆盖的代码目录，避免旧版本残留混进新版本
  ; （models / outputs / updates 与 studio_*.json 用户数据不在清理范围内）
  RMDir /r "$INSTDIR\tela\studio"
  RMDir /r "$INSTDIR\tela\bin"
  RMDir /r "$INSTDIR\tela\assets"
  RMDir /r "$INSTDIR\tela\presets"
  RMDir /r "$INSTDIR\tela\tools"
  RMDir /r "$INSTDIR\tela\.venv"
  RMDir /r "$INSTDIR\tela\runtime"
  Delete "$INSTDIR\tela\run_tela.py"
  Delete "$INSTDIR\tela\*.bat"
  ; 用户已有的 studio_config.json（模型目录 / 开关 / API Key）不覆盖：先改名，装完再换回
  IfFileExists "$INSTDIR\tela\studio_config.json" 0 cfg_no_backup
    Rename "$INSTDIR\tela\studio_config.json" "$INSTDIR\tela\studio_config.keep.json"
cfg_no_backup:

  SetOutPath "$INSTDIR"
  ; /r 递归打包整个自包含目录（electron + app.asar + 官方 Studio 运行时 + python + ffmpeg）
  File /r "..\dist\payload\*.*"

  IfFileExists "$INSTDIR\tela\studio_config.keep.json" 0 cfg_no_restore
    Delete "$INSTDIR\tela\studio_config.json"
    Rename "$INSTDIR\tela\studio_config.keep.json" "$INSTDIR\tela\studio_config.json"
cfg_no_restore:

  ; 路径识别：把安装目录写进注册表，卸载和升级都从注册表读，不依赖固定盘符
  WriteRegStr HKCU "Software\${APP_ID}" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "Software\${APP_ID}" "Version" "${APP_VER}"
  WriteUninstaller "$INSTDIR\卸载 ${APP_NAME}.exe"

  CreateDirectory "$SMPROGRAMS\${APP_NAME}"
  CreateShortcut "$SMPROGRAMS\${APP_NAME}\${APP_NAME}.lnk" "$INSTDIR\${APP_EXE}"
  CreateShortcut "$SMPROGRAMS\${APP_NAME}\卸载 ${APP_NAME}.lnk" "$INSTDIR\卸载 ${APP_NAME}.exe"
  CreateShortcut "$DESKTOP\${APP_NAME}.lnk" "$INSTDIR\${APP_EXE}"

  ; 控制面板卸载项
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_ID}" "DisplayName" "${APP_NAME}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_ID}" "DisplayVersion" "${APP_VER}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_ID}" "Publisher" "${APP_PUBLISHER}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_ID}" "DisplayIcon" "$INSTDIR\${APP_EXE}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_ID}" "UninstallString" '"$INSTDIR\卸载 ${APP_NAME}.exe"'
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_ID}" "InstallLocation" "$INSTDIR"
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_ID}" "NoModify" 1
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_ID}" "NoRepair" 1

  ; 估算安装体积给控制面板显示
  ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  IntFmt $0 "0x%08X" $0
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_ID}" "EstimatedSize" "$0"
SectionEnd

; ---------------------------------------------------------------- 卸载
Section "Uninstall"
  ExecWait 'taskkill /F /IM "${APP_EXE}" /T' $0
  ExecWait 'taskkill /F /IM "tela.exe" /T' $0
  Sleep 800

  RMDir /r "$INSTDIR\tela"
  RMDir /r "$INSTDIR\resources"
  RMDir /r "$INSTDIR\locales"
  Delete "$INSTDIR\*.*"
  RMDir "$INSTDIR"

  Delete "$SMPROGRAMS\${APP_NAME}\${APP_NAME}.lnk"
  Delete "$SMPROGRAMS\${APP_NAME}\卸载 ${APP_NAME}.lnk"
  RMDir "$SMPROGRAMS\${APP_NAME}"
  Delete "$DESKTOP\${APP_NAME}.lnk"

  DeleteRegKey HKCU "Software\${APP_ID}"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_ID}"
  ; 注意：不删 %APPDATA%\H3-Canvas（用户项目与配置），留给用户自己决定
SectionEnd
