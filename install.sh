#!/usr/bin/env bash
# Installation / mise a jour de BBR Maker (laser-ui) sur Raspberry Pi
# Usage : bash install.sh      (depuis le dossier du depot clone)
set -e
DIR="$(cd "$(dirname "$0")" && pwd)"
DEST="$HOME/laser-ui"
USER_NAME="$(id -un)"

command -v node >/dev/null || { echo "Node.js absent : installe CNCjs (ou Node 16+) d'abord."; exit 1; }
echo "== Installation dans $DEST (utilisateur $USER_NAME)"
mkdir -p "$DEST/public" "$HOME/gcode"

# Sauvegarde de l'existant
if [ -f "$DEST/server.js" ]; then
  B="$DEST/sauvegarde-$(date +%Y%m%d-%H%M%S)"; mkdir -p "$B"
  cp -r "$DEST/server.js" "$DEST/public" "$B/" 2>/dev/null || true
  echo "   ancienne version sauvegardee dans $B"
fi

cp "$DIR/laser-ui/server.js" "$DIR/laser-ui/package.json" "$DIR/laser-ui/package-lock.json" "$DEST/"
cp "$DIR/laser-ui/public/"* "$DEST/public/"

# La config perso n'est JAMAIS ecrasee
if [ ! -f "$DEST/config.json" ]; then
  cp "$DIR/laser-ui/config.example.json" "$DEST/config.json"
  echo "   config.json cree (zone 302 x 303). Adapte-le a ta machine."
else
  echo "   config.json existant conserve"
fi

cd "$DEST" && npm install --omit=dev --no-audit --no-fund
node --check server.js

sed -e "s#__USER__#$USER_NAME#g" -e "s#__DIR__#$DEST#g" "$DIR/laser-ui/laser-ui.service" > /tmp/laser-ui.service
sudo cp /tmp/laser-ui.service /etc/systemd/system/laser-ui.service
sudo systemctl daemon-reload
sudo systemctl enable laser-ui
sudo systemctl restart laser-ui
IP="$(hostname -I | awk '{print $1}')"
echo "== OK. Interface : http://$IP:3000  (version PC : http://$IP:3000/pc.html)"
