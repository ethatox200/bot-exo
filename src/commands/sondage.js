import { SlashCommandBuilder, PermissionFlagsBits as P } from 'discord.js';
import { EPHEMERAL, resolvePostChannel } from '../utils.js';
import { TEXT_CHANNELS } from './tableau.js';

const DURATIONS = [
  { name: '1 heure', value: 1 },
  { name: '6 heures', value: 6 },
  { name: '12 heures', value: 12 },
  { name: '24 heures', value: 24 },
  { name: '3 jours', value: 72 },
  { name: '7 jours', value: 168 },
  { name: '14 jours', value: 336 },
];

/** "🔫 Braquage" -> { emoji: "🔫", text: "Braquage" } (emoji en tête facultatif) */
function parseChoice(raw) {
  const m = raw.trim().match(/^(\p{Extended_Pictographic}(?:️|‍\p{Extended_Pictographic})*|<a?:\w+:\d+>)\s*(.+)$/u);
  if (!m) return { text: raw.trim().slice(0, 55) }; // Discord : 55 caractères max par réponse
  const custom = m[1].match(/^<a?:(\w+):(\d+)>$/);
  return { text: m[2].slice(0, 55), emoji: custom ? { id: custom[2] } : m[1] };
}

const builder = new SlashCommandBuilder()
  .setName('sondage')
  .setDescription('Sondages')
  .addSubcommand(sc => {
    sc.setName('creer').setDescription('Crée un sondage (résultats en direct)')
      .addStringOption(o => o.setName('question').setDescription('La question').setRequired(true).setMaxLength(300))
      .addStringOption(o => o.setName('choix1').setDescription('Choix 1 (un emoji au début est possible : 🔫 Braquage)').setRequired(true).setMaxLength(60))
      .addStringOption(o => o.setName('choix2').setDescription('Choix 2').setRequired(true).setMaxLength(60));
    for (let i = 3; i <= 10; i++) sc.addStringOption(o => o.setName(`choix${i}`).setDescription(`Choix ${i} (optionnel)`).setMaxLength(60));
    return sc
      .addIntegerOption(o => o.setName('duree').setDescription('Durée du sondage (défaut : 24 h)').addChoices(...DURATIONS))
      .addBooleanOption(o => o.setName('multiple').setDescription('Autoriser plusieurs réponses (défaut : non)'))
      .addRoleOption(o => o.setName('mention').setDescription('Rôle à mentionner (ex : @everyone)'))
      .addChannelOption(o => o.setName('salon').setDescription('Salon (défaut : ici)').addChannelTypes(...TEXT_CHANNELS))
      .addStringOption(o => o.setName('id').setDescription('…ou l\'identifiant du salon'));
  })
  .addSubcommand(sc => sc
    .setName('terminer')
    .setDescription('Termine un sondage avant la fin (clic droit sur le sondage → Copier l\'identifiant)')
    .addStringOption(o => o.setName('message_id').setDescription('ID du message du sondage').setRequired(true))
    .addChannelOption(o => o.setName('salon').setDescription('Salon du sondage (défaut : ici)').addChannelTypes(...TEXT_CHANNELS)));

export default {
  data: builder,

  async execute(interaction) {
    const sub = interaction.options.getSubcommand();

    if (sub === 'terminer') {
      const channel = interaction.options.getChannel('salon') ?? interaction.channel;
      const message = await channel.messages.fetch(interaction.options.getString('message_id').replace(/\D/g, '')).catch(() => null);
      if (!message?.poll) return interaction.reply({ content: '❌ Sondage introuvable dans ce salon.', ...EPHEMERAL });
      if (message.author.id !== interaction.client.user.id) return interaction.reply({ content: '❌ Je ne peux terminer que mes propres sondages.', ...EPHEMERAL });
      if (message.poll.resultsFinalized) return interaction.reply({ content: 'Ce sondage est déjà terminé.', ...EPHEMERAL });
      await message.poll.end();
      return interaction.reply({ content: `✅ Sondage terminé : ${message.url}`, ...EPHEMERAL });
    }

    // Salon : celui choisi, sinon le salon actuel
    const target = interaction.options.getChannel('salon') || interaction.options.getString('id')
      ? await resolvePostChannel(interaction)
      : interaction.channel;
    if (!target) return;
    if (!target.permissionsFor(interaction.guild.members.me)?.has([P.ViewChannel, P.SendMessages, P.SendPolls])) {
      return interaction.reply({ content: `❌ Le bot ne peut pas poster de sondage dans ${target} (permissions **Envoyer des messages** + **Créer des sondages**).`, ...EPHEMERAL });
    }

    const answers = [];
    for (let i = 1; i <= 10; i++) {
      const raw = interaction.options.getString(`choix${i}`);
      if (raw?.trim()) answers.push(parseChoice(raw));
    }
    const role = interaction.options.getRole('mention');
    const mention = role ? (role.id === interaction.guildId ? '@everyone' : `<@&${role.id}>`) : undefined;

    const message = await target.send({
      content: mention,
      allowedMentions: role ? (role.id === interaction.guildId ? { parse: ['everyone'] } : { roles: [role.id] }) : { parse: [] },
      poll: {
        question: { text: interaction.options.getString('question') },
        answers,
        duration: interaction.options.getInteger('duree') ?? 24,
        allowMultiselect: interaction.options.getBoolean('multiple') ?? false,
      },
    });
    return interaction.reply({ content: `📊 Sondage publié : ${message.url}\n-# Pour le terminer avant la fin : \`/sondage terminer message_id:${message.id}\``, ...EPHEMERAL });
  },
};
