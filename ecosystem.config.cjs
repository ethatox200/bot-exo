// Lancement 24h/24 avec pm2 :  pm2 start ecosystem.config.cjs
module.exports = {
  apps: [{
    name: 'mbc-bot',
    script: 'src/index.js',
    node_args: '--env-file=.env --disable-warning=ExperimentalWarning',
    env: {
      TZ: 'Europe/Paris', // clôture du lundi 00h à l'heure française, même si le serveur est en UTC
    },
    autorestart: true,
    restart_delay: 5000,
    max_memory_restart: '300M',
  }],
};
