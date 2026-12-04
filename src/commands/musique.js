import { SlashCommandBuilder } from 'discord.js';
import {
  enqueue, fmtDuration, getQueue, nowPlaying, removeAt, resolveTrack, sameVoice,
  setVolume, shuffle, skip, stopMusic, toggleLoop, togglePause,
} from '../music.js';
import { EPHEMERAL } from '../utils.js';

const notHere = { content: '🎧 Rejoins **le même salon vocal** que le bot pour le contrôler.', ...EPHEMERAL };
const nothing = { content: '🔇 Aucune musique en cours.', ...EPHEMERAL };

export default {
  data: new SlashCommandBuilder()
    .setName('musique')
    .setDescription('🎵 Écouter de la musique dans ton salon vocal')
    .addSubcommand(sc => sc.setName('jouer').setDescription('Joue un morceau (recherche ou lien YouTube / SoundCloud / Spotify)')
      .addStringOption(o => o.setName('recherche').setDescription('Titre, artiste ou lien').setRequired(true).setMaxLength(300)))
    .addSubcommand(sc => sc.setName('passer').setDescription('Passe au morceau suivant'))
    .addSubcommand(sc => sc.setName('pause').setDescription('Met en pause / reprend'))
    .addSubcommand(sc => sc.setName('stop').setDescription('Arrête la musique et vide la file'))
    .addSubcommand(sc => sc.setName('file').setDescription('Affiche le morceau en cours et la file d\'attente'))
    .addSubcommand(sc => sc.setName('volume').setDescription('Change le volume')
      .addIntegerOption(o => o.setName('pourcent').setDescription('1 à 150 (défaut 60)').setRequired(true).setMinValue(1).setMaxValue(150)))
    .addSubcommand(sc => sc.setName('boucle').setDescription('Répète le morceau en cours (on / off)'))
    .addSubcommand(sc => sc.setName('melanger').setDescription('Mélange la file d\'attente'))
    .addSubcommand(sc => sc.setName('retirer').setDescription('Retire un morceau de la file')
      .addIntegerOption(o => o.setName('numero').setDescription('Numéro dans la file (voir /musique file)').setRequired(true).setMinValue(1))),

  async execute(interaction) {
    const gid = interaction.guildId;
    const sub = interaction.options.getSubcommand();
    const member = interaction.member;

    if (sub === 'jouer') {
      if (!member.voice?.channelId) return interaction.reply({ content: '🎧 Rejoins d\'abord un **salon vocal**.', ...EPHEMERAL });
      if (!sameVoice(member)) return interaction.reply({ content: '🎧 Le bot joue déjà dans un autre salon vocal : rejoins-le.', ...EPHEMERAL });
      await interaction.deferReply();
      let track;
      try {
        track = await resolveTrack(interaction.options.getString('recherche'), interaction.user.id);
      } catch (err) {
        return interaction.editReply(`❌ Rien trouvé : ${err.message}`);
      }
      try {
        const { position } = await enqueue(member, interaction.channel, track);
        return interaction.editReply(position === 0
          ? `▶️ Lecture de **${track.title}** · ${fmtDuration(track.duration)}`
          : `➕ **${track.title}** ajouté à la file (position **${position}**) · ${fmtDuration(track.duration)}`);
      } catch (err) {
        return interaction.editReply(`❌ ${err.message}`);
      }
    }

    const q = getQueue(gid);
    if (sub === 'file') return interaction.reply({ ...(q ? nowPlaying(q) : nothing), ...EPHEMERAL, components: [] });
    if (!q) return interaction.reply(nothing);
    if (!sameVoice(member)) return interaction.reply(notHere);

    if (sub === 'passer') {
      const t = skip(gid);
      return interaction.reply(t ? `⏭️ **${t.title}** passé.` : nothing);
    }
    if (sub === 'pause') {
      const paused = togglePause(gid);
      return interaction.reply(paused === null ? nothing : paused ? '⏸️ Pause.' : '▶️ Reprise.');
    }
    if (sub === 'stop') {
      stopMusic(gid);
      return interaction.reply('⏹️ Musique arrêtée, à plus 👋');
    }
    if (sub === 'volume') {
      const v = interaction.options.getInteger('pourcent');
      setVolume(gid, v);
      return interaction.reply(`🔊 Volume : **${v} %**`);
    }
    if (sub === 'boucle') {
      const loop = toggleLoop(gid);
      return interaction.reply(loop === null ? nothing : loop ? '🔁 Boucle **activée** sur le morceau en cours.' : '➡️ Boucle **désactivée**.');
    }
    if (sub === 'melanger') {
      return interaction.reply(shuffle(gid) ? '🔀 File mélangée.' : { content: 'Il faut au moins 2 morceaux dans la file.', ...EPHEMERAL });
    }
    if (sub === 'retirer') {
      const t = removeAt(gid, interaction.options.getInteger('numero'));
      return interaction.reply(t ? `🗑️ **${t.title}** retiré de la file.` : { content: '❌ Numéro introuvable (voir `/musique file`).', ...EPHEMERAL });
    }
  },
};

/** Boutons du panneau « En cours » (ouverts à ceux qui sont dans le vocal du bot). */
export async function handleMusicButton(interaction) {
  const gid = interaction.guildId;
  const action = interaction.customId.split(':')[1];
  if (!getQueue(gid)) return interaction.reply(nothing);
  if (!sameVoice(interaction.member)) return interaction.reply(notHere);
  if (action === 'pause') togglePause(gid);
  if (action === 'skip') skip(gid);
  if (action === 'loop') toggleLoop(gid);
  if (action === 'stop') stopMusic(gid);
  return interaction.deferUpdate().catch(() => {}); // le panneau se met à jour tout seul
}
