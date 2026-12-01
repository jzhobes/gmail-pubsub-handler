import { Worker } from 'node:worker_threads';
import { extractPdfAttachment } from './gmailAttachments.js';
import { isFromDomain } from './gmailMessage.js';
import { logger } from './logger.js';

/**
 * @typedef {Object} TransactionContext
 * @property {string} from - Sender header string.
 * @property {string} subject - Email subject line.
 * @property {string} subj - Lowercased subject line.
 * @property {string} body - Lowercased email body text.
 * @property {Object} message - Gmail message object.
 */

/**
 * @typedef {Object} TransactionRule
 * @property {string} name - Human-readable name of the rule.
 * @property {(context: TransactionContext) => boolean} matches - Determines if the rule applies to the email.
 * @property {(context: TransactionContext, service: import('./index.js').TransactionAutomationService) => Promise<boolean>} execute - Executes the transaction action.
 */

const capitalOneWithdrawalReminders = [
  ['att has initiated', 'Pay AT&T'],
  ['lowes has initiated', 'Pay Lowes'],
  ['eastern bank has initiated', 'Pay Eastern Savings'],
  ['sunrun has initiated', 'Sunrun withdrawal'],
  ['verizon has initiated', 'Verizon withdrawal'],
];

/**
 * Builds a bill notice matcher for direct and forwarded emails.
 *
 * @param {string} domain - Utility sender domain.
 * @param {RegExp} subjectPattern - Pattern for the normalized subject.
 * @returns {(context: TransactionContext) => boolean} Bill notice matcher.
 */
function matchBillNotice(domain, subjectPattern) {
  const forwardedPattern = new RegExp(
    '^[ \\t]*(?:>[ \\t]*)?from:[^\\r\\n]*@(?:[a-z0-9-]+\\.)*' + RegExp.escape(domain) + '(?:>|\\s|$)',
    'im'
  );
  return ({ from, subj, body }) =>
    subjectPattern.test(subj) && (isFromDomain(from, domain) || forwardedPattern.test(body));
}

/**
 * Default transaction routing rules.
 * @type {Array<TransactionRule>}
 */
export const transactionRules = [
  {
    name: 'National Grid Bill',
    matches: matchBillNotice('nationalgridus.com', /national grid bill/),
    execute: async ({ subject }, service) => {
      logger.log(`⚡ Checking National Grid bill for "${subject}"`);
      try {
        if (!service.nationalGrid) {
          const { default: NationalGridClient } = await import('./NationalGridClient.js');
          service.nationalGrid = new NationalGridClient();
        }

        const billData = await service.nationalGrid.getCurrentBill();
        await service.uploadToDrive(billData, 'House/National Grid Bills');
        return true;
      } catch (e) {
        logger.error(`❌ Failed to process National Grid bill: ${e.message}`);
        return false;
      }
    },
  },
  {
    name: 'Sunrun Bill',
    matches: matchBillNotice('sunrun.com', /sunrun bill/),
    execute: async ({ subject, message }, service) => {
      logger.log(`☀️ Checking Sunrun bill for "${subject}"`);
      try {
        if (!service.sunrun) {
          const { default: SunrunClient } = await import('./SunrunClient.js');
          service.sunrun = new SunrunClient();
        }

        const billData = await service.sunrun.getBillFromMessage(message, service.gmail);
        if (!billData) {
          return false;
        }

        await service.uploadToDrive(billData, 'House/Sunrun Bills');
        return true;
      } catch (e) {
        logger.error(`❌ Failed to process Sunrun bill: ${e.message}`);
        return false;
      }
    },
  },
  {
    name: 'Eversource Bill',
    matches: matchBillNotice('eversource.com', /\b(?:bill|statement)\b/),
    execute: async ({ message }, service) => {
      try {
        const attachment = await extractPdfAttachment(message, service.gmail);
        if (!attachment?.data.subarray(0, 5).equals(Buffer.from('%PDF-'))) {
          logger.warn('Matched an Eversource bill email without a usable PDF attachment.');
          return false;
        }

        const buffer = await unlockEversourcePdf(attachment.data, service.config.EVERSOURCE_PDF_PASSWORD);
        const statementDate = await getEversourceStatementDate(buffer);
        const attachmentDate = attachment.filename.match(/(?:^|_)(\d{4})(\d{2})(\d{2})\.pdf$/i);
        const billDate = statementDate ?? (attachmentDate ? validIsoDate(attachmentDate.slice(1).join('-')) : null);
        const fileName = billDate ? `Eversource_${billDate}.pdf` : attachment.filename;
        await service.uploadToDrive({ buffer, fileName }, 'House/Eversource Gas Bills');
        return true;
      } catch (error) {
        logger.error(`❌ Failed to archive the Eversource gas bill: ${error.message}`);
        return false;
      }
    },
  },
  {
    name: 'Capital One Withdrawal Notice',
    matches: ({ from, subj }) => isFromDomain(from, 'capitalone.com') && subj.includes('withdrawal notice'),
    execute: async ({ subject, body }, service) => {
      logger.log(`🏦 Checking Capital One withdrawal notice for "${subject}"`);

      const reminder = capitalOneWithdrawalReminders.find(([phrase]) => body.includes(phrase));
      if (reminder) {
        return await service.processCalendarEvents(reminder[1], {
          action: 'delete',
          monthOffset: 0,
        });
      }
      if (body.includes('comcast-xfinity has initiated')) {
        return await service.checkComcastPayment(body);
      }
      return false;
    },
  },
  {
    name: 'Amex Card Payment',
    matches: ({ from, subj }) => isFromDomain(from, 'americanexpress.com') && subj.includes('received your payment'),
    execute: async ({ subject }, service) => {
      logger.log(`💳 Checking for Amex card payments for "${subject}"`);
      return await service.processCalendarEvents('Pay Amex', {
        action: 'delete',
        monthOffset: 1,
      });
    },
  },
  {
    name: 'Chase Card Payment',
    matches: ({ from, subj }) =>
      isFromDomain(from, 'chase.com') && subj.includes('your credit card payment is scheduled'),
    execute: async ({ subject }, service) => {
      logger.log(`🔍 Checking for Chase card payments for "${subject}"`);
      return await service.processCalendarEvents('Pay Chase', {
        action: 'delete',
        monthOffset: 1,
      });
    },
  },
  {
    name: 'Chase Mortgage Payment',
    matches: ({ from, subj }) =>
      isFromDomain(from, 'chase.com') && subj.includes('you scheduled your mortgage payment'),
    execute: async ({ subject }, service) => {
      logger.log(`🏠 Checking for Chase mortgage payments: "${subject}"`);
      return await service.processCalendarEvents('Pay mortgage', {
        action: 'delete',
        monthOffset: 1,
      });
    },
  },
  {
    name: 'Chase Checking Transfer',
    matches: ({ from, subj }) =>
      isFromDomain(from, 'chase.com') && subj.startsWith('you sent $') && subj.includes(' from account ending in'),
    execute: async ({ subject, body }, service) => {
      logger.log(`🏦 Checking Chase transfer alert: "${subject}"`);

      if (/\blowes\b/.test(body)) {
        return await service.processCalendarEvents('Pay Lowes', {
          action: 'delete',
          monthOffset: 0,
        });
      }
      return false;
    },
  },
  {
    name: 'Chase Comcast Payment',
    matches: ({ from, subj }) => isFromDomain(from, 'chase.com') && subj.includes('transaction with comcast / xfinity'),
    execute: async ({ subject }, service) => {
      return await service.checkComcastPayment(subject);
    },
  },
  {
    name: 'Chase Eversource Payment',
    matches: ({ from, subj }) => isFromDomain(from, 'chase.com') && subj.includes('transaction with spi*eversource'),
    execute: async ({ subject }, service) => {
      logger.log(`🔌 Checking for Eversource/Speedpay payments: "${subject}"`);
      const amountMatch = subject.match(/\$([\d,]+(?:\.\d{2})?)/);
      if (!amountMatch) {
        logger.log(`No dollar amount found in "${subject}"`);
        return false;
      }
      const amount = parseFloat(amountMatch[1].replace(/,/g, ''));
      if (isNaN(amount)) {
        logger.log(`Invalid Eversource amount in "${subject}"`);
        return false;
      }
      return await service.processCalendarEvents('Pay Gas Bill', {
        action: 'patch',
        monthOffset: 0,
        title: `Gas Bill - $${amount}`,
      });
    },
  },
];

/**
 * Checks whether a string is a valid calendar date in YYYY-MM-DD format.
 *
 * @param {string} date - Date to validate.
 * @returns {string | null} The original date if valid, or null.
 */
function validIsoDate(date) {
  const parsed = new Date(date);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date ? date : null;
}

/**
 * Removes PDF encryption in a worker because QPDF can set the process exit code.
 *
 * @param {Buffer} buffer - Original statement bytes.
 * @param {string} [password] - Mailing ZIP code for a protected statement.
 * @returns {Promise<Buffer>} PDF bytes that can be opened without a password.
 */
function unlockEversourcePdf(buffer, password) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./decryptPdfWorker.js', import.meta.url), {
      workerData: { buffer, password },
      stderr: true,
    });
    worker.stderr.resume();
    worker.once('message', (bytes) => resolve(Buffer.from(bytes)));
    worker.once('error', reject);
    worker.once('exit', () => reject(new Error('Could not unlock the Eversource PDF. Check EVERSOURCE_PDF_PASSWORD.')));
  });
}

/**
 * Reads the statement date printed in an Eversource PDF.
 *
 * @param {Buffer} buffer - Unlocked PDF bytes.
 * @returns {Promise<string | null>} The date in YYYY-MM-DD format, or null if no valid date can be read.
 */
async function getEversourceStatementDate(buffer) {
  const { PDFParse } = await import('pdf-parse');
  const parser = new PDFParse({ data: new Uint8Array(buffer) });
  try {
    const { text } = await parser.getText();
    const match = text.match(/\bStatement\s+Date:\s*(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})\b/i);
    if (match) {
      const [, month, day, year] = match;
      const date = validIsoDate(
        `${year.length === 2 ? `20${year}` : year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`
      );
      if (date) {
        return date;
      }
    }
    logger.warn('Eversource PDF has no valid statement date.');
    return null;
  } catch {
    logger.warn('Could not read the statement date from the unlocked Eversource PDF.');
    return null;
  } finally {
    await parser.destroy();
  }
}
