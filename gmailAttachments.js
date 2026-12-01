/**
 * @typedef {import('googleapis').gmail_v1.Schema$MessagePart} GmailPart
 */

/**
 * Finds the first PDF with inline data or an attachment ID in a Gmail MIME tree.
 *
 * @param {GmailPart | null} [part] - MIME part to search.
 * @returns {GmailPart | null} The matching part, or null if none is found.
 */
function findPdfPart(part) {
  if (!part) {
    return null;
  }
  const isPdf = part.mimeType === 'application/pdf' || /\.pdf$/i.test(part.filename);
  if (isPdf && (part.body?.attachmentId || part.body?.data)) {
    return part;
  }

  for (const child of part.parts || []) {
    const pdf = findPdfPart(child);
    if (pdf) {
      return pdf;
    }
  }
  return null;
}

/**
 * Returns the first PDF attachment with its original bytes.
 *
 * @param {{data?: import('googleapis').gmail_v1.Schema$Message}} message - Gmail message response.
 * @param {import('googleapis').gmail_v1.Gmail} gmail - Gmail API client.
 * @returns {Promise<{data: Buffer, filename: string} | null>} Attachment details, or null if unavailable.
 */
export async function extractPdfAttachment(message, gmail) {
  const part = findPdfPart(message?.data?.payload);
  if (!part) {
    return null;
  }

  const { attachmentId, data } = part.body;
  const encoded = attachmentId
    ? (await gmail.users.messages.attachments.get({ userId: 'me', messageId: message.data.id, id: attachmentId })).data
        .data
    : data;
  if (!encoded) {
    return null;
  }

  return { data: Buffer.from(encoded, 'base64url'), filename: part.filename || 'attachment.pdf' };
}
