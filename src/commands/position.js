import { SlashCommandBuilder } from 'discord.js';
import {
  addPosition, deletePosition, downloadImage, findPosition, listPositions, positionMessage,
  postPanel, refreshPanels, setMap, updatePosition,
} from '../positions.js';
import { logAction } from '../audit.js';
import { EPHEMERAL, resolvePostChannel } from '../utils.js';
import { TEXT_CHANNELS } from './tableau.js';

const nameOption = (o) => o.setName('nom').setDescription('Nom du lieu (ex : Fertilisant Nord)').setRequired(true).setMaxLength(80).setAutocomplete(true);

export default {
  data: new SlashCommandBuilder()
    .setName('position')
    .setDescription('Positions GPS : message avec menu, carte et description de chaque lieu')
    .addSubcommand(sc => sc.setName('ajouter').setDescription('Ajoute un lieu avec sa capture de carte')
      .addStringOption(o => o.setName('nom').setDescription('Nom du lieu (ex : Fertilisant Nord)').setRequired(true).setMaxLength(80))
      .addAttachmentOption(o => o.setName('image').setDescription('Capture de la carte / GPS').setRequired(true))
      .addStringOption(o => o.setName('description').setDescription('Ce que c\'est, comment y aller…').setMaxLength(1000)))
    .addSubcommand(sc => sc.setName('modifier').setDescription('Change l\'image, la description ou le nom d\'un lieu')
      .addStringOption(nameOption)
      .addAttachmentOption(o => o.setName('image').setDescription('Nouvelle capture'))
      .addStringOption(o => o.setName('description').setDescription('Nouvelle description').setMaxLength(1000))
      .addStringOption(o => o.setName('nouveau_nom').setDescription('Nouveau nom').setMaxLength(80)))
    .addSubcommand(sc => sc.setName('supprimer').setDescription('Supprime un lieu').addStringOption(nameOption))
    .addSubcommand(sc => sc.setName('voir').setDescription('Affiche un lieu (visible par toi seul)').addStringOption(nameOption))
    .addSubcommand(sc => sc.setName('panneau').setDescription('Poste le message des positions (avec le menu) dans un salon')
      .addChannelOption(o => o.setName('salon').setDescription('Salon').addChannelTypes(...TEXT_CHANNELS))
      .addStringOption(o => o.setName('id').setDescription('…ou l\'identifiant du salon')))
    .addSubcommand(sc => sc.setName('carte').setDescription('Grande carte affichée dans le message des positions (vide = l\'enlever)')
      .addAttachmentOption(o => o.setName('image').setDescription('Image de la carte (vide = enlever)'))),

  async autocomplete(interaction) {
    const q = interaction.options.getFocused().toLowerCase();
    await interaction.respond(listPositions(interaction.guildId).filter(p => p.name.toLowerCase().includes(q))
      .slice(0, 25).map(p => ({ name: p.name.slice(0, 100), value: p.name.slice(0, 100) })));
  },

  async execute(interaction) {
    const gid = interaction.guildId;
    const sub = interaction.options.getSubcommand();
    const name = interaction.options.getString('nom')?.trim();
    const attachment = interaction.options.getAttachment('image');
    const description = interaction.options.getString('description');

    if (sub === 'panneau') {
      const channel = await resolvePostChannel(interaction);
      if (!channel) return;
      await interaction.deferReply(EPHEMERAL);
      await postPanel(channel);
      return interaction.editReply(`🗺️ Message des positions posté dans ${channel}. Il se met à jour tout seul quand tu ajoutes / modifies un lieu.`);
    }

    if (sub === 'voir') {
      const p = findPosition(gid, name);
      if (!p) return interaction.reply({ content: `❌ Aucun lieu **${name}**.`, ...EPHEMERAL });
      return interaction.reply({ ...positionMessage(p), ...EPHEMERAL });
    }

    // Les autres actions modifient les lieux : on répond après la mise à jour des panneaux
    await interaction.deferReply(EPHEMERAL);
    let img = null;
    if (attachment) {
      img = await downloadImage(attachment);
      if (img.error) return interaction.editReply(img.error);
    }

    let text;
    if (sub === 'carte') {
      setMap(gid, img?.buffer ?? null, img?.ext);
      text = img ? '🗺️ Grande carte ajoutée au message des positions.' : '🗺️ Grande carte enlevée.';
    } else if (sub === 'ajouter') {
      if (findPosition(gid, name)) return interaction.editReply(`❌ **${name}** existe déjà : utilise \`/position modifier\`.`);
      addPosition(gid, name, description, img.buffer, img.ext);
      text = `📍 **${name}** ajouté.`;
    } else {
      const p = findPosition(gid, name);
      if (!p) return interaction.editReply(`❌ Aucun lieu **${name}**.`);
      if (sub === 'supprimer') {
        deletePosition(gid, p.id);
        text = `🗑️ **${p.name}** supprimé.`;
      } else {
        const newName = interaction.options.getString('nouveau_nom')?.trim();
        if (newName && newName.toLowerCase() !== p.name.toLowerCase() && findPosition(gid, newName)) {
          return interaction.editReply(`❌ **${newName}** existe déjà.`);
        }
        updatePosition(gid, p.id, {
          ...(newName ? { name: newName } : {}),
          ...(description != null ? { description } : {}),
          ...(img ? { image: img.buffer, image_ext: img.ext } : {}),
        });
        text = `✏️ **${newName || p.name}** modifié.`;
      }
    }

    const updated = await refreshPanels(interaction.client, interaction.guild);
    logAction(interaction.client, gid, interaction.user, `positions : ${text.replace(/^\S+ /, '')}`, 0xe74c3c).catch(() => {});
    return interaction.editReply(`${text}${updated ? `\n-# 📌 ${updated} message(s) des positions mis à jour.` : '\n-# Poste le message avec `/position panneau`.'}`);
  },
};
