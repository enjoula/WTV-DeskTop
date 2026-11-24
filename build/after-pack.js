const fs = require('fs');
const path = require('path');
const fixMacHelperVisibility = require('./fix-mac-helper-visibility').default;

/** 仅保留中英（及 Base），其余 Electron/Chromium 语言包删除以减小体积 */
const KEEP_LOCALE_NAMES = new Set([
  'en',
  'en_US',
  'en-US',
  'zh_CN',
  'zh-CN',
  'zh-Hans',
  'Base',
]);

function rmRecursive(targetPath) {
  try {
    fs.rmSync(targetPath, { recursive: true, force: true });
  } catch (_) {
    try {
      fs.unlinkSync(targetPath);
    } catch (__) {
      // ignore
    }
  }
}

function pruneLocalesDir(localesDir) {
  if (!localesDir || !fs.existsSync(localesDir)) return 0;
  let removed = 0;
  for (const name of fs.readdirSync(localesDir)) {
    const base = name.replace(/\.(pak|lproj)$/i, '');
    if (KEEP_LOCALE_NAMES.has(base)) continue;
    rmRecursive(path.join(localesDir, name));
    removed += 1;
  }
  return removed;
}

function findLocaleDirs(rootDir) {
  const results = [];
  if (!rootDir || !fs.existsSync(rootDir)) return results;

  const walk = (dir, depth) => {
    if (depth > 8) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (_) {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const full = path.join(dir, entry.name);
      if (entry.name === 'locales' || entry.name === 'Resources') {
        // Resources 下可能是 *.lproj；locales 下是 *.pak
        results.push(full);
      }
      // 跳过大体积无关目录
      if (entry.name === 'node_modules' || entry.name === '.git') continue;
      walk(full, depth + 1);
    }
  };

  walk(rootDir, 0);
  return results;
}

function pruneElectronLocales(appOutDir, electronPlatformName) {
  if (!appOutDir || !fs.existsSync(appOutDir)) return;

  let removed = 0;

  if (electronPlatformName === 'darwin') {
    // macOS: *.lproj 在 Electron Framework Resources 下
    for (const dir of findLocaleDirs(appOutDir)) {
      if (path.basename(dir) !== 'Resources') continue;
      for (const name of fs.readdirSync(dir)) {
        if (!name.endsWith('.lproj')) continue;
        const base = name.replace(/\.lproj$/i, '');
        if (KEEP_LOCALE_NAMES.has(base)) continue;
        rmRecursive(path.join(dir, name));
        removed += 1;
      }
    }
  } else {
    // Windows / Linux: resources/locales/*.pak
    const directLocales = path.join(appOutDir, 'locales');
    removed += pruneLocalesDir(directLocales);
    const nestedLocales = path.join(appOutDir, 'resources', 'locales');
    removed += pruneLocalesDir(nestedLocales);
  }

  if (removed > 0) {
    console.log(`[afterPack] 已清理多余语言包 ${removed} 项（保留中英）`);
  }
}

exports.default = async function afterPack(context) {
  pruneElectronLocales(context.appOutDir, context.electronPlatformName);
  await fixMacHelperVisibility(context);
};
