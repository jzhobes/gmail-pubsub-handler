/**
 * Checks if the sender email address matches the specified domain or its subdomains.
 *
 * @param {string} from - The From header string (e.g., 'Chase <no.reply.alerts@chase.com>' or 'no-reply@chase.com').
 * @param {string} domain - The domain to check against (e.g., 'chase.com').
 * @returns {boolean} True if the sender email domain exactly matches or is a subdomain of the target domain.
 */
export function isFromDomain(from, domain) {
  if (!from || typeof from !== 'string' || !domain || typeof domain !== 'string') {
    return false;
  }
  const match = from.match(/<([^>]+)>/) || [null, from];
  const email = (match[1] || '')
    .replace(/["']/g, '')
    .replace(/\s*\(.*?\)$/, '')
    .trim()
    .toLowerCase();
  const atIndex = email.lastIndexOf('@');
  if (atIndex === -1) {
    return false;
  }
  const senderDomain = email.slice(atIndex + 1);
  const targetDomain = domain.toLowerCase().replace(/^\.+/, '');
  return senderDomain === targetDomain || senderDomain.endsWith(`.${targetDomain}`);
}

/**
 * Extracts the first plain-text or HTML body from a Gmail message.
 *
 * @param {{data?: import('googleapis').gmail_v1.Schema$Message}} [message] - Gmail message response.
 * @returns {string} Decoded body text, or an empty string if no body is present.
 */
export function extractEmailBody(message) {
  const payload = message?.data?.payload;
  if (!payload) {
    return '';
  }

  /**
   * Decodes a Gmail message part as UTF-8 text.
   *
   * @param {string} data - Base64-encoded part data.
   * @returns {string} Decoded text.
   */
  const decode = (data) => Buffer.from(data, 'base64').toString('utf8');

  /**
   * Finds the first plain-text or HTML body in a MIME subtree.
   *
   * @param {import('googleapis').gmail_v1.Schema$MessagePart} part - MIME part to search.
   * @returns {string} Body text, or an empty string if none is present.
   */
  const findTextContent = (part) => {
    // Check if this part has text content directly
    if (part.mimeType === 'text/plain' && part.body?.data) {
      return decode(part.body.data);
    }

    if (part.mimeType === 'text/html' && part.body?.data) {
      return decode(part.body.data);
    }

    // Recursively search nested parts
    if (part.parts) {
      for (const subPart of part.parts) {
        const content = findTextContent(subPart);
        if (content) {
          return content;
        }
      }
    }

    return '';
  };

  return findTextContent(payload);
}
