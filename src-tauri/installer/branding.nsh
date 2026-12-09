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

; Tauri includes this file before defining VERSION.
!searchparse /file "${__FILEDIR__}\..\tauri.conf.json" '"version": "' AppFileVersion '"'
VIAddVersionKey /LANG=0 "ProductName" "All Viewer"
VIAddVersionKey /LANG=0 "FileDescription" "All Viewer Desktop File Previewer"
VIAddVersionKey /LANG=0 "FileVersion" "${AppFileVersion}"
VIAddVersionKey /LANG=0 "ProductVersion" "${AppFileVersion}"
VIAddVersionKey /LANG=0 "LegalCopyright" "Copyright (c) 2026 All Viewer"
