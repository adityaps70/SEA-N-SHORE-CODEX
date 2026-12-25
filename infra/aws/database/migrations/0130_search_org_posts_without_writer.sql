-- Search: an organization's posts are no longer found by the name of the member who wrote them (Dec 2026).
-- Organizations post as the organization (posts.company_id, 0044); the member who wrote the post stays in
-- posts.author_id for moderation and notifications only. Their name must never be findable or shown to ordinary
-- members. 0085's public.search_refresh_posts indexed the author's name for every post, so a search for the writer's
-- name found the organization's posts. The result already shows the organization's name (display_name is
-- coalesce(c.name, author.full_name)); only the indexed words change.
--
-- 1. public.search_refresh_posts: the same definition as 0085, except that the author's name is indexed only for a
--    post without company_id (a member's own post). An organization's post indexes the organization's name only.
-- 2. public.search_on_profile: the same definition as 0085, except that a member's name change re-indexes only their
--    own posts (company_id is null); an organization's post no longer holds that name.
-- 3. Re-indexes the existing organization posts once, through the function itself (as 0085's own backfill did).
--
-- Needs 0085 (public.search_documents, public.search_refresh_posts, public.search_on_profile and its trigger).
-- Numbered 0130: 0128 and 0129 are reserved by other open work.
--
-- Changes no table, no column, no trigger, no grant and no member data: the only rows written are the
-- public.search_documents rows (the derived search index) of organization posts. Safe to run more than once
-- (create or replace; the re-index is an upsert that gives the same result each time). Reversible: run 0085's two
-- function definitions again, then the same re-index.
-- statement-breakpoint
create or replace function public.search_refresh_posts(ids uuid[]) returns void
language sql
as $$
  insert into public.search_documents as d (kind, entity_id, display_name, normalized_name, subtitle, tsv, visibility, owner_id, org_id, group_id, source_created_at, updated_at)
  select 'post', ref.id, coalesce(coalesce(c.name, author.full_name), ''), '',
         left(regexp_replace(coalesce(p.body, ''), '\s+', ' ', 'g'), 200),
         setweight(to_tsvector('english', coalesce(p.body, '')), 'A')
           || setweight(to_tsvector('simple', concat_ws(' ', case when p.company_id is null then author.full_name end, c.name)), 'B')
           || setweight(to_tsvector('simple', coalesce((select string_agg(h.tag, ' ') from public.post_hashtags ph join public.hashtags h on h.id = ph.hashtag_id where ph.post_id = ref.id), '')), 'A'),
         case when p.id is not null and p.deleted_at is null and p.post_type <> 'repost' and btrim(coalesce(p.body, '')) <> '' then p.audience else 'hidden' end,
         p.author_id, p.company_id, p.group_id, p.created_at, now()
  from unnest(ids) as ref(id)
  left join public.posts p on p.id = ref.id
  left join public.profiles author on author.id = p.author_id
  left join public.companies c on c.id = p.company_id
  on conflict (kind, entity_id) do update set
    display_name = excluded.display_name, subtitle = excluded.subtitle, tsv = excluded.tsv, visibility = excluded.visibility,
    owner_id = excluded.owner_id, org_id = excluded.org_id, group_id = excluded.group_id,
    source_created_at = coalesce(excluded.source_created_at, d.source_created_at), updated_at = now()
$$;
-- statement-breakpoint
create or replace function public.search_on_profile() returns trigger
language plpgsql
as $$
begin
  if tg_op = 'DELETE' then
    perform public.search_refresh_people(array[old.id]);
    return null;
  end if;
  perform public.search_refresh_people(array[new.id]);
  if tg_op = 'UPDATE' and new.full_name is distinct from old.full_name then
    perform public.search_refresh_posts(array(select id from public.posts where author_id = new.id and company_id is null and deleted_at is null and post_type <> 'repost'));
  end if;
  return null;
end
$$;
-- statement-breakpoint
select public.search_refresh_posts(array(select id from public.posts where company_id is not null and post_type <> 'repost'));
