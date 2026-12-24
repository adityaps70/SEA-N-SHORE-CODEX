-- Sign in with Apple for the staff test build (mobile session, Dec 2026): staff builds of the app are a second bundle
-- id, net.seanshore.app.preview, grouped under the store app's App ID, so the same key and the same Apple user id serve
-- both. Apple binds an authorization code and its refresh token to the bundle id the sign-in came from: the token
-- exchange at sign-in and the revocation when the account is deleted must name that same one.
--
-- public.apple_sign_ins.apple_client_id records it: the bundle id the identity token was issued for. Existing rows
-- (none are expected: Apple sign-in has not been switched on) take the store app's, which is what they were issued for.
--
-- Numbered 0127: 0124 (app push), 0125 (test accounts) and 0126 (join/approval/removal notifications) are reserved.
-- Needs 0123 (public.apple_sign_ins).
--
-- Until it is applied, Apple sign-in answers "not available" (the app shows no Apple button), and the account deletion
-- still removes the rows and revokes their tokens as the store app's.
--
-- Additive and safe to run more than once: one statement adds the column with its check only if the column is missing.
-- The default is a constant (a catalog change; no row is rewritten); the check reads the small table once.
-- Reversible: drop the column (its check goes with it).
-- statement-breakpoint
alter table public.apple_sign_ins
  add column if not exists apple_client_id text not null default 'net.seanshore.app'
    constraint apple_sign_ins_client_id_check check (apple_client_id in ('net.seanshore.app', 'net.seanshore.app.preview'));
