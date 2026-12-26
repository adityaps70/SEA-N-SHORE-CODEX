/**
 * Opportunities, phase 1: every word Sea N Shore says in this section, in one file for the lawyer's review.
 *
 * The four owner-approved lines come first. Apart from them, Sea N Shore's own wording here never uses "invest",
 * "investor", "guaranteed" or "returns" (wording.contract.test.ts). What a business writes in its listing is its own.
 *
 * Changing OPPORTUNITY_NOTICE needs a new OPPORTUNITY_NOTICE_VERSION: each request stores the version and the text the
 * member accepted.
 */

export const OPPORTUNITIES_NAME = 'Opportunities'
export const OPPORTUNITIES_MENU_DESCRIPTION = 'Franchise and partnership listings'

/** On every listing, and accepted by a member before a request is sent. */
export const OPPORTUNITY_NOTICE =
  "This is not a public offer or an offer of shares. Figures are the business's own estimates. Any deal is made directly between you and the business. Sea N Shore is not a party to it and is not responsible for it."
export const OPPORTUNITY_NOTICE_VERSION = '2026-12-24'

export const CHECKED_BADGE = 'Checked by Sea N Shore'
/** Under the badge. */
export const CHECKED_BADGE_NOTE =
  "We checked the company's registration and documents. We have not checked the business results or the returns."

/** The tick box on the listing form. */
export const NOT_AN_OFFER_CONFIRMATION = 'This is a business opportunity, not an offer of shares or an investment.'

/** The listing fields, in the order the form and the listing page show them. */
export const FIELD_LABELS = {
  opportunityType: 'Type',
  title: 'Title',
  summary: 'Short summary',
  sector: 'Sector',
  regions: 'Cities or regions offered',
  contactProfileId: 'Founder or contact person',
  trackRecord: 'Track record',
  partnerGets: 'What the partner gets',
  joiningFeeFrom: 'Joining fee, from',
  joiningFeeTo: 'Joining fee, to',
  setupCostFrom: 'Set-up cost, from',
  setupCostTo: 'Set-up cost, to',
  yearlyCostFrom: 'Yearly running cost, from',
  yearlyCostTo: 'Yearly running cost, to',
  moneyNote: 'Note about the money',
  earningsModel: 'Earnings model',
  launchSteps: 'Steps from first call to launch',
  cin: 'Company registration number (CIN)',
  llpin: 'LLP identification number (LLPIN)',
  gstin: 'GST number',
  registrationKind: 'Type of registration',
  registrationType: 'Name of the registration',
  registrationNumber: 'Registration number',
  certificate: 'Registration certificate',
  documents: 'Documents',
  notAnOfferConfirmed: 'Confirmation',
} as const

export const MONEY_LABELS = { joiningFee: 'Joining fee', setupCost: 'Set-up cost', yearlyCost: 'Yearly running cost' } as const

export const FIELD_HINTS = {
  summary: 'One or two sentences. Shown in the list.',
  regions: 'One city or region per line, for example Kochi. Up to 20.',
  contactProfileId: 'A member of your organization. Members see their name.',
  trackRecord: 'How long you have been in business, how many locations or partners you have, and what you have done so far.',
  partnerGets: 'For example the brand, training, equipment, supply or support.',
  money: 'Whole rupees. Leave a box empty if it does not apply.',
  earningsModel: 'How the partner earns money. Do not promise an amount.',
  launchSteps: 'One step per line, from the first call to the opening day.',
  registration: 'Choose one. Only Sea N Shore’s reviewers and your organization’s owners and administrators see it.',
  registrationType: 'For example Udyam, or partnership firm registration.',
  registrationNumber: 'As printed on the certificate. Never an Aadhaar or PAN number.',
  certificate: 'One PDF, up to 10 MB: the certificate for the registration you chose. Only Sea N Shore’s reviewers can open it.',
  documents: 'Up to 3 PDF files, 10 MB each. They stay private unless you choose “Show to members”.',
  /** By the certificate and the documents: Sea N Shore never asks for a person's identity papers here. */
  noIdentityPapers: 'Please don’t upload Aadhaar, PAN or passport copies. We don’t need them.',
} as const

export const BROWSE_COPY = {
  eyebrow: 'Business',
  intro: 'Franchise and partnership opportunities from verified organizations. Sea N Shore checks each listing before it goes live.',
  emptyTitle: 'No opportunities yet.',
  emptyText: 'New listings appear here once Sea N Shore has checked them.',
  noMatchTitle: 'Nothing matches these filters.',
  noMatchText: 'Try another sector, city or amount.',
  loadFailed: 'Opportunities could not be loaded. Refresh the page in a minute.',
  noFigures: 'No figures given',
  moneyFilterHint: 'Counts the lowest joining fee plus the lowest set-up cost. Listings without figures are left out.',
  featured: 'Featured',
  accountLimited: 'Your account is restricted right now, so opportunities can’t be shown.',
} as const

/** "List your business" on the Opportunities page: for every active member. */
export const LIST_BUSINESS_COPY = {
  button: 'List your business',
  chooseTitle: 'Which organization is it for?',
  chooseText: 'Choose the organization that offers the opportunity.',
  verified: 'Verified',
  notVerified: 'Not verified yet',
  registerAnother: 'Register another organization',
  noneTitle: 'Register your organization first',
  noneText: 'Any registered business can list a franchise, partnership or dealership opportunity here, not only marine businesses.',
  steps: [
    'Register your organization. Registering is free.',
    'Sea N Shore verifies your organization first.',
    'Then write your listing. Sea N Shore checks it before members see it.',
  ],
  register: 'Register your organization',
} as const

/** The rule for "I'm interested", in the member's words. Shown when a member who cannot apply yet presses the button. */
export const APPLY_COPY = {
  title: 'Applying needs the yearly plan',
  rule: 'Everyone can read the listings. Sending a request to a business is part of the yearly Creator Pro plan. The monthly plan, a free trial and Organization Pro don’t include it.',
  /** One step for each plan a member can be on, with the words of the button to the billing page. */
  steps: {
    choose: { text: 'Choose the yearly price on the next page. You can apply once the first yearly payment has been taken.', link: 'Get the yearly plan' },
    /** From 1 January 2027 a new member's first plan starts with the free trial. */
    trialFirst: { text: 'Choose the yearly price on the next page. It starts with your free trial, and you can apply once the first yearly payment has been taken.', link: 'Get the yearly plan' },
    monthly: { text: 'You are on the monthly plan. Switch to yearly on the next page. You can apply as soon as your yearly auto-pay is approved. The yearly payment is taken when the month you paid for ends.', link: 'Switch to yearly' },
    monthlyUnpaid: { text: 'Your first monthly payment has not been taken yet. After it, switch to yearly, and you can apply as soon as your yearly auto-pay is approved.', link: 'See my plan' },
    monthlyEnding: { text: 'Turn auto-renew back on with the yearly price on the next page. You can apply as soon as your yearly auto-pay is approved. The yearly payment is taken when the month you paid for ends.', link: 'Get the yearly plan' },
    yearlyApproved: { text: (date: string | null) => `Your yearly auto-pay is set up. You can apply once the first yearly payment has been taken${date ? `, due on ${date}` : ''}.`, link: 'See my plan' },
    trialRunning: { text: (date: string | null) => `You are on the free trial. You can switch to yearly after its first payment${date ? ` on ${date}` : ''}.`, link: 'See my plan' },
    other: { text: 'You can see your plan and what you can change on the next page.', link: 'See my plan' },
  },
  documents: (count: number) => `${count === 1 ? '1 document' : `${count} documents`}. Members on the yearly Creator Pro plan can open ${count === 1 ? 'it' : 'them'}.`,
} as const

export const INTEREST_COPY = {
  button: 'I’m interested',
  title: 'Tell the business you’re interested',
  intro: 'The business sees your name, your profile and your note. If it accepts, a conversation opens in Messages.',
  noteLabel: 'Note to the business',
  notePlaceholder: 'For example: which city you have in mind and when you would like to start.',
  acceptNotice: 'I have read this notice.',
  send: 'Send request',
  sent: 'Your request was sent. The business will answer here on Sea N Shore.',
  waiting: 'Request sent. Waiting for the business.',
  accepted: 'The business accepted your request.',
  openConversation: 'Open the conversation',
  askAgain: (date: string | null) => `The business did not take your last request forward. You can ask again after ${date ?? '30 days'}.`,
  ownOrganization: 'This is your organization’s listing.',
} as const

export const REQUESTS_COPY = {
  title: 'My requests',
  intro: 'The opportunities you asked about, and what the business answered.',
  emptyTitle: 'You haven’t asked about an opportunity yet.',
  emptyText: 'Open a listing and tap “I’m interested” to send your first request.',
  /** A restricted account still sees the state of its requests, without the listing. */
  hiddenListing: 'Your account is restricted right now, so listing details aren’t shown.',
  listingGone: 'This listing is no longer open.',
  status: { waiting: 'Waiting', accepted: 'Accepted', declined: 'Not taken forward', withdrawn: 'Withdrawn' },
  statusText: {
    waiting: 'The business has not answered yet.',
    accepted: 'You can write to each other in Messages.',
    declined: 'Thank you for your interest. The business will not take this request forward.',
    withdrawn: 'You withdrew this request.',
  },
} as const

export const BUSINESS_COPY = {
  title: 'Opportunities',
  intro: 'List a franchise, partnership or dealership opportunity. Sea N Shore checks each listing before members see it.',
  notVerified: 'Listings open once Sea N Shore has verified this organization.',
  emptyTitle: 'No listings yet.',
  emptyText: 'Save a draft first. Nothing is shown to members until Sea N Shore has checked it.',
  saveFirstCertificate: 'Save the draft first, then add the certificate here.',
  saveFirst: 'Save the draft first, then add your documents here.',
  editNote: 'Members keep seeing the approved version until Sea N Shore has checked your changes. The end date stays the same.',
  hiddenContact: 'Members can’t see this listing now: its contact person is no longer an active member of your organization. Choose another one and send it for review.',
  /** The place kept for a listing fee. Phase 1 takes no payment and shows no amount. */
  feeTitle: 'Listing fee',
  feeText: 'No payment is taken on this page. Sea N Shore will tell you before a listing fee ever applies.',
  requestsTitle: 'Interested members',
  requestsEmpty: 'Nobody has asked about this listing yet.',
  sharesRefused: 'Listings that ask for money in exchange for shares or a stake are refused.',
} as const

export const LISTING_STATUS_LABELS = {
  draft: 'Draft',
  submitted: 'Waiting for review',
  changes_requested: 'Changes requested',
  rejected: 'Rejected',
  approved: 'Live',
  paused: 'Paused',
  expired: 'Expired',
  closed: 'Closed',
  taken_down: 'Taken down by Sea N Shore',
} as const

/** The link to the site's own support form (Contact us), on My requests and by the interested members. */
export const HELP_COPY = {
  link: 'Get help from Sea N Shore',
  text: 'We help with matters inside Sea N Shore, such as requests, messages and reports, not with the deal itself.',
} as const

export const REPORT_COPY = {
  title: 'Report this opportunity',
  intro: 'Sea N Shore’s administrators review each report. Reporting does not remove the listing by itself.',
  sent: 'Report sent. Thank you for telling us.',
  reasons: {
    misleading: 'The information looks wrong or misleading',
    asks_for_shares: 'It asks for money in exchange for shares or a stake',
    scam: 'It looks like a scam',
    not_the_business: 'It is not posted by the real business',
    other: 'Something else',
  },
} as const

export const REVIEW_COPY = {
  title: 'Opportunities',
  intro: 'Check each listing before members see it. All four checks must be ticked to approve.',
  warningTitle: 'This listing may ask for money in exchange for shares. Read it carefully.',
  warningText: 'Words found in the listing:',
  safetyWarning: 'The safety filter marked this text for a closer look.',
  checklist: {
    registration: 'Registration checked against its certificate',
    identity: 'Founder or contact person checked: Sea N Shore profile and role in the organization',
    documents: 'Documents checked',
    notPublicOffer: 'Not a public offer',
  },
  endDateKept: 'Approving these changes keeps this end date. A new period of 3 or 6 months starts only with a first approval, or after the listing has expired.',
  newPeriod: 'The period starts when you approve. Later edits keep the same end date until the listing expires.',
  contactTitle: 'Founder or contact person',
  contactGone: 'This person is no longer an active member of the organization.',
  openProfile: 'Open their profile',
  needMore: 'Need more proof? Choose “Ask for changes” and say what is missing. Never ask for Aadhaar, PAN or passport copies.',
} as const

/** Notification texts. The member's ones never name the listing. */
export const NOTIFICATION_COPY = {
  interestReceived: (title: string | null) => `A member is interested in ${title ? `“${title}”` : 'your listing'}. Accept or decline the request.`,
  interestAccepted: 'A business accepted your Opportunities request. You can now write to each other in Messages.',
  interestDeclined: 'Thank you for your interest. The business will not take your Opportunities request forward.',
  listingApproved: (title: string | null) => `Sea N Shore checked ${title ? `“${title}”` : 'your listing'}. Members can now see it.`,
  changesRequested: (title: string | null) => `Sea N Shore needs changes to ${title ? `“${title}”` : 'your listing'}. See the reason and send it again.`,
  listingRejected: (title: string | null) => `Sea N Shore could not accept ${title ? `“${title}”` : 'your listing'}. See the reason.`,
  listingTakenDown: (title: string | null) => `Sea N Shore took down ${title ? `“${title}”` : 'your listing'}. See the reason.`,
} as const

/** Above the first message of a conversation opened by accepting a request. */
export const CONVERSATION_LINE = {
  member: 'Opened because the business accepted your Opportunities request',
  business: 'Opened because you accepted their Opportunities request',
} as const

/** Everything an action may refuse with, in plain words. */
export const ERROR_COPY = {
  unavailable: 'This page isn’t available right now.',
  signed_out: 'Please sign in again to continue.',
  failed: 'Something went wrong and nothing was changed. Please try again.',
  not_found: 'This listing is no longer available.',
  not_allowed: 'Only the owners and administrators of a verified organization can do this.',
  account_limited: 'Your account is restricted right now, so you can’t do this.',
  yearly_needed: 'Applying needs the yearly Creator Pro plan. A free trial, the monthly plan and Organization Pro don’t include it.',
  not_editable: 'This listing can’t be edited while it is being reviewed. Take it back first.',
  listing_closed: 'This listing is closed, so it can’t be changed.',
  too_many_listings: 'Your organization has reached the number of listings it can have. Close or delete one first.',
  incomplete: 'Some information is missing. Please correct the highlighted fields.',
  registration_later: 'This type of registration can’t be saved yet. Please use the CIN or the GST number for now.',
  contact_not_member: 'Choose a contact person who is an active member of your organization.',
  content_blocked: 'This text can’t be published. Please remove threats, abuse or requests for passwords and codes.',
  nothing_to_submit: 'There is nothing to send for review.',
  document_limit: 'You can add up to 3 documents.',
  certificate_exists: 'The registration certificate is already here. Remove it first to add another one.',
  document_invalid: 'Add a PDF file of 10 MB or less.',
  document_not_pdf: 'This file is not a real PDF. Save it as a PDF and add it again.',
  document_unavailable: 'The file could not be uploaded. Please try again.',
  notice_needed: 'Please read and accept the notice first.',
  own_organization: 'You can’t send a request to your own organization.',
  already_open: 'You already have an open request for this listing.',
  declined_recently: 'The business did not take your last request forward. You can ask about this listing again 30 days after its answer.',
  daily_limit: 'You can send up to 10 requests a day. Please try again tomorrow.',
  request_answered: 'This request was already answered.',
  request_withdrawn: 'The member withdrew this request.',
  member_unavailable: 'This member is no longer available.',
  member_blocked: 'You can’t open a conversation with this member, because one of you has blocked the other.',
  member_messages_off: 'This member doesn’t accept messages right now (“Who can message me” is set to Nobody), so no conversation can open. The request stays open.',
  reason_needed: 'Write a reason. The business will read it.',
  checklist_needed: 'Tick all four checks to approve the listing.',
  review_changed: 'This listing changed after you opened it. Reload the page and check it again.',
  organization_not_ready: 'This organization is closed or no longer verified, so its listing can’t go live.',
  already_reported: 'You already reported this listing. We are looking at it.',
} as const
export type OpportunityErrorCode = keyof typeof ERROR_COPY

/** By the certificate when a listing is sent for review without it. */
export const CERTIFICATE_MISSING = 'Add the registration certificate.'

/** The choice of registration on the listing form, and what is wrong with the number. */
export const REGISTRATION_KIND_LABELS = { cin: 'CIN (company)', llpin: 'LLPIN (LLP)', gstin: 'GST number', other: 'Another government registration' } as const
export const REGISTRATION_ERRORS = {
  missing: 'Add the number of one registration.',
  cin: 'Check the CIN: it has 21 letters and digits, for example U00000XX0000XXX000000.',
  llpin: 'Check the LLPIN: it has 3 letters and 4 digits, for example AAA-0000.',
  gstin: 'Check the GST number: it has 15 letters and digits.',
  typeMissing: 'Write which registration this is.',
  typeInvalid: 'Use only letters, digits and simple punctuation.',
  numberMissing: 'Add the registration number.',
  numberInvalid: 'Check the registration number: use letters, digits, spaces and / - . ( ) only.',
  identity: 'Aadhaar and PAN are not accepted. Give a registration of the business instead.',
  useGst: 'This is a GST number. Choose “GST number” above.',
} as const
