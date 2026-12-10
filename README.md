# Alfred Bot Gmail Pub/Sub Handler

This project deploys a Google Cloud Run service that reacts to Gmail push notifications delivered by **Pub/Sub**, loads recent Gmail message history, and orchestrates follow-up actions in Google Calendar and Google Drive.

## Overview

When Gmail sends a push notification to the configured Pub/Sub topic, this Cloud Run function:

1. Decodes the message payload.
2. Fetches the Gmail history since the last recorded `historyId`.
3. Retrieves message metadata (e.g., sender, subject) for new messages.
4. Stores state in Firestore to track the most recent Gmail history ID.
5. Routes messages to specialized handlers:
   - **Calendar**: Tidies up reminders for common bill-payment emails.
   - **Drive**: Downloads and archives PDF bills (e.g., National Grid).

## Data Flow

```
Gmail → Pub/Sub Topic → Cloud Run → Google Calendar
                            ↓      ↘
                        Firestore   Google Drive
                            ↓
                    National Grid Website
```

## Runtime Environment Variables

| Variable                    | Required | Description                                                                                                                          |
| --------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `GMAIL_OAUTH_CREDENTIALS`   | ✅       | JSON string containing `client_id`, `client_secret`, and `refresh_token` used for Gmail/Calendar/Drive access.                       |
| `FIRESTORE_COLLECTION`      | ✅       | Name of the Firestore collection used to persist the latest Gmail history IDs per mailbox.                                           |
| `CALENDAR_NAME`             | ✅       | Google Calendar display name that will be queried and updated by the payment handlers.                                               |
| `NATIONAL_GRID_CREDENTIALS` | ❌       | (Optional) JSON string containing `signInName`, `password`, `accountNumber`, and `subscriptionKey` for National Grid account access. |
| `EVERSOURCE_PDF_PASSWORD`   | ❌       | Five-digit mailing ZIP code used to unlock password-protected Eversource PDFs.                                                       |

## Eversource Gas Bills

1. Sign in to Eversource. If you haven’t enrolled in paperless billing, select **Go Paperless** from **Account Overview**. Paperless billing starts with your next billing cycle.
2. Once enrolled, open **Alert Settings** and select **Paperless Billing Options**.
3. Select **Attach my bill (password-protected PDF) to the email** and click **Save**.

The statement email must reach the Gmail inbox this service monitors. Set the password to the account’s five-digit mailing ZIP code, including any leading zero.

```ini
EVERSOURCE_PDF_PASSWORD="<ZIP>"
```

The handler unlocks the PDF with the mailing ZIP code and saves a copy that opens without a password in `House/Eversource Gas Bills` in Drive. If the PDF cannot be unlocked, the handler logs an error and skips the upload. The original attachment remains in Gmail. It names the file `Eversource_YYYY-MM-DD.pdf` using the date printed on the statement. If the statement date is unavailable, it uses the trailing `YYYYMMDD` date in the attachment filename. If neither date is valid, it keeps the original attachment filename.

The Chase Eversource payment alert updates the gas bill calendar event. The Eversource statement email triggers the Drive upload.

## OAuth Setup

Generate OAuth credentials using `refreshToken.js`:

1. Create Google OAuth client credentials in Google Cloud Console
2. Update `refreshToken.js` with your `client_id` and `client_secret`
3. Run `node refreshToken.js` and follow the authorization flow
4. Store the resulting JSON in Secret Manager

## Supported Payment Handlers

The system automatically processes these payment confirmation emails:

| Provider                     | Email Pattern                                                       | Action                                                                        |
| ---------------------------- | ------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| **National Grid**            | `nationalgridus.com` + "bill is ready"                              | Download PDF bill & upload to Drive                                           |
| **Sunrun**                   | Subject "sunrun bill" + Sender/Body "sunrun"                        | Extract PDF attachment & upload to Drive                                      |
| **American Express**         | `americanexpress.com` + "received your payment"                     | Delete "Pay Amex" reminders                                                   |
| **Chase Credit Card**        | `chase.com` + "credit card payment is scheduled"                    | Delete "Pay Chase" reminders                                                  |
| **Chase Mortgage**           | `chase.com` + "you scheduled your mortgage payment"                 | Delete "Pay mortgage" reminders                                               |
| **Lowe's Checking Transfer** | `chase.com` + "you sent $... from account ending in" + body "Lowes" | Delete "Pay Lowes" reminders                                                  |
| **Comcast/Xfinity**          | `chase.com` + "transaction with comcast / xfinity"                  | Delete "Comcast / Xfinity Withdrawal" reminders                               |
| **Eversource**               | `chase.com` + "transaction with spi\*eversource"                    | Update "Pay Gas Bill" with amount                                             |
| **Capital One Withdrawals**  | `capitalone.com` + "withdrawal notice"                              | Delete various bill reminders (AT&T, Lowes, Eastern Savings, Sunrun, Verizon) |

Processed emails are automatically marked as read.

## Deployment

### Gmail Watch Renewal

Run `pnpm run renew:gmail-watch` once a day from a Cloud Run Job triggered by Cloud Scheduler. The job renews Gmail's push watch for the topic that already feeds the handler and logs the new expiration. It uses the existing Gmail OAuth credentials. It does not advance the handler's Firestore history cursor.

1. Create a Cloud Run Job from the built application image. For a Google Cloud buildpack image, set the container command to `/cnb/lifecycle/launcher` and its arguments to `node /workspace/renewGmailWatch.js`. Use one task and give its runtime service account access to the existing `GMAIL_OAUTH_CREDENTIALS` secret.
2. Set `GMAIL_PUBSUB_TOPIC` to the fully qualified topic, such as `projects/project-alfred-bot/topics/gmail`. The OAuth client's Google Cloud project must match the topic's project, and Gmail's push service account needs publish access on that topic.
3. Execute the job once with `gcloud run jobs execute JOB_NAME --region=REGION --wait`. Verify that the job logs a future expiration and that the watch's initial push notification reaches the handler.
4. [Schedule the Cloud Run Job](https://docs.cloud.google.com/run/docs/execute/jobs-on-schedule) daily with a service account that can invoke that job. Verify a scheduled execution succeeds before disabling the old `refreshGmailWatch` Apps Script trigger.

### Required OAuth Scopes

- `https://www.googleapis.com/auth/gmail.readonly` - Read Gmail messages and history
- `https://www.googleapis.com/auth/gmail.modify` - Mark messages as read
- `https://www.googleapis.com/auth/calendar` - Read/modify calendar events
- `https://www.googleapis.com/auth/drive.file` - Upload bills to Google Drive

### Service Account Permissions

| Service Account                                                   | Role                                   |
| ----------------------------------------------------------------- | -------------------------------------- |
| `default compute service account`                                 | Editor, Secret Manager Secret Accessor |
| `service-<project>@serverless-robot-prod.iam.gserviceaccount.com` | Secret Manager Secret Accessor         |
| `gmail-api-push@system.gserviceaccount.com`                       | Pub/Sub Publisher                      |

## Example Log Output

```
📩 Gmail Push payload: {"emailAddress":"example@gmail.com","historyId":"123456"}
🔍 Fetching Gmail history since 123456
📬 Gmail History fetched: 44 items
❌ Gmail API error: Requested entity was not found.
```

## Common Errors

### ❌ `Requested entity was not found`

Occurs when Gmail’s history ID has expired or been invalidated. You must reset the stored `historyId` in Firestore by deleting the document for that email address.

### ⚠️ `No message data found.`

Indicates the Pub/Sub message payload was empty or malformed.

### ❌ `Request had insufficient authentication scopes`

Occurs when OAuth credentials lack required scopes. Regenerate refresh token with all required scopes using `refreshToken.js`.

## Local Development

- Install dependencies: `pnpm install`
- Lint sources: `pnpm run lint`
- Run the local Functions Framework: `pnpm start`
- Run the Gmail/Calendar smoke test helper: `pnpm test` (or `node index.test.js 15` to raise the fetch limit)

The test harness expects the same environment variables/secret JSON that production uses.

## Testing

### Unit Tests

Run the standard unit test suite (mocks external services):

```bash
pnpm test
```

### Integration Tests

To run integration tests that interact with real Gmail, Drive, and National Grid APIs:

1. Ensure your `.env` file has valid credentials.
2. Remove `.skip` from the integration tests in `index.test.js`.
3. Run the tests:

```bash
pnpm test --testNamePattern="INTEGRATION"
```

**Note:** Integration tests require real emails in your inbox to function (e.g., a real National Grid or Sunrun bill email).

## License

MIT License © 2025 John Ho
