# Réglages TwoTrees Totem S — module D-B5500S 5,5 W

## Focale : une seule hauteur pour tout
**Capot à 1,5 mm** du matériau pour **graver ET découper** (testé sur HDF 3 mm).
- À 2 mm la gravure est un peu plus foncée, mais la découpe du HDF 3 mm ne traverse pas (même 7 passes).
- Cale : `stl/calibration/Cale focale 1 a 3 mm aimant.stl`, doigt 1,5 mm.

## Réglages Grbl (`$$`)
| Réglage | Valeur | Note |
|---|---|---|
| `$22` | 0 | Pas de homing (fins de course sur Probe) |
| `$30` | 1000 | Puissance max = S1000 |
| `$31` | 0 | |
| `$32` | 1 | Mode laser |
| `$100 / $101` | 80 | pas/mm |
| `$110 / $111` | 6000 | vitesse max mm/min |
| `$120 / $121` | 500 | accélération (1000 possible) |
| `$130 / $131` | **302 / 303** | course réelle mesurée |

Gravure limitée à ~3000 mm/min (carte 8 bits).

## Paramètres validés — HDF 3 mm, capot 1,5 mm
| Usage | Vitesse | Puissance | Passes |
|---|---|---|---|
| Noir net (logo, texte, QR) | 2000 mm/min | 65 % | 1 |
| Noir rapide | 3000 mm/min | 80 % | 1 |
| Brun foncé | 3000 mm/min | 50 % | 1 |
| Brun clair / repères | 3000 mm/min | 20 % | 1 |
| Texte fin (ligne) | 1800 mm/min | 32 % | 1 |
| Photo tramage Jarvis 0,12 mm | 3000 mm/min | 40 % | 1 |
| **Découpe** | 150 mm/min | 100 % | 5 (6 par sécurité) |

Mode M4 pour la gravure. À éviter : 1000 mm/min au-delà de 60 % (brûlure + auréole).
Découpe : planche surélevée (rails/plots), air assist à fond.

### Valeurs communautaires (Micro Center, Totem S, 100 %)
| Matériau | Gravure | Découpe |
|---|---|---|
| Contreplaqué | 3000 mm/min | 360 mm/min × 8 |
| Cuir | 3000 mm/min | 360 mm/min × 3 |
| Papier | — | 1200 mm/min × 1 |
| Toile | — | 360 mm/min × 1 |
| Noyer | 3000 mm/min | — |
| Inox nu | ne marque pas | — |

## Calibration
1. `gcode/Grille puissance gravure V2 10-80pc.nc` — 8 puissances (10–80 %) × 5 vitesses (1000–3000), capot à 2 mm (Origine puis Place origine)
   `gcode/Grille gravure HDF focale 2mm.nc` — version fine 5–40 %
2. `gcode/Test decoupe HDF3 9 carres H1.5.nc` — 3 vitesses × 3 nombres de passes, capot à 1,5 mm

Les fichiers G-code sont calés pour une zone 302 × 303 ; utiliser **Cadrer** avant de lancer.

## Décalage croix rouge → laser
Mesuré à 2 mm : **X −5 / Y +13** (la croix vise 5 mm à gauche et 13 mm vers l'arrière du laser).
Vérification : `gcode/Grille decalage croix 60mm.nc` (Origine + Place origine, la croix indique le décalage sur les graduations).
Dans LightBurn : Paramètres du périphérique → Activer le décalage du pointeur → X −5 / Y 13.

## Réhausses
Avec les réhausses de 15 mm, poser la pièce sur les plots plats / rails de 15 mm : la hauteur ne change pas, re-vérifier quand même avec la cale.
