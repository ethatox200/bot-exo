# Bot MBC

Bot Discord du groupe : suivi des logs du coffre (ventes de drogue, salaires, stock, armes),
tickets & recrutement, modération, alertes, absences, événements, salons vocaux…

## Installation (Docker)

```bash
git clone https://github.com/ethatox200/bot-exo.git
cd bot-exo
cp .env.example .env          # puis mettre le token : DISCORD_TOKEN=...
# (la base est stockée dans le volume Docker "mbc-data", conservé entre les mises à jour)
docker compose up -d --build
docker compose logs -f        # doit afficher « Connecté en tant que … »
```

- Mise à jour : `git pull && docker compose up -d --build`
- Arrêt : `docker compose down`

## Sans Docker

Node.js 24 requis.

```bash
npm ci
npm start                     # ou : pm2 start ecosystem.config.cjs
```

## Données

Tout l'état du bot (logs, stock, tickets, réglages) est dans `data/mbc.db`,
avec une sauvegarde quotidienne dans `data/backups/` (7 jours gardés).
Ce dossier et le fichier `.env` ne sont **jamais** envoyés sur GitHub.

Dans Discord, `/aide` liste les commandes disponibles selon ton rôle.
