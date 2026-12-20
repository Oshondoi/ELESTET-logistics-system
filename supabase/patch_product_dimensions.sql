-- Габариты карточки WB: длина, ширина и высота упаковки в сантиметрах.
-- Литраж считается как длина × ширина × высота / 1000.
-- Уже сохранённые карточки заполняются из raw_data, если WB прислал dimensions.

alter table public.products
  add column if not exists length_cm integer,
  add column if not exists width_cm integer,
  add column if not exists height_cm integer;

alter table public.products
  add column if not exists volume_liters numeric(12, 3)
  generated always as (
    case
      when length_cm > 0 and width_cm > 0 and height_cm > 0
        then round((length_cm::numeric * width_cm * height_cm) / 1000, 3)
      else null
    end
  ) stored;

update public.products
set
  length_cm = case
    when raw_data #>> '{dimensions,length}' ~ '^-?[0-9]+$'
      then (raw_data #>> '{dimensions,length}')::integer
    else length_cm
  end,
  width_cm = case
    when raw_data #>> '{dimensions,width}' ~ '^-?[0-9]+$'
      then (raw_data #>> '{dimensions,width}')::integer
    else width_cm
  end,
  height_cm = case
    when raw_data #>> '{dimensions,height}' ~ '^-?[0-9]+$'
      then (raw_data #>> '{dimensions,height}')::integer
    else height_cm
  end
where raw_data ? 'dimensions';

notify pgrst, 'reload schema';
