# Réglages TwoTrees Totem S — module D-B5500S 5,5 W

## Focale (la plus importante)
D'après le manuel TwoTrees : **focale fixe = 2 mm sous le bas du capot rouge**.
- **Gravure : 2 mm** entre le bas du capot et le matériau
- **Découpe 3 mm : 1,5 mm** (point focal un peu dans la matière)

Utiliser la cale `stl/calibration/Cale focale 1 a 3 mm aimant.stl` (doigts 1,0 / 1,5 / 2,0 / 2,5 / 3,0 mm).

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

## Paramètres validés
| Matériau | Opération | Vitesse | Puissance | Passes | Hauteur | Statut |
|---|---|---|---|---|---|---|
| HDF 3 mm | Découpe | 150 mm/min | 100 % | 5 (6 par sécurité) | 1,5 mm | ✅ testé |
| HDF 3 mm | Découpe | 200 mm/min | 100 % | 7 | 1,5 mm | ✅ testé |
| HDF 3 mm | Gravure noir net (logo, texte) | 2000 mm/min | 55 % | 1 | 2 mm | ✅ testé |
| HDF 3 mm | Gravure noir rapide | 3000 mm/min | 70 % | 1 | 2 mm | ✅ testé |
| HDF 3 mm | Gravure brun foncé | 3000 mm/min | 40 % | 1 | 2 mm | ✅ testé |
| HDF 3 mm | Brun clair / repères | 3000 mm/min | 15 % | 1 | 2 mm | ✅ testé |
| HDF 3 mm | Texte fin (mode Ligne) | 1800 mm/min | 28 % | 1 | 2 mm | ✅ testé |
| HDF 3 mm | Photo tramage Jarvis | 3000 mm/min | 35 % | 1 | 2 mm | ⏳ à confirmer |
| HDF 3 mm | Photo niveaux de gris | 3000 mm/min | 8 → 50 % | 1 | 2 mm | ⏳ à confirmer |

À éviter : 1000 mm/min au-delà de 60 % (brûlure + auréole).

Découpe : planche **surélevée**, air assist à fond.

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
