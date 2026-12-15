#!/usr/bin/env bash
# 化境 PEScape 打包（Linux / macOS 终端）。默认打 Windows 便携版；传参 linux 打 Linux 版
set -e
cd "$(dirname "$0")"
export ELECTRON_MIRROR=${ELECTRON_MIRROR:-https://npmmirror.com/mirrors/electron/}
export ELECTRON_BUILDER_BINARIES_MIRROR=${ELECTRON_BUILDER_BINARIES_MIRROR:-https://npmmirror.com/mirrors/electron-builder-binaries/}
npm install --registry=${NPM_REGISTRY:-https://registry.npmmirror.com}
npm test
if [ "$1" = "linux" ]; then node scripts/copy-vendor.mjs && npx electron-builder --linux --x64; else npm run dist:win; fi
ls -lh dist
