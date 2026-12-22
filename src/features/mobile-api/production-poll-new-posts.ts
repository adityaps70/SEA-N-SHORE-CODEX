import { feedQueriesFor } from '@/features/feed/queries'
import { setPollVoteWithAurora } from '@/features/feed/service'
import { feedCandidateRepository } from '@/features/ranking/feed-candidates'
import { createMobilePollNewPosts } from './poll-new-posts'

/** Bearer-bound: the feed reads are for the member behind the token, and the services take that member's id. */
export const mobilePollNewPosts = createMobilePollNewPosts({
  feedQueriesFor,
  setPollVote: (actorId, postId, optionId) => setPollVoteWithAurora(actorId, postId, optionId),
  countNewPosts: (viewerId, since) => feedCandidateRepository.countNewPosts(viewerId, since),
})
