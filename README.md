# Ski7Laux

Les 7 Laux en un coup d'œil, sur téléphone : **remontées** et **pistes** ouvertes, les
**3 webcams**, la **position de votre groupe**, et le **trajet à suivre** pour aller où vous voulez.

👉 **[Ouvrir l'application](https://magcad.github.io/Ski7Laux/)** : magcad.github.io/Ski7Laux

📲 **[L'installer sur son téléphone : guide en images](INSTALLER.md)**
([iPhone](INSTALLER.md#iphone) · [Android](INSTALLER.md#android)), gratuit, une minute, sans compte

📊 **[Fréquentation](https://magcad.github.io/Ski7Laux/frequentation.html)** : combien d'appareils ouvrent l'application chaque jour

> Application personnelle, sans lien avec la station. Sur place, la signalisation et les
> consignes des pisteurs font foi.

## Ce que fait l'application

- **Bandeau permanent** : remontées ouvertes, pistes ouvertes, risque d'avalanche, âge du relevé.
- **Carte** : fond d'hiver dessiné pour le ski, ou photo aérienne. Les trois villages restent
  toujours à l'écran, avec une flèche quand ils sont hors champ. Trait plein : piste ouverte. Trait fin : ouverture
  prévue. Pointillé gris : fermée. Un appui sur une piste ou une remontée ouvre sa fiche.
- **Remontées** et **Pistes** : listes par secteur, filtres « ouvertes », « damées » et par
  couleur.
- **Webcams** : Bouquetins, Grand Cerf et Oursière sur un seul écran, avec l'âge de chaque
  image. Un appui l'ouvre en grand : on glisse pour se déplacer, on pince pour agrandir.
- **Où aller ?** : les remontées proches, et le trajet étape par étape vers un village, une
  personne du groupe ou n'importe quel point touché sur la carte. **Go** lance le trajet :
  l'instruction en cours, ce qui reste à parcourir et la suite s'affichent, et le trajet se recalcule si l'on s'en écarte ou si une remontée ferme.
  « Arrêter le trajet » y met fin.
- **Ma journée** : l'heure à laquelle repartir pour rentrer à son village avant la fermeture des
  remontées, la météo en haut et en bas, et le bilan du jour (dénivelé, descentes, remontées).
- **Lieux pratiques** : restaurants, toilettes, parkings et secours, sur la carte en zoomant, ou
  du plus rapide au plus long à rejoindre dans « Où aller ? ».
- **Mode poche** : écran noir et tactile bloqué, la position continue de partir au groupe. Un
  téléphone verrouillé, lui, coupe le GPS de toute application web.
- **Économe** : le GPS ne se réveille que toutes les 10 à 30 secondes, sauf près d'un changement d'étape.
- **Groupe** : créez un groupe, envoyez le lien, chacun voit les autres et peut proposer un
  rendez-vous au pied d'une remontée.
- Fonctionne hors réseau avec le dernier état connu et les cartes déjà vues.

## Structure

Même principe que ReliefLac : modules ES natifs, aucun build, site statique sur GitHub Pages.

```
index.html app.css src/   application
vendor/                   MapLibre GL JS, vendorisé
frequentation.html        nombre d'appareils par jour, page à part
config/app.json           webcams, relais du groupe, fréquence d'actualisation
config/pistes.json        rapprochement tracés OpenStreetMap ↔ bulletin officiel
data/status.json          états et webcams, réécrit par le workflow
data/domain.json          tracés des pistes et remontées
data/network.json         réseau orienté du guidage, avec altitudes
data/altitudes.bin        grille d'altitudes du domaine
data/relief.webp          fond de carte d'hiver ; alentours.webp : le même, de loin
data/decor.json           routes et bâtiments
data/places.json          restaurants, toilettes, parkings, secours
docs/installation/        images du guide INSTALLER.md, dessinées par tools/build_guide.cjs
tools/                    relevé, construction des tracés, serveur local (Python seul)
test/                     node --test test/
.github/workflows/        relevé automatique, de novembre à avril
```

## Données

| Donnée | Source |
|---|---|
| États, horaires, avalanche | Flux du plan interactif officiel, `infomontagne.les7laux.com` |
| Webcams | Skaping |
| Météo | [Open-Meteo](https://open-meteo.com/), licence CC BY 4.0 |
| Tracés, lieux pratiques | © les contributeurs d'OpenStreetMap, licence ODbL |
| Relief, altitudes, forêts, photo aérienne | IGN Géoplateforme (RGE ALTI, BD TOPO), Etalab 2.0 |

Le bulletin et Skaping n'envoient pas d'en-tête CORS, la page ne peut donc pas les lire
elle-même. La station publie un bulletin toutes les 5 minutes ; `status.yml` le lit chaque
minute de 6 h à 19 h, commite aussitôt un changement, et sinon toutes les 10 minutes environ.
Les séries de relevés s'enchaînent toutes seules, d'un jour à l'autre, sans dépendre de
l'horaire de GitHub, qui prend parfois des heures de retard. L'âge du relevé est toujours
affiché, en orange au-delà de 45 minutes. Pour relancer à la main : onglet Actions,
« Relever remontées… », « Run workflow ».

Limites connues des tracés :

- « Oursons » et « Plan du Pra inférieure » n'existent pas dans OpenStreetMap : elles sont dans
  la liste, pas sur la carte ;
- la limite entre parties inférieure et supérieure est **estimée** pour Armillaire, Clapierre
  et Mataru (`approx` dans `config/pistes.json`).

## Guidage

La carte est plate, la montagne non. Le trajet se calcule donc sur un réseau **orienté** : une
remontée ne fait que monter, une piste ne fait que descendre, et chaque point porte son
altitude IGN. Un lieu proche mais plus haut n'est proposé que par la remontée qui y mène.

- Seuls les éléments ouverts comptent, et une remontée qui fermerait avant l'arrivée est
  exclue. Station fermée, le trajet se fonde sur les ouvertures prévues, et le dit.
- La difficulté maximale se choisit (bleue par défaut) ; l'application signale une piste plus
  difficile qui ferait gagner au moins un quart d'heure.
- Les itinéraires Freeski et le snowpark sont exclus.
- Les durées sont des **estimations** : la montée à la vitesse de chaque remontée (`LIFT_SPEED`
  dans `src/route.js` ; 15 minutes pour la Pincerie), 5 minutes en haut pour se retrouver, puis
  la descente d'un skieur moyen. Elles ignorent l'affluence réelle.
- Les raccords entre pistes sont déduits d'OpenStreetMap et du relief, pas relevés sur place.

### Rentrer à temps

« Ma journée » cherche la dernière heure de départ qui permet encore de prendre toutes les
remontées du retour avant leur fermeture, depuis la position actuelle et depuis chaque village.
L'heure affichée garde **15 minutes de marge**. L'alerte vient 45 puis 15 minutes avant, si
l'application est ouverte ou en mode poche : téléphone verrouillé, un site web ne peut pas
prévenir. Une remontée arrêtée par le vent n'est prise en compte qu'au relevé suivant.

### Se retrouver

Depuis la fiche d'une personne du groupe, « Se retrouver à une remontée » cherche celle au pied
de laquelle vous serez **réunis au plus tôt** : c'est l'arrivée du dernier qui compte. Les deux
trajets s'affichent, et la proposition arrive sur l'autre téléphone, qui peut l'accepter. Elle
voyage avec la position, chiffrée de la même façon : il faut donc partager la sienne, et
l'autre ne la voit qu'avec l'application ouverte.

## Positions du groupe

Le site n'a pas de serveur. Les positions passent par deux relais MQTT publics (EMQX et
HiveMQ), donc **chiffrées sur le téléphone** (AES-GCM) avec une clé tirée du code du groupe. Le
code ne leur est jamais envoyé : ils ne voient ni nom, ni lieu, seulement des octets et des
adresses IP. Quiconque possède le code voit en revanche le groupe : ne le publiez pas.

- Le partage est coupé par défaut et s'arrête chaque soir.
- La dernière position reste sur les relais 3 h au plus ; couper le partage l'efface.
- **Écran verrouillé, un site web ne reçoit plus le GPS.** Le groupe voit alors la dernière
  position connue, avec son âge.
- Ces relais sont gratuits et sans garantie : ce n'est pas un outil de secours. Numéro
  d'urgence : 112.

## Fréquentation

La [page de fréquentation](https://magcad.github.io/Ski7Laux/frequentation.html) montre le nombre
d'appareils par jour, et rien d'autre. Ni cookie, ni identifiant, ni outil de mesure extérieur.

- Chaque appareil compte **une fois par jour**, même s'il ouvre l'application dix fois. Une personne
  qui utilise un téléphone et un ordinateur compte pour deux.
- C'est un ordre de grandeur : GitHub actualise ses compteurs avec du retard, et un passage sans
  réseau n'est pas compté ce jour-là.
- Une fois par jour, l'application télécharge un petit fichier « du jour » joint à une
  [release](https://github.com/magcad/Ski7Laux/releases) du dépôt ; GitHub en compte les
  téléchargements. La demande ne porte ni nom, ni position, ni groupe, ni page d'origine, seulement
  un numéro au hasard, neuf à chaque fois et gardé nulle part : sans lui, GitHub ne compterait
  qu'une fois tous les téléphones d'une même connexion.
- Pour ne pas compter deux fois, le téléphone retient **la date de son dernier passage**. Elle y
  reste, et n'est plus prise en compte après treize mois.
- Le réglage « Ne pas me suivre » (Do Not Track) ou « contrôle global de la confidentialité » du
  navigateur, quand il existe, vaut refus : l'appareil n'est pas compté.
- Le compteur est, comme le site, hébergé par GitHub, qui reçoit l'adresse IP des visiteurs. Le
  projet ne la voit pas et ne la conserve pas.
- `tools/open_days.py` ouvre les compteurs d'avance ; le relevé automatique le lance chaque jour.

## Météo et bilan du jour

- La météo est demandée à Open-Meteo pour **deux points fixes** du domaine, à l'ouverture de
  « Ma journée » : la position du skieur n'est jamais envoyée.
- Le bilan se calcule sur le téléphone, y reste, et s'efface le lendemain. Il n'allume pas le GPS :
  il compte ce que voient la carte ou le mode poche, et sous-estime donc une journée passée
  téléphone verrouillé.

## Développement

```bash
python tools/serve.py                    # http://localhost:8124
node --test test/                        # vérifications
python tools/fetch_status.py --force     # relevé immédiat
python tools/build_domain.py --refresh   # reconstruit les tracés depuis OpenStreetMap
python tools/build_relief.py --refresh   # fond de carte (numpy, scipy, Pillow)
python tools/build_network.py            # réseau du guidage, après les deux précédents
python tools/build_places.py             # lieux pratiques, après le réseau
```

À chaque déploiement, incrémenter la version dans `src/version.js` **et** `sw.js`. Le workflow
commite dans `main` : faire `git pull --rebase` avant de pousser.
