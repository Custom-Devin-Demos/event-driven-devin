module.exports = {
  label: 'Union Home Mortgage — Buy a Home application',
  triggerMode: 'api',
  aliases: ['unionhome', 'union-home-mortgage', 'uhm'],
  slackChannelId: process.env.SLACK_CHANNEL_ID_CB10DB31 || process.env.SLACK_CHANNEL_ID_B25C3F24 || '',
};
