(() => {
  // One label per line: wizard.rs checks that every language defines the same keys.
  const labels = {
    ko: {
      name: "올 뷰어",
      intro: "이미지부터 문서까지 한눈에 보는 파일 뷰어입니다.\n사진, PDF, 3D 모델을 썸네일로 살펴보세요.",
      upgrade: "설정과 북마크는 그대로 두고\n새 버전으로 업데이트합니다.",
      current: "이 버전이 이미 설치되어 있습니다.\n다시 설치해도 설정과 북마크는 유지됩니다.",
      desktop: "바탕 화면에 바로가기 만들기",
      run: "설치 후 올 뷰어 실행",
      install: "설치하기",
      update: "업데이트",
      reinstall: "다시 설치",
      close: "닫기",
      finish: "완료",
      retry: "다시 시도",
      language: "언어",
      verify: "설치 파일을 확인하고 있습니다.",
      installing: "올 뷰어를 설치하고 있습니다.",
      options: "설치를 마무리하고 있습니다.",
      busy: "설치 중…",
      done: "설치가 완료되었습니다.",
      hint: "시작 메뉴에서 올 뷰어를 열 수 있습니다.",
      opening: "올 뷰어를 여는 중…",
      launchError: "올 뷰어를 열지 못했습니다.\n시작 메뉴에서 직접 열어 주세요.",
      failed: "설치하지 못했습니다.\n올 뷰어를 닫고 다시 시도해 주세요.",
      extract: "설치 파일을 준비하지 못했습니다.\n디스크 여유 공간을 확인해 주세요.",
      integrity: "설치 파일이 손상되었습니다.\n설치 프로그램을 다시 다운로드해 주세요.",
      optionsError: "설치는 끝났지만\n바로가기를 만들지 못했습니다.",
      cancelled: "설치를 취소했습니다.",
      newer: "이미 더 높은 버전이 설치되어 있습니다.",
      legal: "현재 Windows 계정에만 설치됩니다. 파일은 이 PC에서만 열리며 외부로 전송되지 않습니다. 올 뷰어는 GNU GPL 3.0에 따라 배포되는 자유 소프트웨어입니다.",
      source: "소스 코드",
    },
    en: {
      name: "All Viewer",
      intro: "See images, documents and 3D models at a glance.\nBrowse any folder as thumbnails, right on your PC.",
      upgrade: "Your settings and bookmarks stay as they are\nwhile All Viewer is updated.",
      current: "This version is already installed.\nReinstalling keeps your settings and bookmarks.",
      desktop: "Create a desktop shortcut",
      run: "Open All Viewer when done",
      install: "Install",
      update: "Update",
      reinstall: "Reinstall",
      close: "Close",
      finish: "Finish",
      retry: "Try again",
      language: "Language",
      verify: "Checking the installer…",
      installing: "Installing All Viewer…",
      options: "Finishing up…",
      busy: "Installing…",
      done: "All Viewer is installed.",
      hint: "Open All Viewer from the Start menu.",
      opening: "Opening All Viewer…",
      launchError: "All Viewer could not be opened.\nOpen it from the Start menu.",
      failed: "Setup could not finish.\nClose All Viewer and try again.",
      extract: "Setup could not prepare its files.\nCheck free disk space and try again.",
      integrity: "This installer is damaged.\nDownload a new copy and try again.",
      optionsError: "All Viewer is installed,\nbut the shortcut could not be created.",
      cancelled: "Setup was cancelled.",
      newer: "A newer version of All Viewer is already installed.",
      legal: "Installs for this Windows account only. Your files are opened on this PC and are never uploaded. All Viewer is free software distributed under the GNU GPL 3.0.",
      source: "Source code",
    },
    zh: {
      name: "All Viewer",
      intro: "从图像到文档，一目了然的文件查看器。\n以缩略图浏览图片、PDF 和 3D 模型。",
      upgrade: "将更新到新版本，\n现有设置和书签保持不变。",
      current: "已安装此版本。\n重新安装会保留设置和书签。",
      desktop: "创建桌面快捷方式",
      run: "安装完成后打开 All Viewer",
      install: "安装",
      update: "更新",
      reinstall: "重新安装",
      close: "关闭",
      finish: "完成",
      retry: "重试",
      language: "语言",
      verify: "正在检查安装文件…",
      installing: "正在安装 All Viewer…",
      options: "正在完成安装…",
      busy: "正在安装…",
      done: "安装已完成。",
      hint: "可从“开始”菜单打开 All Viewer。",
      opening: "正在打开 All Viewer…",
      launchError: "无法打开 All Viewer。\n请从“开始”菜单打开。",
      failed: "安装未能完成。\n请关闭 All Viewer 后重试。",
      extract: "无法准备安装文件。\n请检查磁盘可用空间后重试。",
      integrity: "安装文件已损坏。\n请重新下载安装程序。",
      optionsError: "安装已完成，\n但未能创建快捷方式。",
      cancelled: "安装已取消。",
      newer: "已安装更高版本的 All Viewer。",
      legal: "仅为当前 Windows 账户安装。文件只在本机打开，不会上传到任何地方。All Viewer 是依据 GNU GPL 3.0 发布的自由软件。",
      source: "源代码",
    },
    ja: {
      name: "All Viewer",
      intro: "画像から文書まで、ひと目で確認。\nフォルダーの中身をサムネイルで一覧できます。",
      upgrade: "設定とブックマークはそのままで、\n新しいバージョンに更新します。",
      current: "このバージョンはインストール済みです。\n再インストールしても設定は保持されます。",
      desktop: "デスクトップにショートカットを作成",
      run: "完了後に All Viewer を起動",
      install: "インストール",
      update: "更新",
      reinstall: "再インストール",
      close: "閉じる",
      finish: "完了",
      retry: "再試行",
      language: "言語",
      verify: "インストーラーを確認しています…",
      installing: "All Viewer をインストールしています…",
      options: "仕上げをしています…",
      busy: "インストール中…",
      done: "インストールが完了しました。",
      hint: "スタートメニューから All Viewer を開けます。",
      opening: "All Viewer を起動しています…",
      launchError: "All Viewer を起動できませんでした。\nスタートメニューから開いてください。",
      failed: "インストールできませんでした。\nAll Viewer を閉じて、もう一度お試しください。",
      extract: "インストールの準備ができませんでした。\nディスクの空き容量をご確認ください。",
      integrity: "インストーラーが破損しています。\nもう一度ダウンロードしてください。",
      optionsError: "インストールは完了しましたが、\nショートカットを作成できませんでした。",
      cancelled: "インストールをキャンセルしました。",
      newer: "より新しいバージョンがすでにインストールされています。",
      legal: "現在の Windows アカウントにのみインストールします。ファイルはこの PC 上で開かれ、外部に送信されることはありません。All Viewer は GNU GPL 3.0 で配布されるフリーソフトウェアです。",
      source: "ソースコード",
    },
  };
  const languages = { ko: "한국어", en: "English", zh: "简体中文", ja: "日本語" };
  const locale = (code) => (code === "zh" ? "zh-CN" : code);
  const $ = (id) => document.getElementById(id);
  const send = (action, fields = {}) => window.ipc.postMessage(JSON.stringify({ action, ...fields }));
  const root = document.documentElement,
    close = $("close"),
    go = $("go"),
    progress = $("progress"),
    meter = progress.querySelector(".meter"),
    picker = $("lang"),
    menu = $("lang-menu"),
    dialog = document.querySelector("dialog");
  const installed = boot.installedVersion;
  const same = installed === boot.version || installed === boot.version + ".0";
  // After these stages nothing is left to do but close.
  const final = ["done", "launchError", "integrity", "missing", "newer"];
  let lang = labels[boot.lang] ? boot.lang : "en";
  let d = labels[lang];
  let stage = boot.newerInstalled ? "newer" : "start";
  let lastCode = 0;
  let opening = 0;
  let launchSent = false;

  root.classList.toggle("dark", boot.theme === "dark");
  $("version").textContent =
    installed && !same && !boot.newerInstalled ? "v" + installed + "  →  " + boot.version : "v" + boot.version;
  $("path").title = $("path").querySelector("bdi").textContent = boot.path;

  const toggle = (id, initial) => {
    const el = $(id);
    el.setAttribute("aria-checked", String(initial));
    const on = () => el.getAttribute("aria-checked") === "true";
    el.onclick = () => el.setAttribute("aria-checked", String(!on()));
    return on;
  };
  const desktop = toggle("o-desk", boot.desktopShortcut);
  const run = toggle("o-run", true);
  const launch = () => {
    if (launchSent) return;
    launchSent = true;
    send("launch");
  };

  function render(next, code = 0) {
    stage = next;
    lastCode = code;
    const busy = ["verify", "installing", "options"].includes(next);
    const ready = next === "start";
    const done = next === "done";
    const choices = ready || next === "optionsError";
    const launching = done && run();
    close.disabled = picker.disabled = go.disabled = busy;
    $("choices").hidden = !choices;
    progress.hidden = choices;
    progress.dataset.kind = busy ? "busy" : done ? "done" : "error";
    meter.hidden = !busy;
    $("phase").textContent = busy
      ? d[next]
      : done
        ? launching
          ? d.opening
          : d.hint
        : code
          ? "Windows · " + code
          : "";
    $("message").textContent = ready
      ? same
        ? d.current
        : installed
          ? d.upgrade
          : d.intro
      : busy
        ? d.busy
        : next === "missing"
          ? d.integrity
          : d[next] || d.failed;
    go.textContent = busy
      ? d.busy
      : ready
        ? same
          ? d.reinstall
          : installed
            ? d.update
            : d.install
        : done
          ? d.finish
          : final.includes(next)
            ? d.close
            : d.retry;
    if (!busy && !ready) go.focus();
    // The app opens by itself after a moment; Finish only skips the wait.
    if (launching && !opening) opening = setTimeout(launch, 900);
  }

  function setLanguage(code) {
    lang = code;
    d = labels[code];
    root.lang = locale(code);
    $("name").textContent = $("license-title").textContent = d.name;
    picker.querySelector("span").textContent = languages[code];
    picker.title = d.language;
    close.setAttribute("aria-label", d.close);
    menu.setAttribute("aria-label", d.language);
    meter.setAttribute("aria-label", d.busy);
    $("o-desk").querySelector("span").textContent = d.desktop;
    $("o-run").querySelector("span").textContent = d.run;
    $("legal").textContent = d.legal;
    $("source").querySelector("span").textContent = d.source;
    $("back").textContent = d.close;
    for (const item of menu.children) item.setAttribute("aria-checked", String(item.dataset.lang === code));
    render(stage, lastCode);
  }

  const openMenu = (open) => {
    menu.hidden = !open;
    picker.setAttribute("aria-expanded", String(open));
    if (open) menu.querySelector('[aria-checked="true"]').focus();
  };
  for (const code of Object.keys(languages)) {
    const item = document.createElement("button");
    item.setAttribute("role", "menuitemradio");
    item.dataset.lang = code;
    item.lang = locale(code);
    item.textContent = languages[code];
    item.onclick = () => {
      openMenu(false);
      setLanguage(code);
      picker.focus();
    };
    menu.append(item);
  }
  picker.onclick = () => openMenu(menu.hidden);
  menu.addEventListener("keydown", (e) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const items = [...menu.children];
    items[(items.indexOf(document.activeElement) + step + items.length) % items.length].focus();
  });

  go.onclick = () => {
    if (go.disabled) return;
    if (stage === "done" && run()) return launch();
    if (final.includes(stage)) return send("close");
    const retry = stage === "optionsError";
    render(retry ? "options" : "verify");
    send(retry ? "retryOptions" : "install", { desktopShortcut: desktop(), lang });
  };
  close.onclick = () => send("close");
  $("license").onclick = () => dialog.showModal();
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (!menu.hidden) {
      openMenu(false);
      picker.focus();
    } else if (!close.disabled && !dialog.open) send("close");
  });
  document.addEventListener("mousedown", (e) => {
    if (!menu.hidden && !e.target.closest("#lang,#lang-menu")) openMenu(false);
    if (e.button === 0 && e.target.closest("#drag,#hero,h1") && !e.target.closest("button")) send("drag");
  });
  window.setupUpdate = render;
  window.recheckFit = () => send("fitSize", { cssWidth: innerWidth, cssHeight: innerHeight });
  window.addEventListener("resize", window.recheckFit);
  setLanguage(lang);
  requestAnimationFrame(window.recheckFit);
})();
