# Gmail Pub/Sub Handler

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

### Required OAuth Scopes

- `https://www.googleapis.com/auth/gmail.readonly` - Read Gmail messages and history
- `https://www.googleapis.com/auth/gmail.modify` - Mark messages as read
- `https://www.googleapis.com/auth/calendar` - Read/modify calendar events
- `https://www.googleapis.com/auth/drive.file` - Upload bills to Google Drive

## Supported Email Automations

The handler runs the first rule that matches an email. It marks the email as read only after the rule successfully saves a bill or changes a calendar event.

### Bill Archiving

The handler also recognizes forwarded bills from all three providers. The subject still needs to match, and the provider's domain needs to appear in either the sender's address or a forwarded `From:` line in the email body.

| Provider                            | Sender domain        | Subject contains               | What gets saved in Drive                                                         |
| ----------------------------------- | -------------------- | ------------------------------ | -------------------------------------------------------------------------------- |
| National Grid                       | `nationalgridus.com` | `national grid bill`           | The latest PDF from National Grid's website goes in `House/National Grid Bills`. |
| Sunrun                              | `sunrun.com`         | `sunrun bill`                  | The attached PDF goes in `House/Sunrun Bills`.                                   |
| [Eversource](#eversource-gas-bills) | `eversource.com`     | The word `bill` or `statement` | An unlocked copy of the attached PDF goes in `House/Eversource Gas Bills`.       |

### Payment Confirmations

“Current” and “Next” are relative to when the handler processes the email. For example, a mortgage confirmation processed in December deletes all January reminders whose titles start with `Pay mortgage`.

| Sender                                   | What to look for in the email                                                                            | Month   | Calendar action                                                                                                                                    |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| American Express (`americanexpress.com`) | Subject contains `received your payment`                                                                 | Next    | Delete `Pay Amex`                                                                                                                                  |
| Chase (`chase.com`)                      | Subject contains `your credit card payment is scheduled`                                                 | Next    | Delete `Pay Chase`                                                                                                                                 |
| Chase                                    | Subject contains `you scheduled your mortgage payment`                                                   | Next    | Delete `Pay mortgage`                                                                                                                              |
| Chase                                    | Subject starts with `you sent $` and includes ` from account ending in`. Body includes the word `Lowes`. | Current | Delete `Pay Lowes`                                                                                                                                 |
| Chase                                    | Subject contains `transaction with comcast / xfinity` and the amount                                     | Current | Delete `Comcast / Xfinity Withdrawal`                                                                                                              |
| Chase                                    | Subject contains `transaction with spi*eversource` and the amount                                        | Current | Rename `Pay Gas Bill` to `Gas Bill - $<amount>`                                                                                                    |
| Capital One (`capitalone.com`)           | Subject contains `withdrawal notice`. The body identifies who initiated the withdrawal.                  | Current | Delete `Pay AT&T`, `Pay Lowes`, `Pay Eastern Savings` (Eastern Bank), `Sunrun withdrawal`, `Verizon withdrawal`, or `Comcast / Xfinity Withdrawal` |

For Comcast/Xfinity, the amount has to be between $100 and $200, inclusive. The handler checks the subject for Chase and the email body for Capital One. If the amount is missing or outside that range, the reminder stays on the calendar.

## Deployment

Set the Cloud Build trigger to use [cloudbuild.yaml](cloudbuild.yaml) on pushes to `main`. Set environment-specific values under **Advanced → Substitution variables**.

Each push builds one image, tags it with the commit SHA, and pushes it to Artifact Registry. Both the Cloud Run service and the renewal job use that same image.

### Gmail Watch Renewal

Deploying a new image doesn't run the job. Cloud Scheduler runs it daily to keep Gmail push notifications active.

**One-time setup**

1. Before the first automated update, create a Cloud Run Job using the application's image and the name you set for `_JOB_NAME`. Use one task with the following settings.
   - Command: `/cnb/lifecycle/launcher`
   - Arguments: `node /workspace/renewGmailWatch.js`
2. Give the job's service account access to `GMAIL_OAUTH_CREDENTIALS`. Set `GMAIL_PUBSUB_TOPIC` to the handler's topic (e.g., `projects/YOUR_PROJECT_ID/topics/gmail`). The topic and OAuth client must belong to the same project.
3. Run `gcloud run jobs execute JOB_NAME --region=REGION --wait`. Check the logs for a future expiration and confirm the handler received the initial push notification.
4. [Schedule the job](https://docs.cloud.google.com/run/docs/execute/jobs-on-schedule) to run daily using a service account that can invoke it. If you're switching from Apps Script, wait for a successful scheduled run before disabling `refreshGmailWatch`.

### Service Account Permissions

| Service Account                                                   | Role                                   |
| ----------------------------------------------------------------- | -------------------------------------- |
| `default compute service account`                                 | Editor, Secret Manager Secret Accessor |
| `service-<project>@serverless-robot-prod.iam.gserviceaccount.com` | Secret Manager Secret Accessor         |
| `gmail-api-push@system.gserviceaccount.com`                       | Pub/Sub Publisher                      |

## Reading the Logs

If you just want to see what changed, set **Severity** to **Notice** in the Cloud Run Logs tab. You'll see completed actions, warnings, and errors without having to scroll through all the `POST 204` entries.

If you're trying to figure out why a reminder is still on your calendar, switch back to **Default** to see everything.

| Tag           | Severity | What it tells you                           |
| ------------- | -------- | ------------------------------------------- |
| ⚪ `[SKIP]`   | Debug    | Why the handler skipped a message or a step |
| 🔵 `[MATCH]`  | Info     | Which rule matched the email                |
| 🟣 `[ACTION]` | Notice   | What changed in Calendar, Drive, or Gmail   |

For example, a mortgage payment confirmation might look like this in the logs.

```text
🔵 [MATCH] 🏠 Chase Mortgage Payment
🟣 [ACTION] 🗑 Deleted "Pay mortgage" on 2027-01-01
🟣 [ACTION] 📖 Marked email "Chase <alerts@example.com>" and subject "You scheduled your mortgage payment" as read.
```

A `[MATCH]` on its own just means the email matched a rule. If you'd already deleted the reminder, you'd see a `[SKIP]` for the missing reminder instead of a Calendar `[ACTION]`.

In Logs Explorer, you can filter by `jsonPayload.tag` or `jsonPayload.rule`. Actions also include `service` and `operation`. For example, to see just the reminders the handler deleted, use this filter.

```text
jsonPayload.tag="ACTION"
jsonPayload.service="Calendar"
jsonPayload.operation="DELETE"
```

## Troubleshooting

❌ `Requested entity was not found`

Occurs when Gmail’s history ID has expired or been invalidated. You must reset the stored `historyId` in Firestore by deleting the document for that email address.

⚠️ `No message data found.`

Indicates the Pub/Sub message payload was empty or malformed.

❌ `Request had insufficient authentication scopes`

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

[MIT License](LICENSE)
