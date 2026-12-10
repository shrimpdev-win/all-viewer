!define MUI_HEADERIMAGE_RIGHT
!define MUI_HEADERIMAGE_BITMAP_STRETCH AspectFitHeight
!define MUI_WELCOMEFINISHPAGE_BITMAP_STRETCH AspectFitHeight
!define MUI_WELCOMEPAGE_TITLE "$(AllViewerWelcomeTitle)"
!define MUI_WELCOMEPAGE_TEXT "$(AllViewerWelcomeText)"

LangString AllViewerWelcomeTitle 1042 "올 뷰어 설치"
LangString AllViewerWelcomeTitle 1033 "Install All Viewer"
LangString AllViewerWelcomeTitle 2052 "安装 All Viewer"
LangString AllViewerWelcomeTitle 1041 "All Viewer のインストール"

LangString AllViewerWelcomeText 1042 "이미지부터 문서까지 한눈에 보는 Windows 파일 뷰어입니다.$\r$\n$\r$\n폴더 안의 이미지, PDF, EPUB, 텍스처와 3D 모델을 썸네일로 살펴보고 원하는 파일을 크게 볼 수 있습니다."
LangString AllViewerWelcomeText 1033 "Preview images and documents at a glance on Windows.$\r$\n$\r$\nBrowse thumbnails of images, PDFs, EPUB books, textures, and 3D models in a folder. Open a preview to see the file in detail."
LangString AllViewerWelcomeText 2052 "在 Windows 上一览图像和文档。$\r$\n$\r$\n以缩略图浏览文件夹中的图像、PDF、EPUB 电子书、纹理和 3D 模型，打开预览即可查看细节。"
LangString AllViewerWelcomeText 1041 "Windows で画像から文書までひと目で確認できます。$\r$\n$\r$\nフォルダー内の画像、PDF、EPUB 電子書籍、テクスチャ、3D モデルをサムネイルで一覧し、プレビューを開いて詳細を確認できます。"

; 2.0.0-2.2.0 were published with the bundle publisher "folderpreview", so their install
; folder is recorded under Software\folderpreview\All Viewer. Since 2.3.0 the publisher is
; "All Viewer" and Tauri's reinstall page reads Software\All Viewer\All Viewer instead. When
; that key is missing, the "uninstall before installing" choice runs the old uninstaller with
; an empty `_?=` folder, which fails with "unable to uninstall". Copy the legacy record to the
; current key before the reinstall page runs. Keep these keys in sync with
; bundle.publisher and productName in tauri.conf.json (MANUPRODUCTKEY is not defined yet here).
!define MUI_CUSTOMFUNCTION_GUIINIT AllViewerGuiInit

LangString AllViewerSetupRunning 1042 "올 뷰어 설치 프로그램이 이미 실행 중입니다. 열려 있는 설치 창을 사용해 주세요."
LangString AllViewerSetupRunning 1033 "All Viewer Setup is already running. Please use the setup window that is already open."
LangString AllViewerSetupRunning 2052 "All Viewer 安装程序已在运行。请使用已打开的安装窗口。"
LangString AllViewerSetupRunning 1041 "All Viewer のセットアップはすでに実行中です。開いているセットアップ画面をご利用ください。"

Function AllViewerGuiInit
  ; The large LZMA installer takes a moment to open, so a second double-click easily starts
  ; another copy. Keep a single interactive setup window per user session. The mutex handle is
  ; intentionally left open so it lives exactly as long as this setup process.
  Push $0
  Push $1
  System::Call 'kernel32::CreateMutexW(p 0, i 0, w "Local\AllViewerSetup") p .r0 ?e'
  Pop $1
  ${If} $1 = 183 ; ERROR_ALREADY_EXISTS
    MessageBox MB_ICONINFORMATION|MB_TOPMOST "$(AllViewerSetupRunning)"
    Quit
  ${EndIf}
  Pop $1
  Pop $0
  Call AllViewerMigrateLegacyInstallKey
FunctionEnd

Function AllViewerMigrateLegacyInstallKey
  Push $0
  Push $1
  ReadRegStr $0 SHCTX "Software\All Viewer\All Viewer" ""
  ${If} $0 == ""
    ReadRegStr $0 SHCTX "Software\folderpreview\All Viewer" ""
    ${If} $0 != ""
    ${AndIf} ${FileExists} "$0\uninstall.exe"
      WriteRegStr SHCTX "Software\All Viewer\All Viewer" "" $0
      ReadRegStr $1 SHCTX "Software\folderpreview\All Viewer" "Installer Language"
      ${If} $1 != ""
        WriteRegStr SHCTX "Software\All Viewer\All Viewer" "Installer Language" $1
      ${EndIf}
      ; Follow the existing installation the way RestorePreviousInstallLocation would have.
      ${If} $INSTDIR == "$LOCALAPPDATA\All Viewer"
        StrCpy $INSTDIR $0
      ${EndIf}
    ${EndIf}
  ${EndIf}
  Pop $1
  Pop $0
FunctionEnd

; Tauri includes this file before defining VERSION.
!searchparse /file "${__FILEDIR__}\..\tauri.conf.json" '"version": "' AppFileVersion '"'
VIAddVersionKey /LANG=0 "ProductName" "All Viewer"
VIAddVersionKey /LANG=0 "FileDescription" "All Viewer Desktop File Previewer"
VIAddVersionKey /LANG=0 "FileVersion" "${AppFileVersion}"
VIAddVersionKey /LANG=0 "ProductVersion" "${AppFileVersion}"
VIAddVersionKey /LANG=0 "LegalCopyright" "Copyright (c) 2026 shrimpdev"
