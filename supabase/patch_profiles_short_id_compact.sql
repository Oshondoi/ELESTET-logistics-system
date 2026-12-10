-- One-time compact of profile short ids.
-- Surviving profiles keep their current order and become 1..N.
-- The sequence is set to N, so the next registration receives N+1.
-- Freed numbers are not reused. Re-running is safe: an already compact list stays the same.

begin;

lock table public.profiles in share row exclusive mode;

create temp table _profile_renumber on commit drop as
select user_id,
       row_number() over (order by short_id) as new_id
from public.profiles
where short_id is not null;

update public.profiles
set short_id = -short_id
where short_id > 0;

update public.profiles profile
set short_id = renumber.new_id
from _profile_renumber renumber
where profile.user_id = renumber.user_id;

select setval(
  'public.profiles_short_id_seq',
  (select count(*) from public.profiles where short_id is not null),
  true
);

commit;
