# BBR Maker — TwoTrees Totem S (5,5 W)

Interface tactile + PC pour graveur laser Grbl piloté par **CNCjs sur Raspberry Pi**, et mes réglages testés pour le **TwoTrees Totem S** (module D-B5500S 5,5 W, carte LKS 8 bits, Grbl 1.1f).

> ⚠️ Lunettes de protection **445–450 nm OD4+** obligatoires. Jamais de PVC ni de simili-cuir. Ne jamais laisser le laser travailler sans surveillance.

![Interface PC](docs/images/pc-accueil.jpg)

## Aperçu des écrans

### Version PC (`http://IP-DU-PI:3000/pc.html`)
| Accueil | Placement | Croix rouge |
|---|---|---|
| ![Accueil PC](docs/images/pc-accueil.jpg) | ![Placement](docs/images/pc-reglages-placement.jpg) | ![Croix rouge](docs/images/pc-reglages-croix.jpg) |
| **Focale** | **Machine `$$`** | |
| ![Focale](docs/images/pc-reglages-focale.jpg) | ![Machine](docs/images/pc-reglages-machine.jpg) | |

### Écran tactile 3,5" (480×320)
| Accueil | Déplacer | Laser | Outils |
|---|---|---|---|
| ![Accueil](docs/images/ecran-accueil.jpg) | ![Déplacer](docs/images/ecran-deplacer.jpg) | ![Laser](docs/images/ecran-laser.jpg) | ![Outils](docs/images/ecran-outils.jpg) |

## Matériel requis

![Câblage](docs/images/materiel.svg)

### Indispensable
| Matériel | Détail |
|---|---|
| Graveur laser Grbl | TwoTrees **Totem S** (module D-B5500S 5,5 W, carte LKS, Grbl 1.1f) — tout graveur Grbl 1.1 en USB fonctionne |
| Raspberry Pi | **Pi 3 B / 3 B+** ou Pi 4 (Wi-Fi intégré) |
| Alimentation Pi | **5 V 3 A officielle** — une alim faible provoque des sous-tensions et des déconnexions |
| Carte microSD | 16 Go minimum, classe 10 / A1 |
| Câble USB | Pi → carte du graveur (court, de bonne qualité) |
| Lunettes laser | **445–450 nm, OD4+** — obligatoires |
| Extraction des fumées | Ventilation vers l'extérieur ou caisson + extracteur |

### Recommandé
| Matériel | Détail |
|---|---|
| Écran tactile 3,5" | 480×320, type GPIO SPI (MHS-35 / Waveshare 3.5") — sinon tout se pilote depuis le PC ou le téléphone |
| Air assist | Pompe à air + tube PTFE 4 mm, bec à imprimer dans `stl/air-assist/` |
| Caméra | Logitech **C270** (USB) pour voir la gravure à distance |
| Cale focale | `stl/calibration/Cale focale 1 a 3 mm aimant.stl` + aimant Ø10 × 3 mm |
| Support de découpe | Réhausses 15 mm + rails à dents (`stl/pieds-supports/`) ou nid d'abeille |

### Logiciels
| Logiciel | Où |
|---|---|
| Raspberry Pi OS (Lite ou Desktop) | Raspberry Pi Imager |
| CNCjs (+ Node.js) | `npm install -g cncjs` sur le Pi |
| BBR Maker | ce dépôt, `bash install.sh` |
| LightBurn ou LaserGRBL | sur le PC, pour préparer les fichiers |
| Samba (optionnel) | partage réseau : un `.nc` copié dans le dossier est chargé automatiquement |

## Contenu
| Dossier | Quoi |
|---|---|
| `laser-ui/` | L'interface BBR Maker (écran 3,5" 480×320 + version PC `pc.html`) |
| `lightburn/` | Bibliothèque de matériaux LightBurn (`.clb`, v6 testée à 2 mm) + projet de test `.lbrn2` |
| `gcode/` | Calibration : grilles de puissance, tests de découpe, grille de décalage de la croix |
| `stl/` | Pièces à imprimer : cale focale, bec air assist (garde le capot rouge), réhausses emboîtables, supports de découpe, cales — voir [`stl/README.md`](stl/README.md) |
| `projets/` | Projets prêts : médaillon QR TikTok/Instagram + laser/volcan, texte BBR MAKER |
| `logo/` | Logo / blason BBR Maker (SVG, PNG) pour t-shirts et goodies |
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
Compatible avec le G-code de **LightBurn** (format compact) et de LaserGRBL.

Prérequis : Raspberry Pi OS, **CNCjs installé et lancé au moins une fois** (port 8000, il crée `~/.cncrc`), graveur branché en USB (`/dev/ttyUSB0`).

```bash
git clone https://github.com/bbr-maker/laser.git
cd laser
bash install.sh
```
L'interface est ensuite sur `http://IP-DU-PI:3000` (écran) et `http://IP-DU-PI:3000/pc.html` (PC).

**Mise à jour :**
```bash
cd ~/laser && git pull && bash install.sh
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
