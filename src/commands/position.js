import { AttachmentBuilder, SlashCommandBuilder } from 'discord.js';
import {
  addPosition, cellOf, deletePosition, downloadImage, findPosition, GRID_ROWS, listPositions, parseCell,
  parseEmoji, positionMessage, postPanel, prepareMap, refreshPanels, renderMap, setMap, updatePosition,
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
      .addStringOption(o => o.setName('description').setDescription('Ce que c\'est, comment y aller…').setMaxLength(1000))
      .addStringOption(o => o.setName('case').setDescription('Case sur la grande carte, ex : F4 (voir /position grille)').setMaxLength(4))
      .addAttachmentOption(o => o.setName('photo').setDescription('Photo de l\'endroit en jeu (en plus de la capture GPS)'))
      .addStringOption(o => o.setName('emoji').setDescription('Emoji du lieu sur la carte et le bouton, ex : 🚗 (défaut 📍)').setMaxLength(60)))
    .addSubcommand(sc => sc.setName('placer').setDescription('Place (ou déplace) un lieu sur la grande carte')
      .addStringOption(nameOption)
      .addStringOption(o => o.setName('case').setDescription('Case, ex : F4 (voir /position grille) · vide = enlever de la carte').setMaxLength(4)))
    .addSubcommand(sc => sc.setName('grille').setDescription('Affiche la carte avec la grille pour trouver la case d\'un lieu'))
    .addSubcommand(sc => sc.setName('modifier').setDescription('Change la capture, la photo, la case, la description ou le nom d\'un lieu')
      .addStringOption(nameOption)
      .addAttachmentOption(o => o.setName('image').setDescription('Nouvelle capture GPS'))
      .addAttachmentOption(o => o.setName('photo').setDescription('Nouvelle photo de l\'endroit'))
      .addStringOption(o => o.setName('case').setDescription('Nouvelle case sur la grande carte, ex : F4').setMaxLength(4))
      .addStringOption(o => o.setName('description').setDescription('Nouvelle description').setMaxLength(1000))
      .addStringOption(o => o.setName('nouveau_nom').setDescription('Nouveau nom').setMaxLength(80))
      .addBooleanOption(o => o.setName('enlever_photo').setDescription('Supprimer la photo de l\'endroit'))
      .addStringOption(o => o.setName('emoji').setDescription('Nouvel emoji du lieu, ex : 🚗').setMaxLength(60)))
    .addSubcommand(sc => sc.setName('supprimer').setDescription('Supprime un lieu').addStringOption(nameOption))
    .addSubcommand(sc => sc.setName('voir').setDescription('Affiche un lieu (visible par toi seul)').addStringOption(nameOption))
    .addSubcommand(sc => sc.setName('panneau').setDescription('Poste le message des positions (avec le menu) dans un salon')
      .addChannelOption(o => o.setName('salon').setDescription('Salon').addChannelTypes(...TEXT_CHANNELS))
      .addStringOption(o => o.setName('id').setDescription('…ou l\'identifiant du salon')))
    .addSubcommand(sc => sc.setName('carte').setDescription('Change la carte de fond (vide = carte GTA par défaut)')
      .addAttachmentOption(o => o.setName('image').setDescription('Image de la carte (vide = carte GTA par défaut)'))),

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
    const emojiText = interaction.options.getString('emoji');
    const emoji = emojiText ? parseEmoji(emojiText) : null;
    if (emojiText && !emoji) {
      return interaction.reply({ content: `❌ **${emojiText}** n'est pas un emoji. Mets un seul emoji, ex : 🚗 🚤 📦 🧪 (ou un emoji du serveur).`, ...EPHEMERAL });
    }

    if (sub === 'panneau') {
      const channel = await resolvePostChannel(interaction);
      if (!channel) return;
      await interaction.deferReply(EPHEMERAL);
      await postPanel(channel);
      return interaction.editReply(`🗺️ Message des positions posté dans ${channel}. Il se met à jour tout seul quand tu ajoutes / modifies un lieu.`);
    }

    if (sub === 'grille') {
      await interaction.deferReply(EPHEMERAL);
      const png = await renderMap(gid, { grid: true });
      return interaction.editReply({
        content: '🗺️ Repère la **case** du lieu (lettre en haut + numéro à gauche), puis `/position placer nom:… case:F4`.',
        files: [new AttachmentBuilder(png, { name: 'grille.jpg' })],
      });
    }

    // Case de la grille (ajouter / placer)
    const cellText = interaction.options.getString('case');
    const spot = cellText ? parseCell(cellText) : null;
    if (cellText && !spot) {
      return interaction.reply({ content: `❌ Case invalide : **${cellText}**. Une lettre de A à T + un numéro de 1 à ${GRID_ROWS}, ex : \`F4\` (voir \`/position grille\`).`, ...EPHEMERAL });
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
    // Photo de l'endroit : compressée (les captures en jeu sont lourdes)
    let photo = null;
    const photoFile = interaction.options.getAttachment('photo');
    if (photoFile) {
      const raw = await downloadImage(photoFile);
      if (raw.error) return interaction.editReply(raw.error);
      photo = await prepareMap(raw.buffer).catch(() => null);
      if (!photo) return interaction.editReply('❌ Photo illisible, essaie en PNG ou JPG.');
    }

    let text;
    if (sub === 'carte') {
      const map = img ? await prepareMap(img.buffer).catch(() => null) : null;
      if (img && !map) return interaction.editReply('❌ Image illisible, essaie en PNG ou JPG.');
      setMap(gid, map?.buffer ?? null, map?.ext);
      text = `${img ? '🗺️ Nouvelle carte de fond.' : '🗺️ Carte GTA par défaut remise.'}\n⚠️ Les points ne sont plus au bon endroit sur cette carte : regarde \`/position grille\` et replace-les avec \`/position placer\`.`;
    } else if (sub === 'ajouter') {
      if (findPosition(gid, name)) return interaction.editReply(`❌ **${name}** existe déjà : utilise \`/position modifier\`.`);
      addPosition(gid, name, description, img.buffer, img.ext, spot, photo, emoji);
      text = `${emoji ?? '📍'} **${name}** ajouté${spot ? ` (case **${cellText.toUpperCase().replace(/\s|-/g, '')}**)` : ' — pas encore sur la carte : `/position placer`'}.`;
    } else {
      const p = findPosition(gid, name);
      if (!p) return interaction.editReply(`❌ Aucun lieu **${name}**.`);
      if (sub === 'supprimer') {
        deletePosition(gid, p.id);
        text = `🗑️ **${p.name}** supprimé.`;
      } else if (sub === 'placer') {
        updatePosition(gid, p.id, { x: spot?.x ?? null, y: spot?.y ?? null });
        text = spot ? `📍 **${p.name}** placé sur la carte (case **${cellOf(spot)}**).` : `📍 **${p.name}** enlevé de la carte.`;
      } else {
        const newName = interaction.options.getString('nouveau_nom')?.trim();
        if (newName && newName.toLowerCase() !== p.name.toLowerCase() && findPosition(gid, newName)) {
          return interaction.editReply(`❌ **${newName}** existe déjà.`);
        }
        updatePosition(gid, p.id, {
          ...(newName ? { name: newName } : {}),
          ...(description != null ? { description } : {}),
          ...(img ? { image: img.buffer, image_ext: img.ext } : {}),
          ...(photo ? { photo: photo.buffer, photo_ext: photo.ext } : {}),
          ...(interaction.options.getBoolean('enlever_photo') ? { photo: null, photo_ext: null } : {}),
          ...(spot ? { x: spot.x, y: spot.y } : {}),
          ...(emoji ? { emoji } : {}),
        });
        text = `✏️ **${newName || p.name}** modifié.`;
      }
    }

    const updated = await refreshPanels(interaction.client, interaction.guild);
    logAction(interaction.client, gid, interaction.user, `positions : ${text.replace(/^\S+ /, '')}`, 0xe74c3c).catch(() => {});
    return interaction.editReply(`${text}${updated ? `\n-# 📌 ${updated} message(s) des positions mis à jour.` : '\n-# Poste le message avec `/position panneau`.'}`);
  },
};
