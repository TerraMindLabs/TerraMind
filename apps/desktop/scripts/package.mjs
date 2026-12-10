import fs from 'fs';
import path from 'path';
import { execSync } from 'child_process';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const target = process.argv[2] || 'win';
const desktopDir = path.resolve(__dirname, '..');
const rootDir = path.resolve(desktopDir, '../..');
const stageDir = path.join(desktopDir, '.stage');
const releaseDir = path.join(desktopDir, 'release');

// 1. Clean & prepare isolated staging directory (prevents electron-builder from pruning monorepo devDependencies)
fs.rmSync(stageDir, { recursive: true, force: true });
fs.mkdirSync(path.join(stageDir, 'dist'), { recursive: true });
fs.cpSync(path.join(desktopDir, 'dist'), path.join(stageDir, 'dist'), { recursive: true });

const pkg = JSON.parse(fs.readFileSync(path.join(desktopDir, 'package.json'), 'utf8'));
const stagePkg = {
  name: 'terramind',
  version: pkg.version || '1.0.0',
  description: pkg.description,
  author: pkg.author || 'TerraMindLabs <support@terramindlabs.com>',
  homepage: pkg.homepage || 'https://github.com/TerraMindLabs/TerraMind',
  main: 'dist/main.js'
};
fs.writeFileSync(path.join(stageDir, 'package.json'), JSON.stringify(stagePkg, null, 2));

// 2. Write standalone electron-builder config pointing to compiled server.js & web/dist
const builderConfig = {
  electronVersion: '35.7.5',
  appId: 'com.terramindlabs.terramind',
  productName: 'TerraMind',
  copyright: 'Copyright © 2026 TerraMindLabs',
  asar: true,
  npmRebuild: false,
  directories: {
    output: releaseDir
  },
  files: ['dist/**/*', 'package.json'],
  extraResources: [
    { from: path.join(rootDir, 'apps/server/dist/server.js'), to: 'server/server.js' },
    { from: path.join(rootDir, 'apps/web/dist'), to: 'web' }
  ],
  win: {
    target: ['nsis'],
    icon: path.join(rootDir, 'apps/etc/favicon/web-app-manifest-512x512.png')
  },
  nsis: {
    oneClick: false,
    allowToChangeInstallationDirectory: true
  },
  mac: {
    target: ['dmg'],
    category: 'public.app-category.developer-tools',
    icon: path.join(rootDir, 'apps/etc/favicon/web-app-manifest-512x512.png')
  },
  linux: {
    target: ['AppImage', 'deb'],
    maintainer: 'TerraMindLabs <support@terramindlabs.com>',
    category: 'Development',
    icon: path.join(rootDir, 'apps/etc/favicon/web-app-manifest-512x512.png')
  }
};

const configPath = path.join(stageDir, 'electron-builder.json');
fs.writeFileSync(configPath, JSON.stringify(builderConfig, null, 2));

const flagMap = {
  win: '--win nsis',
  mac: '--mac dmg',
  linux: '--linux AppImage deb',
  all: '-mwl'
};

const ebBin = path.join(rootDir, 'node_modules/.bin/electron-builder' + (process.platform === 'win32' ? '.cmd' : ''));
const cmd = `"${ebBin}" ${flagMap[target] || '--win nsis'} --projectDir "${stageDir}" --config "${configPath}"`;
console.log(`[Desktop] Running: ${cmd}`);
try {
  execSync(cmd, { cwd: desktopDir, stdio: 'inherit' });
} finally {
  fs.rmSync(stageDir, { recursive: true, force: true });
}
