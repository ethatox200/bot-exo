import { SlashCommandBuilder } from 'discord.js';
import { setRecruitmentOpen } from '../tickets.js';
import { EPHEMERAL } from '../utils.js';

export default {
  data: new SlashCommandBuilder()
    .setName('candidature')
    .setDescription('Ouvre ou ferme les candidatures (recrutement)')
    .addSubcommand(sc => sc.setName('on').setDescription('Ouvre les candidatures : le bouton du panneau est réactivé'))
    .addSubcommand(sc => sc.setName('off').setDescription('Ferme les candidatures : le bouton du panneau est désactivé')),

  async execute(interaction) {
    const open = interaction.options.getSubcommand() === 'on';
    await interaction.deferReply(EPHEMERAL);
    const updated = await setRecruitmentOpen(interaction.client, interaction.guild, open);
    const panels = updated
      ? `${updated} panneau(x) mis à jour.`
      : 'Aucun panneau recrutement trouvé : poste-le avec `/ticket panneau panneau:📋 Recrutement` (il apparaîtra directement dans le bon état).';
    return interaction.editReply(open
      ? `🟢 **Candidatures ouvertes.** Le bouton est réactivé. ${panels}`
      : `🔒 **Candidatures fermées.** Plus personne ne peut postuler. ${panels}`);
  },
};
