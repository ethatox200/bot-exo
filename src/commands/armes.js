import { SlashCommandBuilder } from 'discord.js';
import { getLinks, getSettings, searchItems, searchPlayers, setSetting } from '../db.js';
import { playerLabel } from '../report.js';
import { computeHoldings, getWeaponConfig, weaponHistory, weaponKind } from '../weapons.js';
import { buildEmbeds, EPHEMERAL, fmt, sendPages, time } from '../utils.js';

export default {
  data: new SlashCommandBuilder()
    .setName('armes')
    .setDescription('Suivi des armes du coffre')
    .addSubcommand(sc => sc.setName('qui-a-quoi').setDescription('Qui a des armes sur lui (sorties du coffre et pas rendues)'))
    .addSubcommand(sc => sc.setName('joueur').setDescription('Historique des armes d\'un membre')
      .addStringOption(o => o.setName('nom').setDescription('Nom RP').setRequired(true).setAutocomplete(true)))
    .addSubcommand(sc => sc.setName('alerte').setDescription('Alerte quand quelqu\'un sort beaucoup d\'armes')
      .addIntegerOption(o => o.setName('quantite').setDescription('Nombre d\'armes (0 = désactivé, défaut 3)').setRequired(true).setMinValue(0).setMaxValue(100))
      .addIntegerOption(o => o.setName('minutes').setDescription('En moins de X minutes (défaut 60)').setMinValue(1).setMaxValue(1440)))
    .addSubcommand(sc => sc.setName('alerte-feu').setDescription('Alerte à CHAQUE arme à feu sortie (pistolet, fusil…)')
      .addBooleanOption(o => o.setName('etat').setDescription('Activée ?').setRequired(true)))
    .addSubcommandGroup(g => g.setName('mots').setDescription('Mots qui identifient une arme dans les logs')
      .addSubcommand(sc => sc.setName('ajouter').setDescription('Ajoute un mot (ex : nom d\'une arme du serveur)')
        .addStringOption(o => o.setName('mot').setDescription('Mot').setRequired(true).setMaxLength(40)))
      .addSubcommand(sc => sc.setName('retirer').setDescription('Retire un mot')
        .addStringOption(o => o.setName('mot').setDescription('Mot').setRequired(true)))
      .addSubcommand(sc => sc.setName('liste').setDescription('Liste des mots + items reconnus comme armes'))),

  async autocomplete(interaction) {
    const q = interaction.options.getFocused();
    await interaction.respond(searchPlayers(interaction.guildId, q).map(n => ({ name: n, value: n })));
  },

  async execute(interaction) {
    const gid = interaction.guildId;
    const group = interaction.options.getSubcommandGroup(false);
    const sub = interaction.options.getSubcommand();
    const cfg = getWeaponConfig(gid);
    const links = getLinks(gid);

    if (group === 'mots') {
      if (sub === 'liste') {
        // Items vus dans les logs, classés
        const items = searchItems(gid, ''); // tous les items distincts vus dans les logs
        const weapons = items.filter(i => weaponKind(i, cfg.words) === 'arme');
        const ammo = items.filter(i => weaponKind(i, cfg.words) === 'munition');
        return interaction.reply({
          content: [
            `🔤 **Mots (${cfg.words.length})** : ${cfg.words.map(w => `\`${w}\``).join(' ')}`,
            `\n🔫 **Items reconnus comme armes** : ${weapons.length ? weapons.map(i => `\`${i}\``).join(', ') : '*aucun encore*'}`,
            `📦 **Munitions** : ${ammo.length ? ammo.map(i => `\`${i}\``).join(', ') : '*aucune*'}`,
            '-# Une arme n\'est pas reconnue ? Ajoute un mot de son nom avec `/armes mots ajouter`.',
          ].join('\n').slice(0, 2000),
          ...EPHEMERAL,
        });
      }
      const mot = interaction.options.getString('mot').trim().toLowerCase();
      const words = sub === 'ajouter' ? [...new Set([...cfg.words, mot])] : cfg.words.filter(w => w !== mot);
      setSetting(gid, 'weapons', { ...(getSettings(gid).weapons ?? {}), words });
      return interaction.reply({ content: `✅ ${sub === 'ajouter' ? 'Ajouté' : 'Retiré'} : \`${mot}\` (${words.length} mots).`, ...EPHEMERAL });
    }

    if (sub === 'alerte-feu') {
      const etat = interaction.options.getBoolean('etat');
      setSetting(gid, 'weapons', { ...(getSettings(gid).weapons ?? {}), alert_each_firearm: etat });
      return interaction.reply({
        content: etat ? '🔫 Alerte à **chaque arme à feu** sortie du coffre (pas les armes blanches ni les munitions).' : '🔕 Alerte armes à feu désactivée.',
        ...EPHEMERAL,
      });
    }

    if (sub === 'alerte') {
      const quantite = interaction.options.getInteger('quantite');
      const minutes = interaction.options.getInteger('minutes') ?? cfg.alert_minutes;
      setSetting(gid, 'weapons', { ...(getSettings(gid).weapons ?? {}), alert_qty: quantite, alert_minutes: minutes });
      return interaction.reply({
        content: quantite ? `🔫 Alerte si quelqu'un sort **${quantite} armes ou plus** en moins de **${minutes} min** (dans le salon des alertes).` : '🔕 Alerte armes désactivée.',
        ...EPHEMERAL,
      });
    }

    if (sub === 'qui-a-quoi') {
      await interaction.deferReply(EPHEMERAL);
      const holders = computeHoldings(gid);
      const total = holders.reduce((s, p) => s + p.total, 0);
      const blocks = holders.map(p =>
        `${playerLabel(p.player, links)} — **${fmt(p.total)}** arme(s) · dernier mouvement ${time(p.lastTs, 'R')}\n${p.items.map(i => `└ ${fmt(i.qty)}x ${i.item}`).join('\n')}`);
      return sendPages(interaction, buildEmbeds('🔫 Qui a quoi sur lui', [
        `**${fmt(total)}** arme(s) sorties du coffre et pas rendues, chez **${holders.length}** membre(s).\n-# Calculé sur les logs lus : retraits − dépôts.`,
        ...blocks,
      ], { color: 0x992d22 }));
    }

    if (sub === 'joueur') {
      const name = interaction.options.getString('nom');
      const list = weaponHistory(gid, name);
      const holding = computeHoldings(gid).find(p => p.player.toLowerCase() === name.toLowerCase());
      if (!list.length) return interaction.reply({ content: `Aucun mouvement d'arme pour **${name}**.`, ...EPHEMERAL });
      return interaction.reply({
        content: [
          `🔫 **${playerLabel(list[0].player, links)}**`,
          holding ? `Sur lui : ${holding.items.map(i => `**${i.qty}x** ${i.item}`).join(', ')}` : 'Sur lui : *rien*',
          '',
          ...list.map(e => `${e.action === 'retrait' ? '🔴 sorti' : '🟢 rendu'} **${fmt(e.qty)}x** ${e.item} — ${time(e.ts, 'g')}`),
        ].join('\n').slice(0, 2000),
        allowedMentions: { parse: [] },
        ...EPHEMERAL,
      });
    }
  },
};
