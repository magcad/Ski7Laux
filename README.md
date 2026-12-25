# Ski7Laux

Les 7 Laux en un coup d'œil, sur téléphone : **remontées** et **pistes** ouvertes, les
**3 webcams**, et la **position de votre groupe** sur la carte.

👉 **[magcad.github.io/Ski7Laux](https://magcad.github.io/Ski7Laux/)**

> Application personnelle, sans lien avec la station. Sur place, la signalisation et les
> consignes des pisteurs font foi.

## Ce que fait l'application

- **Bandeau permanent** : remontées ouvertes, pistes ouvertes, risque d'avalanche, âge du relevé.
- **Carte** : fond IGN (plan ou photo). Trait plein : piste ouverte. Trait fin : ouverture
  prévue. Pointillé gris : fermée. Un appui sur une piste ou une remontée ouvre sa fiche.
- **Remontées** et **Pistes** : listes par secteur, filtres « ouvertes » et par couleur.
- **Webcams** : Bouquetins, Grand Cerf et Oursière sur un seul écran, avec l'âge de chaque
  image. « Direct » ouvre la caméra en plein écran.
- **Groupe** : créez un groupe, envoyez le lien, chacun voit les autres.
- Fonctionne hors réseau avec le dernier état connu et les cartes déjà vues.

## Structure

Même principe que ReliefLac : modules ES natifs, aucun build, site statique sur GitHub Pages.

```
index.html app.css src/   application
vendor/                   MapLibre GL JS, vendorisé
config/app.json           webcams, relais du groupe, fréquence d'actualisation
config/pistes.json        rapprochement tracés OpenStreetMap ↔ bulletin officiel
data/status.json          états et webcams, réécrit par le workflow
data/domain.json          tracés des pistes et remontées
tools/                    relevé, construction des tracés, serveur local (Python seul)
test/                     node --test test/
.github/workflows/        relevé automatique, de novembre à avril
```

## Données

| Donnée | Source |
|---|---|
| États, horaires, avalanche | Flux du plan interactif officiel, `infomontagne.les7laux.com` |
| Webcams | Skaping |
| Tracés | © les contributeurs d'OpenStreetMap, licence ODbL |
| Fonds de carte | IGN Géoplateforme, Etalab 2.0 |

Le bulletin et Skaping n'envoient pas d'en-tête CORS, la page ne peut donc pas les lire
elle-même. `status.yml` les relève toutes les 10 minutes environ et commite le résultat.
GitHub retarde parfois ces tâches : l'âge du relevé est toujours affiché, en orange au-delà
de 45 minutes.

Limites connues des tracés :

- « Oursons » et « Plan du Pra inférieure » n'existent pas dans OpenStreetMap : elles sont dans
  la liste, pas sur la carte ;
- la limite entre parties inférieure et supérieure est **estimée** pour Armillaire, Clapierre
  et Mataru (`approx` dans `config/pistes.json`).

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

## Développement

```bash
python tools/serve.py                    # http://localhost:8124
node --test test/                        # vérifications
python tools/fetch_status.py --force     # relevé immédiat
python tools/build_domain.py --refresh   # reconstruit les tracés depuis OpenStreetMap
```

À chaque déploiement, incrémenter la version dans `src/version.js` **et** `sw.js`. Le workflow
commite dans `main` : faire `git pull --rebase` avant de pousser.
