create table public.evere_epaper_publications (
    issue integer primary key check (issue >= 0),
    publication_date date not null,
    is_extra boolean not null,
    previews text[] not null check (cardinality(previews) between 1 and 200)
);
alter table public.evere_epaper_publications enable row level security;
grant select on public.evere_epaper_publications to anon, authenticated;
create policy evere_epaper_publications_read on public.evere_epaper_publications for select to anon, authenticated using (true);
create index evere_epaper_publications_preview_idx on public.evere_epaper_publications using gin (previews);

create policy evere_epaper_published_previews on storage.objects for select to anon, authenticated
using (bucket_id = 'evere-press' and name like '%.jpg' and exists (
    select 1 from public.evere_epaper_publications p where p.previews @> array[objects.name]
));

create function public.evere_press_finalized_previews(p_issue integer, p_publish boolean default false)
returns text[] language plpgsql security definer set search_path = ''
as $$
declare
    plan public.evere_press_issues%rowtype;
    files text[];
begin
    if not coalesce(evere_private.member_role() in ('owner','director'), false) then
        raise exception '출력하거나 송출할 권한이 없습니다.' using errcode = '42501';
    end if;
    select * into plan from public.evere_press_issues where issue = p_issue for update;
    if not found then raise exception '발행 계획을 찾을 수 없습니다.'; end if;
    perform 1 from public.evere_press_pages where issue = p_issue order by page for update;

    select array_agg(page.preview_path order by page.page) into files
      from public.evere_press_pages page
      join public.evere_press_work work using(issue,page)
      join storage.objects obj on obj.bucket_id = 'evere-press' and obj.name = page.preview_path
      where page.issue = p_issue and work.finalized_at is not null
        and coalesce(work.expires_at <= now(), true) and page.preview_path like '%.jpg';

    if cardinality(files) is distinct from plan.page_count then
        raise exception '모든 면의 강판을 완료해야 합니다.';
    end if;
    if p_publish then
        insert into public.evere_epaper_publications (issue,publication_date,is_extra,previews)
        values (p_issue,plan.publication_date,plan.is_extra,files)
        on conflict (issue) do update set publication_date = excluded.publication_date,
            is_extra = excluded.is_extra, previews = excluded.previews;
    end if;
    return files;
end;
$$;
revoke all on function public.evere_press_finalized_previews(integer,boolean) from public, anon;
grant execute on function public.evere_press_finalized_previews(integer,boolean) to authenticated;
