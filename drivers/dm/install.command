#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
target="$HOME/Library/Application Support/PDMaas-CE/drivers/dm"
runtime=""
for candidate in "$(command -v node || true)" /opt/homebrew/bin/node /usr/local/bin/node "$HOME"/.nvm/versions/node/v*/bin/node; do
  [[ -x "$candidate" && "$candidate" != "$target/node" ]] || continue
  if "$candidate" --openssl-legacy-provider -e "
    const ciphers = require('crypto').getCiphers();
    if (+process.versions.node.split('.')[0] < 22 ||
        !['des-cfb', 'aes-256-cfb'].every(c => ciphers.includes(c))) process.exit(1);
  "; then
    runtime="$("$candidate" -p 'process.execPath')"
    export PATH="$(dirname "$candidate"):$PATH"
    break
  fi
done
if [[ -z "$runtime" || "$runtime" == "$target/node" ]] || ! command -v npm >/dev/null; then
  echo '请先安装 Node.js 22 或 24 和 npm，再重新运行此脚本。'
  exit 1
fi
mkdir -p "$target"
stage="$(mktemp -d "$target/install.XXXXXXXX")"
trap 'rm -r "$stage"' EXIT
cp package.json package-lock.json "$stage/"
(cd "$stage" && npm ci --ignore-scripts --no-fund --no-audit)
printf '%s\n' "$runtime" > "$stage/node.path"
if [[ -d "$target/node_modules" ]]; then
  mv "$target/node_modules" "$stage/previous"
fi
if ! mv "$stage/node_modules" "$target/"; then
  if [[ -d "$stage/previous" ]]; then mv "$stage/previous" "$target/node_modules"; fi
  exit 1
fi
mv "$stage"/package*.json "$stage/node.path" "$target/"
if [[ -f "$target/node" && ! "$target/node" -ef "$runtime" ]]; then
  unlink "$target/node"
fi
echo '达梦驱动已安装，可以在 PDMaas 中连接数据库。'
