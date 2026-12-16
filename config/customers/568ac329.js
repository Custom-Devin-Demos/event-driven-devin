module.exports = {
  label: 'Nordstrom Cyber Sale — Add to Bag',
  triggerMode: 'api',
  aliases: ['nordstrom-cyber', 'nordstrom-bag'],
  slackChannelId: process.env.SLACK_CHANNEL_ID_568AC329 || process.env.SLACK_CHANNEL_ID_B25C3F24 || '',
};
