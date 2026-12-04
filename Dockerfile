# Bot Discord MBC
# Node 24 : nécessaire pour la base de données intégrée (node:sqlite)
FROM node:24-slim

# Fuseau horaire (clôture du lundi 00h à l'heure française) + police pour écrire sur la carte des positions
# + 🎵 ffmpeg et yt-dlp pour la musique (/musique)
RUN apt-get update \
 && apt-get install -y --no-install-recommends tzdata fonts-dejavu-core ffmpeg ca-certificates curl \
 && rm -rf /var/lib/apt/lists/* \
 && curl -fsSL https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux -o /usr/local/bin/yt-dlp \
 && chmod a+rx /usr/local/bin/yt-dlp
ENV TZ=Europe/Paris \
    NODE_ENV=production

WORKDIR /app

# Dépendances d'abord (cache Docker : pas réinstallées si seul le code change)
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# Code du bot
COPY src ./src

# La base de données et les sauvegardes vivent dans /app/data (volume, voir docker-compose.yml)
RUN mkdir -p /app/data && chown -R node:node /app
USER node
VOLUME ["/app/data"]

# Le token est fourni par l'environnement (fichier .env via docker compose), pas copié dans l'image
CMD ["node", "--disable-warning=ExperimentalWarning", "src/index.js"]
