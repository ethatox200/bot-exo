import { SlashCommandBuilder, EmbedBuilder } from 'discord.js';
import { getSettings, setSetting } from '../db.js';
import { EPHEMERAL, resolvePostChannel } from '../utils.js';
import { TEXT_CHANNELS } from './tableau.js';

/** Embed de bienvenue pour un nouveau membre. */
export function buildWelcome(member) {
  const s = getSettings(member.guild.id);
  const recruitChannel = s.recruit_panels?.[0]?.channelId;
  const icon = member.guild.iconURL({ size: 256 });
  const embed = new EmbedBuilder()
    .setColor(0xc9a227)
    .setAuthor({ name: member.guild.name, iconURL: icon ?? undefined })
    .setTitle('♛ Bienvenue dans la ville ♛')
    .setThumbnail(member.user.displayAvatarURL({ size: 256 }))
    .setDescription([
      `Salut <@${member.id}>, bienvenue sur **${member.guild.name}** !`,
      '',
      s.welcome?.text ?? '> *Ici, la loyauté se prouve. Le respect se gagne.*',
      '',
      recruitChannel ? `📋 Tu veux nous rejoindre ? Passe par <#${recruitChannel}>.` : null,
    ].filter(x => x !== null).join('\n'))
    .setFooter({ text: `Tu es le ${member.guild.memberCount}ᵉ membre` })
    .setTimestamp();
  if (s.welcome?.image) embed.setImage(s.welcome.image);
  return { content: `<@${member.id}>`, embeds: [embed], allowedMentions: { users: [member.id] } };
}

/** Appelé à chaque arrivée. */
export async function sendWelcome(member) {
  const w = getSettings(member.guild.id).welcome;
  if (!w?.channelId) return;
  const channel = await member.client.channels.fetch(w.channelId).catch(() => null);
  await channel?.send(buildWelcome(member)).catch(err => console.error('Bienvenue :', err.message));
}

export default {
  data: new SlashCommandBuilder()
    .setName('bienvenue')
    .setDescription('Message de bienvenue des nouveaux membres')
    .addSubcommand(sc => sc.setName('salon').setDescription('Active la bienvenue dans un salon')
      .addChannelOption(o => o.setName('salon').setDescription('Salon').addChannelTypes(...TEXT_CHANNELS))
      .addStringOption(o => o.setName('id').setDescription('…ou l\'identifiant du salon')))
    .addSubcommand(sc => sc.setName('texte').setDescription('Change la phrase d\'accueil')
      .addStringOption(o => o.setName('texte').setDescription('Ta phrase (vide = phrase par défaut)').setMaxLength(500)))
    .addSubcommand(sc => sc.setName('image').setDescription('Image affichée en grand (lien d\'image, vide = aucune)')
      .addStringOption(o => o.setName('lien').setDescription('Lien https://… d\'une image')))
    .addSubcommand(sc => sc.setName('test').setDescription('Affiche un aperçu avec toi comme nouveau membre'))
    .addSubcommand(sc => sc.setName('desactiver').setDescription('Désactive le message de bienvenue')),

  async execute(interaction) {
    const gid = interaction.guildId;
    const sub = interaction.options.getSubcommand();
    const w = { ...(getSettings(gid).welcome ?? {}) };

    if (sub === 'test') return interaction.reply({ ...buildWelcome(interaction.member), allowedMentions: { parse: [] }, ...EPHEMERAL });
    if (sub === 'desactiver') {
      setSetting(gid, 'welcome', { ...w, channelId: null });
      return interaction.reply({ content: '🔕 Message de bienvenue désactivé.', ...EPHEMERAL });
    }
    if (sub === 'salon') {
      const channel = await resolvePostChannel(interaction);
      if (!channel) return;
      w.channelId = channel.id;
    }
    if (sub === 'texte') w.text = interaction.options.getString('texte') || null;
    if (sub === 'image') {
      const url = interaction.options.getString('lien');
      if (url && !/^https?:\/\/\S+$/i.test(url)) return interaction.reply({ content: '❌ Lien invalide.', ...EPHEMERAL });
      w.image = url || null;
    }
    setSetting(gid, 'welcome', w);
    return interaction.reply({
      content: `✅ Bienvenue ${w.channelId ? `activée dans <#${w.channelId}>` : 'pas encore activée (`/bienvenue salon`)'}. Aperçu :`,
      embeds: buildWelcome(interaction.member).embeds,
      ...EPHEMERAL,
    });
  },
};
