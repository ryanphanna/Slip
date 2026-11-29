// Twilio error 11200 on an inbound message means Twilio could not reach (or got
// an error from) the sms webhook, so the texter never hears back.
const WEBHOOK_ERROR_CODE = 11200;
const RECENT_MESSAGE_LIMIT = 50;

function findWebhookFailures(messages, sinceMs) {
  return (messages || []).filter(message =>
    message.direction === 'inbound' &&
    Number(message.errorCode) === WEBHOOK_ERROR_CODE &&
    new Date(message.dateCreated).getTime() >= sinceMs
  );
}

async function checkWebhookHealth(client, { sinceMs, limit = RECENT_MESSAGE_LIMIT }) {
  const messages = await client.messages.list({ limit });
  return findWebhookFailures(messages, sinceMs);
}

module.exports = { WEBHOOK_ERROR_CODE, findWebhookFailures, checkWebhookHealth };
