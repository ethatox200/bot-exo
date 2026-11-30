import { SlashCommandBuilder, ChannelType, PermissionFlagsBits as P, AttachmentBuilder } from 'discord.js';
import { getSettings, setSetting } from '../db.js';
import { buildPanel, getTicket, closeTicket, renameTicket, claimClose, rolesFor, categoryFor, TICKET_TYPES, PANELS, trackRecruitmentPanel } from '../tickets.js';
import { EPHEMERAL, resolvePostChannel } from '../utils.js';
import { TEXT_CHANNELS } from './tableau.js';

async function fetchById(interaction, id, types) {
  if (!id) return null;
  const ch = await interaction.client.channels.fetch(id.replace(/\D/g, '')).catch(() => null);
  return ch && ch.guildId === interaction.guildId && types.includes(ch.type) ? ch : null;
}

/** Catégorie via l'option `categorie` ou `categorie_id`, avec vérification des permissions du bot. */
async function resolveCategory(interaction) {
  const raw = interaction.options.getString('categorie_id');
  const category = interaction.options.getChannel('categorie') ?? await fetchById(interaction, raw, [ChannelType.GuildCategory]);
  if (raw && !category) return { error: '❌ Catégorie introuvable avec cet identifiant (le bot doit pouvoir la voir).' };
  if (!category) return {};
  const perms = category.permissionsFor(interaction.guild.members.me);
  if (!perms?.has([P.ViewChannel, P.ManageChannels, P.ManageRoles])) {
    return { error: `⚠️ Le bot ne peut pas créer de salons dans **${category.name}**.\nDonne au rôle **MBC** sur cette catégorie : **Voir les salons**, **Gérer les salons** et **Gérer les permissions**.` };
  }
  return { category };
}

function describe(t, guildId) {
  const all = t.allRoles ?? [];
  const perType = Object.entries(TICKET_TYPES).map(([key, d]) => {
    const roles = rolesFor(guildId, key).filter(r => !all.includes(r));
    const own = t.roles?.[key]?.length;
    return `  ${d.emoji} ${d.label} : ${roles.length ? roles.map(r => `<@&${r}>`).join(' ') + (own ? '' : ' *(défaut)*') : '*(seulement les rôles « accès à tout »)*'}`;
  });
  const perCategory = Object.entries(TICKET_TYPES).map(([key, d]) => {
    const cat = categoryFor(guildId, key);
    return `  ${d.emoji} ${d.label} → ${cat ? `<#${cat}>` : '❌ aucune'}${cat && !t.categories?.[key] ? ' *(défaut)*' : ''}`;
  });
  const ready = Object.keys(TICKET_TYPES).every(k => categoryFor(guildId, k) && rolesFor(guildId, k).length);
  return [
    '🎫 **Configuration des tickets**',
    `• 👑 Accès à tous les tickets : ${all.length ? all.map(r => `<@&${r}>`).join(' ') : '*aucun*'}`,
    `• Rôle staff par défaut : ${t.staffRole ? `<@&${t.staffRole}>` : '*aucun*'}`,
    '• Rôles par type :',
    ...perType,
    `• Catégorie par défaut : ${t.categoryId ? `<#${t.categoryId}>` : '*aucune*'}`,
    '• Catégorie par type :',
    ...perCategory,
    `• Salon des transcripts : ${t.logChannelId ? `<#${t.logChannelId}>` : '⚠️ aucun (pas de transcript)'}`,
    ready ? '\n✅ Prêt ! Poste le panneau avec `/ticket panneau`.' : '\n⚠️ Il manque une catégorie ou des rôles (`/ticket categorie`, `/ticket roles`).',
  ].join('\n');
}

export default {
  data: new SlashCommandBuilder()
    .setName('ticket')
    .setDescription('Système de tickets')
    .addSubcommand(sc => sc
      .setName('config')
      .setDescription('Configure les tickets (rôle staff, catégorie par défaut, salon des transcripts)')
      .addRoleOption(o => o.setName('staff').setDescription('Rôle staff par défaut (types sans rôle spécifique)'))
      .addChannelOption(o => o.setName('categorie').setDescription('Catégorie par défaut des tickets').addChannelTypes(ChannelType.GuildCategory))
      .addStringOption(o => o.setName('categorie_id').setDescription('…ou l\'identifiant de la catégorie'))
      .addChannelOption(o => o.setName('logs').setDescription('Salon où envoyer les transcripts').addChannelTypes(...TEXT_CHANNELS))
      .addStringOption(o => o.setName('logs_id').setDescription('…ou l\'identifiant du salon des transcripts')))
    .addSubcommand(sc => sc
      .setName('categorie')
      .setDescription('Choisit la catégorie où créer un type de ticket')
      .addStringOption(o => o.setName('type').setDescription('Type de ticket').setRequired(true)
        .addChoices(...Object.entries(TICKET_TYPES).map(([value, d]) => ({ name: `${d.emoji} ${d.label}`, value }))))
      .addChannelOption(o => o.setName('categorie').setDescription('Catégorie').addChannelTypes(ChannelType.GuildCategory))
      .addStringOption(o => o.setName('categorie_id').setDescription('…ou l\'identifiant de la catégorie')))
    .addSubcommand(sc => sc
      .setName('roles')
      .setDescription('Choisit les rôles qui voient et gèrent un type de ticket')
      .addStringOption(o => o.setName('type').setDescription('Type de ticket').setRequired(true)
        .addChoices(...Object.entries(TICKET_TYPES).map(([value, d]) => ({ name: `${d.emoji} ${d.label}`, value }))))
      .addRoleOption(o => o.setName('role').setDescription('Rôle 1').setRequired(true))
      .addRoleOption(o => o.setName('role2').setDescription('Rôle 2 (optionnel)'))
      .addRoleOption(o => o.setName('role3').setDescription('Rôle 3 (optionnel)')))
    .addSubcommand(sc => sc
      .setName('recrutement-roles')
      .setDescription('Rôles donnés / retirés quand une candidature est acceptée')
      .addRoleOption(o => o.setName('donner').setDescription('Rôle donné (ex : Membre)').setRequired(true))
      .addRoleOption(o => o.setName('donner2').setDescription('2e rôle donné (optionnel)'))
      .addRoleOption(o => o.setName('retirer').setDescription('Rôle retiré (ex : Candidat / Visiteur)'))
      .addRoleOption(o => o.setName('retirer2').setDescription('2e rôle retiré (optionnel)')))
    .addSubcommand(sc => sc
      .setName('mentions')
      .setDescription("Rôles MENTIONNÉS à l'ouverture d'un ticket (les autres gardent l'accès sans être pingés)")
      .addRoleOption(o => o.setName('role').setDescription('Rôle 1 (vide = mentionner tous les rôles du ticket)'))
      .addRoleOption(o => o.setName('role2').setDescription('Rôle 2'))
      .addRoleOption(o => o.setName('role3').setDescription('Rôle 3')))
    .addSubcommand(sc => sc
      .setName('roles-tous')
      .setDescription('Rôles qui ont accès à TOUS les tickets (ex : Lead, Co-Lead)')
      .addRoleOption(o => o.setName('role').setDescription('Rôle 1').setRequired(true))
      .addRoleOption(o => o.setName('role2').setDescription('Rôle 2 (optionnel)'))
      .addRoleOption(o => o.setName('role3').setDescription('Rôle 3 (optionnel)')))
    .addSubcommand(sc => sc
      .setName('panneau')
      .setDescription('Poste le panneau avec les boutons pour ouvrir un ticket')
      .addStringOption(o => o.setName('panneau').setDescription('Quel panneau poster').setRequired(true)
        .addChoices(...Object.entries(PANELS).map(([value, p]) => ({ name: p.label, value }))))
      .addChannelOption(o => o.setName('salon').setDescription('Salon du panneau').addChannelTypes(...TEXT_CHANNELS))
      .addStringOption(o => o.setName('id').setDescription('…ou l\'identifiant du salon'))
      .addAttachmentOption(o => o.setName('banniere').setDescription('Image affichée en grand dans le panneau (optionnel)')))
    .addSubcommand(sc => sc
      .setName('ajouter')
      .setDescription('Ajoute un membre dans ce ticket')
      .addUserOption(o => o.setName('membre').setDescription('Membre à ajouter').setRequired(true)))
    .addSubcommand(sc => sc
      .setName('retirer')
      .setDescription('Retire un membre de ce ticket')
      .addUserOption(o => o.setName('membre').setDescription('Membre à retirer').setRequired(true)))
    .addSubcommand(sc => sc.setName('renommer').setDescription('Renomme ce ticket (le numéro est gardé)')
      .addStringOption(o => o.setName('nom').setDescription('Nouveau nom, ex : jude-accepte').setRequired(true).setMaxLength(80)))
    .addSubcommand(sc => sc.setName('fermer').setDescription('Ferme ce ticket (transcript + suppression)')),

  async execute(interaction) {
    const gid = interaction.guildId;
    const sub = interaction.options.getSubcommand();

    if (sub === 'config') {
      const t = { ...getSettings(gid).tickets };
      const role = interaction.options.getRole('staff');
      if (role) t.staffRole = role.id;

      const { category, error } = await resolveCategory(interaction);
      if (error) return interaction.reply({ content: error, ...EPHEMERAL });
      if (category) t.categoryId = category.id;

      const logsRaw = interaction.options.getString('logs_id');
      const logs = interaction.options.getChannel('logs') ?? await fetchById(interaction, logsRaw, TEXT_CHANNELS);
      if (logsRaw && !logs) return interaction.reply({ content: '❌ Salon des transcripts introuvable avec cet identifiant.', ...EPHEMERAL });
      if (logs) {
        const perms = logs.permissionsFor(interaction.guild.members.me);
        if (!perms?.has([P.ViewChannel, P.SendMessages, P.EmbedLinks, P.AttachFiles])) {
          return interaction.reply({
            content: `⚠️ Le bot ne peut pas écrire dans ${logs}. Donne au rôle **MBC** : **Voir le salon**, **Envoyer des messages**, **Intégrer des liens**, **Joindre des fichiers**.`,
            ...EPHEMERAL,
          });
        }
        t.logChannelId = logs.id;
      }

      setSetting(gid, 'tickets', t);
      return interaction.reply({ content: describe(t, gid), ...EPHEMERAL });
    }

    if (sub === 'categorie') {
      const { category, error } = await resolveCategory(interaction);
      if (error) return interaction.reply({ content: error, ...EPHEMERAL });
      if (!category) return interaction.reply({ content: '❌ Choisis une `categorie` ou donne son `categorie_id`.', ...EPHEMERAL });
      const t = { ...getSettings(gid).tickets };
      t.categories = { ...t.categories, [interaction.options.getString('type')]: category.id };
      setSetting(gid, 'tickets', t);
      return interaction.reply({ content: describe(t, gid), ...EPHEMERAL });
    }

    if (sub === 'roles') {
      const t = { ...getSettings(gid).tickets };
      const type = interaction.options.getString('type');
      const ids = ['role', 'role2', 'role3'].map(n => interaction.options.getRole(n)?.id).filter(Boolean);
      t.roles = { ...t.roles, [type]: [...new Set(ids)] };
      setSetting(gid, 'tickets', t);
      return interaction.reply({ content: describe(t, gid), ...EPHEMERAL });
    }

    if (sub === 'recrutement-roles') {
      const ids = (names) => [...new Set(names.map(n => interaction.options.getRole(n)).filter(Boolean).map(r => r.id))];
      const give = ids(['donner', 'donner2']);
      const remove = ids(['retirer', 'retirer2']);
      setSetting(gid, 'recruit_roles', { give, remove });
      // Le bot ne peut donner que des rôles situés SOUS son propre rôle
      const top = interaction.guild.members.me.roles.highest.position;
      const tooHigh = [...give, ...remove].filter(id => interaction.guild.roles.cache.get(id)?.position >= top);
      return interaction.reply({
        content: [
          '✅ **Candidature acceptée** →',
          `• Rôles donnés : ${give.map(r => `<@&${r}>`).join(' ')}`,
          `• Rôles retirés : ${remove.length ? remove.map(r => `<@&${r}>`).join(' ') : '*aucun*'}`,
          tooHigh.length ? `\n⚠️ ${tooHigh.map(r => `<@&${r}>`).join(' ')} est au-dessus du rôle du bot : monte le rôle **MBC** au-dessus dans Paramètres → Rôles.` : '',
        ].join('\n'),
        ...EPHEMERAL,
      });
    }

    if (sub === 'mentions') {
      const t = { ...getSettings(gid).tickets };
      t.pingRoles = [...new Set(['role', 'role2', 'role3'].map(n => interaction.options.getRole(n)).filter(Boolean).map(r => r.id))];
      setSetting(gid, 'tickets', t);
      return interaction.reply({
        content: t.pingRoles.length
          ? `🔔 À l'ouverture d'un ticket, seuls ${t.pingRoles.map(r => `<@&${r}>`).join(' ')} sont mentionnés. Les autres rôles gardent l'accès.`
          : "🔔 Tous les rôles du ticket seront mentionnés à l'ouverture.",
        allowedMentions: { parse: [] },
        ...EPHEMERAL,
      });
    }

    if (sub === 'roles-tous') {
      const t = { ...getSettings(gid).tickets };
      t.allRoles = [...new Set(['role', 'role2', 'role3'].map(n => interaction.options.getRole(n)?.id).filter(Boolean))];
      setSetting(gid, 'tickets', t);
      return interaction.reply({ content: describe(t, gid), ...EPHEMERAL });
    }

    if (sub === 'panneau') {
      const t = getSettings(gid).tickets;
      const panel = interaction.options.getString('panneau');
      const missing = PANELS[panel].types.filter(k => !categoryFor(gid, k));
      if (missing.length) {
        return interaction.reply({
          content: `❌ Aucune catégorie pour : ${missing.map(k => TICKET_TYPES[k].label).join(', ')}. Utilise \`/ticket categorie\`.\n\n${describe(t, gid)}`,
          ...EPHEMERAL,
        });
      }
      const channel = await resolvePostChannel(interaction);
      if (!channel) return;
      // La bannière est ré-uploadée avec le message (les liens des fichiers de commande expirent)
      const img = interaction.options.getAttachment('banniere');
      if (img && !img.contentType?.startsWith('image/')) return interaction.reply({ content: '❌ La bannière doit être une image.', ...EPHEMERAL });
      await interaction.deferReply(EPHEMERAL); // téléchargement + envoi de l'image : peut dépasser 3 s
      let banner = null;
      if (img) {
        const buf = Buffer.from(await (await fetch(img.url)).arrayBuffer());
        banner = new AttachmentBuilder(buf, { name: `banniere.${img.name.split('.').pop() || 'png'}` });
      }
      const payload = buildPanel(panel, interaction.guild, { banner });
      if (banner && panel !== 'recrutement') {
        payload.embeds[0].setImage(`attachment://${banner.name}`);
        payload.files = [banner];
      }
      const posted = await channel.send(payload);
      if (panel === 'recrutement') trackRecruitmentPanel(gid, posted);
      return interaction.editReply(`✅ Panneau **${PANELS[panel].label}** posté dans ${channel}.`);
    }

    // Commandes à utiliser DANS un ticket
    const ticket = getTicket(interaction.channel ?? interaction.channelId);
    if (!ticket) return interaction.reply({ content: '❌ Cette commande s\'utilise dans un salon de ticket.', ...EPHEMERAL });

    if (sub === 'renommer') return renameTicket(interaction, interaction.options.getString('nom'));

    if (sub === 'fermer') {
      if (!claimClose(ticket.channel_id)) return interaction.reply({ content: '❌ Ce ticket est déjà en cours de fermeture.', ...EPHEMERAL });
      await interaction.reply({ content: '🔒 Fermeture en cours…', ...EPHEMERAL });
      return closeTicket(interaction.channel, ticket, interaction.user);
    }

    const user = interaction.options.getUser('membre');
    if (sub === 'ajouter') {
      await interaction.channel.permissionOverwrites.edit(user.id, {
        ViewChannel: true, SendMessages: true, ReadMessageHistory: true, AttachFiles: true, EmbedLinks: true,
      });
      return interaction.reply({ content: `➕ <@${user.id}> a été ajouté au ticket.`, allowedMentions: { users: [user.id] } });
    }
    if (sub === 'retirer') {
      if (user.id === ticket.opener_id) return interaction.reply({ content: '❌ Tu ne peux pas retirer la personne qui a ouvert le ticket.', ...EPHEMERAL });
      await interaction.channel.permissionOverwrites.delete(user.id);
      return interaction.reply({ content: `➖ <@${user.id}> a été retiré du ticket.`, allowedMentions: { parse: [] } });
    }
  },
};
