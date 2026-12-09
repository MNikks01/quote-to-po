import { z } from "zod";

const common = {
  /** The provider's message id (Gmail/IMAP Message-ID, WhatsApp wamid): a redelivery with the same id is ignored. */
  messageId: z.string().trim().min(1).max(300),
  text: z.string().trim().min(1).max(20_000),
  receivedAt: z.iso.datetime({ offset: true }).optional(),
  /** Set when the forwarder already knows which RFQ the reply is for (a reply-to address per RFQ, say). */
  rfqId: z.number().int().positive().optional(),
};

export const EmailIn = z.object({
  ...common,
  from: z.email().max(320),
  fromName: z.string().trim().max(200).default(""),
  subject: z.string().trim().max(500).default(""),
});

export const WhatsappIn = z.object({
  ...common,
  from: z.string().regex(/^\+?\d{8,15}$/, "an E.164 phone number"),
  profileName: z.string().trim().max(200).default(""),
});

export const MessageStatus = z.enum(["queued", "running", "quoted", "needs_review", "failed"]);
export const MessageListQuery = z.object({ status: MessageStatus.optional() });
export const Assign = z.object({ rfqId: z.number().int().positive() });
