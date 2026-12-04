import { spawn } from 'node:child_process';
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } from 'discord.js';
import {
  AudioPlayerStatus, NoSubscriberBehavior, StreamType, VoiceConnectionStatus,
  createAudioPlayer, createAudioResource, entersState, joinVoiceChannel,
} from '@discordjs/voice';

/**
 * 🎵 Musique dans les salons vocaux.
 * Recherche / lecture avec yt-dlp (YouTube, SoundCloud, liens directs…) et ffmpeg (installés dans l'image Docker).
 * Un lien Spotify est converti en recherche (titre + artiste), car Spotify ne se lit pas directement.
 */

const YTDLP = process.env.YTDLP_PATH || 'yt-dlp';
const MAX_QUEUE = 100;
const IDLE_LEAVE_MS = 3 * 60_000; // file vide ou salon vide pendant 3 min → le bot quitte

const queues = new Map(); // guildId -> état

/** Lance yt-dlp et renvoie sa sortie JSON. */
function ytdlpJson(args, timeoutMs = 25_000) {
  return new Promise((resolve, reject) => {
    const p = spawn(YTDLP, ['-J', '--no-warnings', '--no-playlist', ...args], { windowsHide: true });
    let out = '', err = '';
    const timer = setTimeout(() => { p.kill('SIGKILL'); reject(new Error('Recherche trop longue')); }, timeoutMs);
    p.stdout.on('data', d => { out += d; });
    p.stderr.on('data', d => { err += d; });
    p.on('error', e => { clearTimeout(timer); reject(new Error(e.code === 'ENOENT' ? 'yt-dlp n\'est pas installé sur le serveur' : e.message)); });
    p.on('close', code => {
      clearTimeout(timer);
      if (code !== 0) return reject(new Error(err.split('\n').find(l => l.includes('ERROR'))?.replace(/^ERROR:\s*/, '').slice(0, 200) || 'Introuvable'));
      try { resolve(JSON.parse(out)); } catch { reject(new Error('Réponse illisible')); }
    });
  });
}

const toTrack = (info, by) => ({
  title: info.title ?? 'Sans titre',
  url: info.webpage_url ?? info.original_url ?? info.url,
  duration: info.duration ?? null,
  thumbnail: info.thumbnail ?? info.thumbnails?.at(-1)?.url ?? null,
  author: info.uploader ?? info.channel ?? null,
  by,
});

/** Texte ou lien → morceau. YouTube d'abord, SoundCloud si YouTube refuse. */
export async function resolveTrack(query, by) {
  let q = query.trim();
  // Spotify : on récupère « titre — artiste » puis on cherche
  if (/open\.spotify\.com\/(intl-\w+\/)?track\//.test(q)) {
    const r = await fetch(`https://open.spotify.com/oembed?url=${encodeURIComponent(q)}`).catch(() => null);
    const title = r?.ok ? (await r.json()).title : null;
    if (!title) throw new Error('Lien Spotify illisible');
    q = title;
  }
  const isUrl = /^https?:\/\//i.test(q);
  const attempts = isUrl ? [q] : [`ytsearch1:${q}`, `scsearch1:${q}`];
  let lastErr;
  for (const a of attempts) {
    try {
      const info = await ytdlpJson([a]);
      const entry = info.entries ? info.entries[0] : info;
      if (entry) return toTrack(entry, by);
    } catch (e) { lastErr = e; }
  }
  throw lastErr ?? new Error('Aucun résultat');
}

export const fmtDuration = (s) => {
  if (!s && s !== 0) return 'direct';
  s = Math.round(s);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return `${h ? `${h}:${String(m).padStart(2, '0')}` : m}:${String(sec).padStart(2, '0')}`;
};

/** Flux audio du morceau (yt-dlp → ffmpeg via prism dans @discordjs/voice). */
function streamOf(track) {
  const p = spawn(YTDLP, ['-f', 'bestaudio/best', '-o', '-', '-q', '--no-warnings', '--no-playlist', track.url], { windowsHide: true });
  p.stderr.on('data', () => {});
  p.on('error', () => {});
  const resource = createAudioResource(p.stdout, { inputType: StreamType.Arbitrary, inlineVolume: true, metadata: track });
  resource.process = p;
  return resource;
}

export const getQueue = (guildId) => queues.get(guildId);

/** Panneau « En cours » avec les boutons. */
export function nowPlaying(q) {
  const t = q.current;
  const embed = new EmbedBuilder().setColor(0x1db954);
  if (!t) {
    embed.setTitle('🎵 Musique').setDescription('*Rien en cours.* Ajoute un morceau avec `/musique jouer`.');
  } else {
    embed.setTitle(`${q.paused ? '⏸️ En pause' : '🎶 En cours'}`)
      .setDescription(`**[${t.title}](${t.url})**${t.author ? `\n${t.author}` : ''}\n⏱️ ${fmtDuration(t.duration)} · demandé par <@${t.by}>`)
      .setFooter({ text: `🔊 Volume ${q.volume} %${q.loop ? ' · 🔁 en boucle' : ''} · ${q.tracks.length} dans la file` });
    if (t.thumbnail) embed.setThumbnail(t.thumbnail);
    if (q.tracks.length) {
      embed.addFields({ name: '⏭️ Ensuite', value: q.tracks.slice(0, 5).map((x, i) => `\`${i + 1}.\` ${x.title.slice(0, 70)} · ${fmtDuration(x.duration)}`).join('\n') + (q.tracks.length > 5 ? `\n*… et ${q.tracks.length - 5} autre(s)*` : '') });
    }
  }
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('music:pause').setEmoji(q.paused ? '▶️' : '⏸️').setStyle(ButtonStyle.Secondary).setDisabled(!t),
    new ButtonBuilder().setCustomId('music:skip').setEmoji('⏭️').setStyle(ButtonStyle.Secondary).setDisabled(!t),
    new ButtonBuilder().setCustomId('music:loop').setEmoji('🔁').setStyle(q.loop ? ButtonStyle.Success : ButtonStyle.Secondary).setDisabled(!t),
    new ButtonBuilder().setCustomId('music:stop').setEmoji('⏹️').setStyle(ButtonStyle.Danger),
  );
  return { embeds: [embed], components: [row] };
}

/** Met à jour (ou poste) le panneau dans le salon texte de la musique. */
async function refreshPanel(q) {
  const payload = nowPlaying(q);
  if (q.panel) {
    const ok = await q.panel.edit(payload).then(() => true).catch(() => false);
    if (ok) return;
  }
  q.panel = await q.textChannel?.send(payload).catch(() => null);
}

function destroy(guildId) {
  const q = queues.get(guildId);
  if (!q) return;
  queues.delete(guildId);
  clearTimeout(q.idleTimer);
  q.current = null;
  q.tracks = [];
  q.resource?.process?.kill('SIGKILL');
  q.player.stop(true);
  try { q.connection.destroy(); } catch { /* déjà détruite */ }
  q.panel?.edit(nowPlaying(q)).catch(() => {});
}
export const stopMusic = destroy;

async function playNext(guildId) {
  const q = queues.get(guildId);
  if (!q) return;
  q.resource?.process?.kill('SIGKILL');
  if (q.loop && q.current) q.tracks.unshift(q.current);
  q.current = q.tracks.shift() ?? null;
  q.paused = false;
  if (!q.current) {
    await refreshPanel(q);
    clearTimeout(q.idleTimer);
    q.idleTimer = setTimeout(() => destroy(guildId), IDLE_LEAVE_MS);
    return;
  }
  clearTimeout(q.idleTimer);
  try {
    q.resource = streamOf(q.current);
    q.resource.volume?.setVolume(q.volume / 100);
    q.player.play(q.resource);
  } catch (err) {
    console.error('Musique :', err.message);
    q.textChannel?.send(`⚠️ Impossible de lire **${q.current.title}** : ${err.message}`).catch(() => {});
    q.loop = false;
    return playNext(guildId);
  }
  await refreshPanel(q);
}

/** Rejoint le vocal du membre (ou réutilise la file existante). */
async function ensureQueue(member, textChannel) {
  let q = queues.get(member.guild.id);
  if (q) return q;
  const connection = joinVoiceChannel({
    channelId: member.voice.channelId,
    guildId: member.guild.id,
    adapterCreator: member.guild.voiceAdapterCreator,
    selfDeaf: true,
  });
  await entersState(connection, VoiceConnectionStatus.Ready, 20_000).catch((err) => {
    connection.destroy();
    throw new Error('Impossible de rejoindre le salon vocal (permissions « Se connecter » et « Parler » ?)', { cause: err });
  });
  const player = createAudioPlayer({ behaviors: { noSubscriber: NoSubscriberBehavior.Pause } });
  connection.subscribe(player);
  q = { connection, player, tracks: [], current: null, volume: 60, loop: false, paused: false, textChannel, panel: null, voiceChannelId: member.voice.channelId };
  queues.set(member.guild.id, q);

  player.on(AudioPlayerStatus.Idle, () => playNext(member.guild.id).catch(err => console.error('Musique :', err.message)));
  player.on('error', (err) => {
    console.error('Musique (lecture) :', err.message);
    q.textChannel?.send(`⚠️ Erreur de lecture sur **${q.current?.title ?? 'le morceau'}**, on passe au suivant.`).catch(() => {});
    q.loop = false;
  });
  // Déconnecté (kick du vocal…) : on essaie de se reconnecter, sinon on arrête
  connection.on(VoiceConnectionStatus.Disconnected, async () => {
    try {
      await Promise.race([
        entersState(connection, VoiceConnectionStatus.Signalling, 5_000),
        entersState(connection, VoiceConnectionStatus.Connecting, 5_000),
      ]);
    } catch { destroy(member.guild.id); }
  });
  return q;
}

/** /musique jouer */
export async function enqueue(member, textChannel, track) {
  const q = await ensureQueue(member, textChannel);
  if (q.tracks.length >= MAX_QUEUE) throw new Error(`File pleine (${MAX_QUEUE} morceaux max)`);
  q.textChannel = textChannel;
  q.tracks.push(track);
  if (!q.current) await playNext(member.guild.id);
  else await refreshPanel(q);
  return { q, position: q.current === track ? 0 : q.tracks.length };
}

export function togglePause(guildId) {
  const q = queues.get(guildId);
  if (!q?.current) return null;
  q.paused = !q.paused;
  if (q.paused) q.player.pause(); else q.player.unpause();
  refreshPanel(q);
  return q.paused;
}

export function skip(guildId) {
  const q = queues.get(guildId);
  if (!q?.current) return null;
  const t = q.current;
  q.loop = false;
  q.player.stop(true); // → Idle → morceau suivant
  return t;
}

export function setVolume(guildId, v) {
  const q = queues.get(guildId);
  if (!q) return false;
  q.volume = v;
  q.resource?.volume?.setVolume(v / 100);
  refreshPanel(q);
  return true;
}

export function toggleLoop(guildId) {
  const q = queues.get(guildId);
  if (!q?.current) return null;
  q.loop = !q.loop;
  refreshPanel(q);
  return q.loop;
}

export function removeAt(guildId, pos) {
  const q = queues.get(guildId);
  if (!q || pos < 1 || pos > q.tracks.length) return null;
  const [t] = q.tracks.splice(pos - 1, 1);
  refreshPanel(q);
  return t;
}

export function shuffle(guildId) {
  const q = queues.get(guildId);
  if (!q || q.tracks.length < 2) return false;
  for (let i = q.tracks.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [q.tracks[i], q.tracks[j]] = [q.tracks[j], q.tracks[i]];
  }
  refreshPanel(q);
  return true;
}

/** Le bot reste seul dans le vocal → il part au bout de 3 min. */
export function onMusicVoiceUpdate(oldState, newState) {
  const guildId = (oldState.guild ?? newState.guild).id;
  const q = queues.get(guildId);
  if (!q) return;
  const channel = (oldState.guild ?? newState.guild).channels.cache.get(q.connection.joinConfig.channelId);
  const humans = channel?.members.filter(m => !m.user.bot).size ?? 0;
  if (humans === 0) {
    clearTimeout(q.aloneTimer);
    q.aloneTimer = setTimeout(() => {
      const ch = (oldState.guild ?? newState.guild).channels.cache.get(q.connection.joinConfig.channelId);
      if ((ch?.members.filter(m => !m.user.bot).size ?? 0) === 0) destroy(guildId);
    }, IDLE_LEAVE_MS);
  } else {
    clearTimeout(q.aloneTimer);
  }
}

/** Le membre doit être dans le même vocal que le bot pour le contrôler. */
export function sameVoice(member) {
  const q = queues.get(member.guild.id);
  if (!q) return true;
  return member.voice.channelId === q.connection.joinConfig.channelId;
}
