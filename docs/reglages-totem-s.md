# Réglages TwoTrees Totem S — module D-B5500S 5,5 W

## Focale (la plus importante)
D'après le manuel TwoTrees : **focale fixe = 2 mm sous le bas du capot rouge**.
- **Gravure : 2 mm** entre le bas du capot et le matériau
- **Découpe 3 mm : 1,5 mm** (point focal un peu dans la matière)

Utiliser la cale `stl/Cale focale 1 a 3 mm aimant.stl` (doigts 1,0 / 1,5 / 2,0 / 2,5 / 3,0 mm).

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
| HDF 3 mm | Gravure | — | — | — | 2 mm | ⏳ grille en cours |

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
1. `gcode/Grille gravure HDF focale 2mm.nc` — 5 puissances (5–40 %) × 5 vitesses (1000–3000), capot à 2 mm
2. `gcode/Test decoupe HDF3 9 carres H1.5.nc` — 3 vitesses × 3 nombres de passes, capot à 1,5 mm

Les fichiers G-code sont calés pour une zone 302 × 303 ; utiliser **Cadrer** avant de lancer.
