import { accountExportDownload } from '@/features/account-export/download'
import { createMobileDataExport } from './data-export'

/** Bearer-bound: the export is built for the member behind the app's token (never the cookie session). */
export const mobileDataExport = createMobileDataExport({
  download: (member, format) => accountExportDownload(member, format),
})
