-- Only validate device changes so historical orders can still progress.
create function public.require_device_model_color() returns trigger
language plpgsql set search_path = '' as $$
begin
  if coalesce(new.model, '') !~ '[^[:space:]]' then
    raise exception 'Informe o modelo do equipamento.';
  end if;
  if coalesce(new.color, '') !~ '[^[:space:]]' then
    raise exception 'Informe a cor do equipamento.';
  end if;
  return new;
end;
$$;
revoke all on function public.require_device_model_color() from public, anon, authenticated;
create trigger require_device_model_color before insert or update of model, color
on public.work_orders for each row execute function public.require_device_model_color();
