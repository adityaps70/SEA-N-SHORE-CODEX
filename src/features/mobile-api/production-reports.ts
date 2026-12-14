import { parseReport, submitReport } from '@/features/moderation/report-content'
import { createMobileReports } from './reports'

export const mobileReports = createMobileReports({ parse: parseReport, submit: (reporterId, report) => submitReport(reporterId, report) })
