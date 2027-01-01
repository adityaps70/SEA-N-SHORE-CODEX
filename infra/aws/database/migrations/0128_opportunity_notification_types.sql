-- Opportunities, phase 1 (Dec 2026): the in-app notification types of the section. Each value is on its own because a
-- new enum value cannot be used in the transaction that adds it; the tables follow in 0129.
--
-- 1. opportunity_interest_received: a member asked about a listing (to the business).
-- 2. opportunity_interest_accepted / opportunity_interest_declined: the business answered (to the member).
-- 3. opportunity_listing_approved / opportunity_changes_requested / opportunity_listing_rejected /
--    opportunity_listing_taken_down: Sea N Shore decided on a listing (to the organization's owners and administrators).
--
-- Numbered 0128: 0126 is reserved for join, approval and removal notifications.
--
-- The section ships switched off (site setting "opportunities"). Until this is applied nothing writes these types.
--
-- Additive and safe to run more than once. No existing row changes. An enum value cannot be removed; an unused one is
-- harmless.
-- statement-breakpoint
alter type public.network_notification_type add value if not exists 'opportunity_interest_received';
-- statement-breakpoint
alter type public.network_notification_type add value if not exists 'opportunity_interest_accepted';
-- statement-breakpoint
alter type public.network_notification_type add value if not exists 'opportunity_interest_declined';
-- statement-breakpoint
alter type public.network_notification_type add value if not exists 'opportunity_listing_approved';
-- statement-breakpoint
alter type public.network_notification_type add value if not exists 'opportunity_changes_requested';
-- statement-breakpoint
alter type public.network_notification_type add value if not exists 'opportunity_listing_rejected';
-- statement-breakpoint
alter type public.network_notification_type add value if not exists 'opportunity_listing_taken_down';
