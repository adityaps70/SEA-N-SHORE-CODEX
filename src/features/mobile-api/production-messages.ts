import { createMessageAttachmentAccess } from '@/features/messaging/attachment-access'
import { createMessageAttachmentReadUrl, createPendingMessageAttachmentUpload, removeMessageAttachment, verifyPendingMessageAttachment } from '@/features/messaging/media'
import { validateMessageAttachmentMetadata } from '@/features/messaging/media-policy'
import { hydratedMessagingMessageDto, messagingQueriesFor } from '@/features/messaging/queries'
import { getConversationPeerFor } from '@/features/messaging/recipient-queries'
import { getRecruiterContact } from '@/features/messaging/recruiter-contact-queries'
import { messagingRepository } from '@/features/messaging/repository'
import { createProductionMessagingService } from '@/features/messaging/service'
import { createMobileMessages } from './messages'

const service = createProductionMessagingService()

export const mobileMessages = createMobileMessages({
  queriesFor: messagingQueriesFor,
  peerFor: getConversationPeerFor,
  otherReadCursor: (viewerId, conversationId) => messagingRepository.findOtherParticipantReadCursor(conversationId, viewerId),
  recruiterLine: async (conversationId, viewerId) => (await getRecruiterContact(conversationId, viewerId))?.line ?? null,
  service: {
    startDirectConversation: (actorId, targetProfileId) => service.startDirectConversation(actorId, targetProfileId),
    sendMessage: (actorId, input) => service.sendMessage(actorId, input),
    markConversationRead: (actorId, conversationId, messageId) => service.markConversationRead(actorId, conversationId, messageId),
    deleteConversationForParticipant: (actorId, conversationId) => service.deleteConversationForParticipant(actorId, conversationId),
    editMessage: (actorId, input) => service.editMessage(actorId, input),
    setMessageReaction: (actorId, messageId, emoji) => service.setMessageReaction(actorId, messageId, emoji),
    deleteMessage: (actorId, messageId) => service.deleteMessage(actorId, messageId),
  },
  findMessage: (profileId, messageId) => messagingRepository.findMessageAccessibleToParticipant(profileId, messageId),
  removeAttachment: removeMessageAttachment,
  hydrate: hydratedMessagingMessageDto,
  countUnread: (viewerId) => messagingRepository.countUnreadMessages(viewerId),
  // The website's attachment check (participant, not deleted, stored under the sender's own path for this
  // conversation), for the bearer member.
  attachment: (user, input) => createMessageAttachmentAccess({
    requireUser: async () => user,
    isAuthenticationError: () => false,
    findMessageForParticipant: (profileId, messageId) => messagingRepository.findMessageAccessibleToParticipant(profileId, messageId),
    createReadUrl: createMessageAttachmentReadUrl,
  })(input),
  attachments: {
    isParticipant: (profileId, conversationId) => messagingRepository.isParticipant(profileId, conversationId),
    createUpload: createPendingMessageAttachmentUpload,
    verify: verifyPendingMessageAttachment,
    removeIfUnreferenced: async (storagePath) => {
      if (!await messagingRepository.isAttachmentReferenced(storagePath)) await removeMessageAttachment(storagePath)
    },
    policyError: (input) => {
      const result = validateMessageAttachmentMetadata(input)
      return result.ok ? null : result.error
    },
  },
})
