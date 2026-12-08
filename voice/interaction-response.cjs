'use strict';
// Acknowledge a potentially slow Discord slash command before its 3-second deadline.
// Reply exactly once; after deferral, edit the original interaction response.
async function acknowledgeJoin(interaction){
  if(interaction.replied||interaction.deferred)throw Error('Command already acknowledged');
  return interaction.deferReply();
}
async function respond(interaction,content,ephemeral=false){
  if(interaction.deferred)return interaction.editReply({content});
  if(interaction.replied)return interaction.followUp({content,ephemeral});
  return interaction.reply({content,ephemeral});
}
module.exports={acknowledgeJoin,respond};
