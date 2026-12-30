#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
STEAM_DIR="${STEAM_DIR:-$HOME/.local/share/Steam}"
TEMPLATE_NAME="controller_neptune_gravity_engine.vdf"
SOURCE_VDF="${SOURCE_VDF:-$SCRIPT_DIR/$TEMPLATE_NAME}"
if [[ ! -f "$SOURCE_VDF" && -f "$SCRIPT_DIR/../../docs/steam-deck/$TEMPLATE_NAME" ]]; then
  SOURCE_VDF="$SCRIPT_DIR/../../docs/steam-deck/$TEMPLATE_NAME"
fi

if [[ ! -f "$SOURCE_VDF" ]]; then
  echo "error: template VDF not found at $SOURCE_VDF" >&2
  exit 1
fi

TEMPLATES_DIR="$STEAM_DIR/controller_base/templates"
mkdir -p "$TEMPLATES_DIR"
cp -f "$SOURCE_VDF" "$TEMPLATES_DIR/$TEMPLATE_NAME"
echo "installed Steam template: $TEMPLATES_DIR/$TEMPLATE_NAME"

CONFIGS_ROOT="$STEAM_DIR/steamapps/common/Steam Controller Configs"
if [[ ! -d "$CONFIGS_ROOT" ]]; then
  echo "note: Steam Controller Configs directory not found at $CONFIGS_ROOT; template copied only."
  exit 0
fi

TIMESTAMP="$(date -u +%Y%m%d-%H%M%S)"
shopt -s nullglob
for cfg in "$CONFIGS_ROOT"/*/config/configset_controller_neptune.vdf; do
  backup="${cfg}.bak-${TIMESTAMP}"
  cp -p "$cfg" "$backup"
  echo "backed up: $backup"

  python3 - "$cfg" "$TEMPLATE_NAME" <<'PY'
import re
import sys
from pathlib import Path

cfg_path = Path(sys.argv[1])
template_name = sys.argv[2]
text = cfg_path.read_text(encoding="utf-8", errors="replace")

def upsert_app_block(content: str, app_key: str, template: str) -> str:
    pattern = re.compile(
        r'(\t"' + re.escape(app_key) + r'"\s*\{\s*)(.*?)(\n\t\})',
        re.DOTALL | re.IGNORECASE,
    )
    replacement_block = f'\t"{app_key}"\n\t{{\n\t\t"template"\t\t"{template}"\n\t}}'
    if pattern.search(content):
        return pattern.sub(replacement_block, content, count=1)
    idx = content.rfind("}")
    if idx == -1:
        return content + "\n" + replacement_block + "\n"
    return content[:idx].rstrip() + "\n" + replacement_block + "\n}\n"

text = upsert_app_block(text, "3687743182", template_name)
text = upsert_app_block(text, "gravity engine", template_name)
cfg_path.write_text(text, encoding="utf-8")
PY
  echo "updated configset: $cfg"
done
