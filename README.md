# BBR Maker — TwoTrees Totem S (5,5 W)

Interface tactile + PC pour graveur laser Grbl piloté par **CNCjs sur Raspberry Pi**, et mes réglages testés pour le **TwoTrees Totem S** (module D-B5500S 5,5 W, carte LKS 8 bits, Grbl 1.1f).

> ⚠️ Lunettes de protection **445–450 nm OD4+** obligatoires. Jamais de PVC ni de simili-cuir. Ne jamais laisser le laser travailler sans surveillance.

## Contenu
| Dossier | Quoi |
|---|---|
| `laser-ui/` | L'interface BBR Maker (écran 3,5" 480×320 + version PC `pc.html`) |
| `lightburn/` | Bibliothèque de matériaux LightBurn (`.clb`) |
| `gcode/` | Fichiers de calibration (grille de gravure, test de découpe) |
| `stl/` | Pièces à imprimer : cale focale 1–3 mm, clip avant module, bec air assist |
| `docs/` | Réglages machine (`$$`), focale, paramètres validés |

## Fonctions de l'interface
- Jog, origine (fins de course sur la broche Probe), test laser
- **Cadrer** en suivant la forme du dessin (laser éteint) ou en rectangle
- **Fichier sous la croix** : la croix rouge au centre de la pièce = centre de la gravure
- Mesure et enregistrement du décalage croix rouge / laser
- Réglage de la focale, test de hauteur (rampe)
- Lecture et application des réglages `$$` recommandés
- Durée estimée, temps restant, heure de fin
- Caméra (Logitech C270 via CNCjs)

## Installation sur le Raspberry Pi
Prérequis : Raspberry Pi OS, **CNCjs installé et lancé au moins une fois** (port 8000, il crée `~/.cncrc`), graveur branché en USB (`/dev/ttyUSB0`).

```bash
git clone https://github.com/VOTRE-PSEUDO/bbr-maker.git
cd bbr-maker
bash install.sh
```
L'interface est ensuite sur `http://IP-DU-PI:3000` (écran) et `http://IP-DU-PI:3000/pc.html` (PC).

**Mise à jour :**
```bash
cd ~/bbr-maker && git pull && bash install.sh
```
Votre `~/laser-ui/config.json` n'est jamais écrasé ; l'ancienne version est sauvegardée.

## Configuration (`~/laser-ui/config.json`)
| Clé | Totem S | Rôle |
|---|---|---|
| `machine.workX / workY` | 302 / 303 | Course réelle mesurée (mm) |
| `origin.centerX / centerY` | 151 / 151.5 | Centre du plateau |
| `machine.sMax` | 1000 | `$30` |
| `cncjs.serialPort` | `/dev/ttyUSB0` | Port du graveur |
| `pointer.dx / dy` | à mesurer | Décalage croix rouge → laser (Réglages → Croix rouge) |

Après modification : `sudo systemctl restart laser-ui`.

Voir [`docs/reglages-totem-s.md`](docs/reglages-totem-s.md) pour la focale et les paramètres matériaux.

## Licence
MIT — libre d'utilisation et de modification.
