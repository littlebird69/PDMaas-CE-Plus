#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
if ! command -v node >/dev/null || ! command -v npm >/dev/null; then
  echo '请先安装 Node.js 22 或 24 和 npm，再重新运行此脚本。'
  exit 1
fi
node --openssl-legacy-provider -e "if(!require('crypto').getCiphers().includes('des-cfb')) process.exit(1)"
target="$HOME/Library/Application Support/PDMaas-CE/drivers/dm"
mkdir -p "$target"
cp package.json package-lock.json "$target/"
npm ci --prefix "$target" --ignore-scripts --no-fund --no-audit
cp "$(node -p 'process.execPath')" "$target/node.tmp"
chmod 755 "$target/node.tmp"
mv -f "$target/node.tmp" "$target/node"
echo '达梦驱动已安装，可以在 PDMaas 中连接数据库。'
