import { google } from 'googleapis';

async function renewGmailWatch() {
  const { GMAIL_OAUTH_CREDENTIALS, GMAIL_PUBSUB_TOPIC } = process.env;
  if (!GMAIL_OAUTH_CREDENTIALS || !GMAIL_PUBSUB_TOPIC) {
    throw new Error('GMAIL_OAUTH_CREDENTIALS and GMAIL_PUBSUB_TOPIC are required.');
  }

  if (!/^projects\/[^/\s]+\/topics\/[^/\s]+$/.test(GMAIL_PUBSUB_TOPIC)) {
    throw new Error('GMAIL_PUBSUB_TOPIC must use the format projects/PROJECT_ID/topics/TOPIC_ID.');
  }

  let credentials;
  try {
    credentials = JSON.parse(GMAIL_OAUTH_CREDENTIALS);
  } catch {
    throw new Error('GMAIL_OAUTH_CREDENTIALS must contain valid JSON.');
  }

  const { client_id, client_secret, refresh_token } = credentials ?? {};
  if (![client_id, client_secret, refresh_token].every((value) => typeof value === 'string' && value.trim())) {
    throw new Error('GMAIL_OAUTH_CREDENTIALS must include client_id, client_secret, and refresh_token.');
  }

  const auth = new google.auth.OAuth2(client_id, client_secret);
  auth.setCredentials({ refresh_token });
  const gmail = google.gmail({ version: 'v1', auth });

  let data;
  try {
    ({ data } = await gmail.users.watch({
      userId: 'me',
      requestBody: { topicName: GMAIL_PUBSUB_TOPIC },
    }));
  } catch (error) {
    // API errors can include request headers. Log only the numeric status.
    const status = error.response?.status;
    throw new Error(
      Number.isInteger(status) ? `Gmail watch request failed (HTTP ${status}).` : 'Gmail watch request failed.',
      { cause: error }
    );
  }

  const expiration = new Date(Number(data.expiration));
  if (!Number.isFinite(expiration.getTime()) || expiration.getTime() <= Date.now()) {
    throw new Error('Gmail returned an invalid watch expiration.');
  }

  console.log(`Gmail watch renewed for ${GMAIL_PUBSUB_TOPIC}. Expires at ${expiration.toISOString()}.`);
}

try {
  await renewGmailWatch();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
