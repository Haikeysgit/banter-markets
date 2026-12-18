# Image sources for the design prototype

The prototype (`design/prototype.html`) loads these images from their sources. None are copied into this repository.

## Landing photo

| Image | Source | Licence |
|---|---|---|
| People watching a football match on a television | Ibrahim Guetar on Unsplash: https://unsplash.com/photos/F1j5txbVebE, served from `https://images.unsplash.com/photo-1730933900185-6bf7eeefe23f` | Unsplash Licence (free to use, credit given on the page) |

## Club crests and player cut-outs

These come from TheSportsDB (`https://www.thesportsdb.com`), the same free source the app checks results against. They are loaded from `https://r2.thesportsdb.com/images/media/...` at `/small` size. The badges and photos belong to the clubs and the original photographers. TheSportsDB provides them for apps to display. A public launch would need proper licences for club marks and player images.

| Subject | Path |
|---|---|
| Arsenal crest | `team/badge/uyhbfe1612467038.png` |
| Chelsea crest | `team/badge/pbf4ul1782638263.png` |
| Manchester City crest | `team/badge/vwpvry1467462651.png` |
| Liverpool crest | `team/badge/kfaher1737969724.png` |
| Barcelona crest | `team/badge/wq9sir1639406443.png` |
| Real Madrid crest | `team/badge/vwvwrw1473502969.png` |
| Inter crest | `team/badge/ryhu6d1617113103.png` |
| AC Milan crest | `team/badge/wvspur1448806617.png` |
| Bournemouth crest | `team/badge/y08nak1534071116.png` |
| Bukayo Saka | `player/cutout/7np7651788606735.png` |
| Erling Haaland | `player/cutout/e8cart1789115621.png` |
| Lamine Yamal | `player/cutout/m9n4ja1761512633.png` |
| Lautaro Martinez | `player/cutout/73467l1795432698.png` |

If an image is missing, the app shows the club's letters in a coloured badge instead. On a slow network the prototype falls back the same way.
