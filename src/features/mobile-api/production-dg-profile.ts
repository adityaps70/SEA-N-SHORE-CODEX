import { profileDocumentRepository } from '@/features/profiles/profile-document-repository'
import {
  canHoldDgProfile,
  confirmDgProfileUploadForProfile,
  createDgProfileDownloadForViewer,
  getOwnDgProfileDocument,
  prepareDgProfileUploadForProfile,
  removeDgProfileDocumentForProfile,
} from '@/features/profiles/profile-document-service'
import { createMobileDgProfile } from './dg-profile'

/** Mobile app (API v1): the DG profile document routes, with the website's document service for the bearer member. */
export const mobileDgProfile = createMobileDgProfile({
  async canHold(profileId) {
    const owner = await profileDocumentRepository.getOwner(profileId)
    return owner ? canHoldDgProfile(owner) : false
  },
  getOwn: getOwnDgProfileDocument,
  prepareUpload: prepareDgProfileUploadForProfile,
  confirmUpload: confirmDgProfileUploadForProfile,
  remove: removeDgProfileDocumentForProfile,
  download: createDgProfileDownloadForViewer,
})
