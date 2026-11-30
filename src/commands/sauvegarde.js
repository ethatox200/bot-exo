import { SlashCommandBuilder, AttachmentBuilder } from 'discord.js';
import { existsSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { db } from '../db.js';
import { EPHEMERAL } from '../utils.js';

const PENDING = 'data/restore-pending.db';

export default {
  data: new SlashCommandBuilder()
    .setName('sauvegarde')
    .setDescription('Base de données du bot (télécharger / restaurer)')
    .addSubcommand(sc => sc.setName('telecharger').setDescription('Reçois une copie de la base actuelle (fichier mbc.db)'))
    .addSubcommand(sc => sc.setName('restaurer').setDescription('Remplace la base par un fichier mbc.db (le bot redémarre)')
      .addAttachmentOption(o => o.setName('fichier').setDescription('Le fichier mbc.db').setRequired(true))),

  async execute(interaction) {
    const sub = interaction.options.getSubcommand();

    if (sub === 'telecharger') {
      await interaction.deferReply(EPHEMERAL);
      const tmp = `data/export-${Date.now()}.db`;
      try {
        db.exec(`VACUUM INTO '${tmp}'`); // copie cohérente même pendant que le bot tourne
        const size = statSync(tmp).size;
        if (size > 10 * 1024 * 1024) {
          return await interaction.editReply(`❌ La base fait ${(size / 1024 / 1024).toFixed(1)} Mo : trop gros pour être envoyé sur Discord (10 Mo max). Les sauvegardes automatiques restent dans \`data/backups\` sur le serveur.`);
        }
        const file = new AttachmentBuilder(tmp, { name: `mbc-${new Date().toLocaleDateString('sv-SE')}.db` });
        await interaction.editReply({ content: '💾 Voici la base actuelle du bot. Garde-la précieusement (elle contient tout : logs, stock, tickets, réglages…).', files: [file] });
      } finally {
        rmSync(tmp, { force: true }); // jamais de fichiers d'export qui s'accumulent
      }
      return;
    }

    // restaurer
    const att = interaction.options.getAttachment('fichier');
    if (att.size > 100 * 1024 * 1024) return interaction.reply({ content: '❌ Fichier trop gros.', ...EPHEMERAL });
    await interaction.deferReply(EPHEMERAL);

    const buf = Buffer.from(await (await fetch(att.url)).arrayBuffer());
    if (buf.subarray(0, 16).toString('latin1') !== 'SQLite format 3\u0000') {
      return interaction.editReply('❌ Ce fichier n\'est pas une base de données du bot (il faut le fichier `mbc.db`).');
    }

    // Vérifie que c'est bien une base du bot avant de remplacer quoi que ce soit
    writeFileSync(PENDING, buf);
    let summary;
    try {
      const check = new DatabaseSync(PENDING, { readOnly: true });
      const tables = check.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(t => t.name);
      if (!tables.includes('events') || !tables.includes('settings')) throw new Error('tables manquantes');
      const n = (t) => (tables.includes(t) ? check.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n : 0);
      summary = `${n('events')} logs · ${n('settings')} réglages · ${n('tickets')} tickets · ${n('sanctions')} sanctions`;
      check.close();
    } catch (err) {
      rmSync(PENDING, { force: true });
      return interaction.editReply(`❌ Fichier invalide : ce n'est pas une base du bot MBC (${err.message}).`);
    }

    await interaction.editReply([
      `✅ **Base reçue** : ${summary}.`,
      '🔄 Le bot **redémarre** pour la charger (environ 10 secondes). L\'ancienne base est gardée dans les sauvegardes.',
    ].join('\n'));
    console.log(`📥 Restauration demandée par ${interaction.user.tag} — redémarrage`);
    // Docker / pm2 relance le bot automatiquement ; au démarrage, db.js installe la nouvelle base
    setTimeout(() => process.exit(0), 1500);
  },
};

export const hasPendingRestore = () => existsSync(PENDING);
