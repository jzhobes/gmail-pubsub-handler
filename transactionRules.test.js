import { jest } from '@jest/globals';
import { logger } from './logger.js';
import { transactionRules } from './transactionRules.js';

describe('Bill notice matching', () => {
  describe.each([
    ['National Grid Bill', 'nationalgridus.com', 'your national grid bill is ready'],
    ['Sunrun Bill', 'sunrun.com', 'your sunrun bill is ready'],
    ['Eversource Bill', 'eversource.com', 'new gas bill from eversource'],
  ])('%s', (name, domain, subj) => {
    const { matches } = transactionRules.find((rule) => rule.name === name);
    const sender = `alerts@notifications.${domain}`;
    const forwarder = 'forwarder@example.com';
    const body = `From: Utility Alerts <${sender}>`;

    it('matches mail sent directly from a utility subdomain', () => {
      expect(matches({ from: sender, subj, body: '' })).toBe(true);
    });

    it('matches a forwarded bill notice with the original sender line', () => {
      expect(matches({ from: forwarder, subj: `fw: ${subj}`, body })).toBe(true);
    });

    it('requires both a matching subject and a utility sender', () => {
      expect(matches({ from: sender, subj: 'account settings', body })).toBe(false);
      expect(matches({ from: forwarder, subj, body: `Contact ${sender} for help.` })).toBe(false);
    });
    it('rejects a forwarded sender whose domain only starts with the utility domain', () => {
      expect(matches({ from: forwarder, subj, body: `From: Utility Alerts <alerts@${domain}.example>` })).toBe(false);
    });

    it('requires the forwarded sender line to begin with From', () => {
      expect(matches({ from: forwarder, subj, body: `The message was sent from: ${sender}` })).toBe(false);
    });
  });
});

describe('Eversource attachment warning', () => {
  afterEach(() => jest.restoreAllMocks());

  it('warns when a matched statement email has no PDF', async () => {
    const { execute } = transactionRules.find((rule) => rule.name === 'Eversource Bill');
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => {});
    const service = { uploadToDrive: jest.fn() };

    await expect(execute({ message: { data: { payload: { mimeType: 'text/plain' } } } }, service)).resolves.toBe(false);
    expect(warn).toHaveBeenCalledWith('Matched an Eversource bill email without a usable PDF attachment.');
    expect(service.uploadToDrive).not.toHaveBeenCalled();
  });
});

describe('Capital One withdrawal precedence', () => {
  it('uses the first configured reminder when multiple withdrawal phrases are present', async () => {
    const { execute } = transactionRules.find((rule) => rule.name === 'Capital One Withdrawal Notice');
    const service = {
      processCalendarEvents: jest.fn().mockResolvedValue(true),
      checkComcastPayment: jest.fn(),
    };
    const body = 'comcast-xfinity has initiated a withdrawal. lowes has initiated one too. att has initiated another.';

    await expect(execute({ subject: 'Withdrawal Notice', body }, service)).resolves.toBe(true);
    expect(service.processCalendarEvents).toHaveBeenCalledTimes(1);
    expect(service.processCalendarEvents).toHaveBeenCalledWith('Pay AT&T', { action: 'delete', monthOffset: 0 });
    expect(service.checkComcastPayment).not.toHaveBeenCalled();
  });
});
