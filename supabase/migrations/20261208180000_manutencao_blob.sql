-- Controle da manutenção do armazenamento antigo (Vercel Blob).
-- Guarda quando foi a última tentativa (para não consultar o Blob a cada sincronização, o que esgotou
-- a cota do plano) e se a importação das visitas e a cópia das fotos para o Supabase Storage terminaram.
create or replace function public.manutencao_blob() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce((select estado from public.app_estado where chave = 'manutencao_blob'), '{}'::jsonb)
$$;

create or replace function public.marcar_manutencao_blob(info jsonb) returns void
language sql security definer set search_path = '' as $$
  insert into public.app_estado (chave, estado, rev) values ('manutencao_blob', coalesce(info, '{}'::jsonb), 1)
  on conflict (chave) do update set estado = excluded.estado, rev = public.app_estado.rev + 1, atualizado_em = now()
$$;

revoke all on function public.manutencao_blob(), public.marcar_manutencao_blob(jsonb) from public, anon, authenticated;
grant execute on function public.manutencao_blob(), public.marcar_manutencao_blob(jsonb) to anon, authenticated, service_role;
