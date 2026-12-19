const { defineConfig } = require('@playwright/test');
module.exports = defineConfig({
  testDir: '.', testMatch: ['app.spec.cjs', 'preview.spec.cjs', 'media.spec.cjs', 'text-archive.spec.cjs', 'tauri.spec.cjs', 'recursive-view.spec.cjs', 'markdown-html-filter.spec.cjs', 'creator-formats.spec.cjs', 'user-fixes.spec.cjs'],
  workers: 1, timeout: 90000, reporter: 'list', outputDir: '../.test-data/tauri-results',
  use: { trace: 'retain-on-failure' },
});
