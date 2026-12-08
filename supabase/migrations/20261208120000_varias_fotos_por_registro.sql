-- Várias fotos por registro.
-- O app passa a enviar r.photos (lista de fotos); r.photo continua sendo a 1ª foto
-- (compatibilidade com versões antigas do app e com a coluna foto_url).

-- lista das fotos (URLs) de um registro do app
create or replace function public._fotos(r jsonb) returns text[]
language sql immutable set search_path = '' as $$
  select coalesce(array(
    select u from jsonb_array_elements_text(
      case when jsonb_typeof(r->'photos') = 'array' then r->'photos'
           when coalesce(r->>'photo', '') <> '' then jsonb_build_array(r->>'photo')
           else '[]'::jsonb end) u
    where u <> ''), '{}')
$$;

alter table public.registros add column if not exists fotos_urls text[] not null default '{}';

-- mescla de registros: por id, o de maior ts vence; empate: o que tem menos fotos ainda não enviadas
create or replace function public._mesclar_recs(a jsonb, b jsonb, del jsonb) returns jsonb
language sql immutable set search_path = '' as $$
  select coalesce(jsonb_agg(r order by public._ts(r->'ts'), r->>'id'), '[]'::jsonb)
  from (
    select distinct on (r->>'id') r
    from (
      select r, 0 as src from jsonb_array_elements(public._arr(a)) r
      union all
      select r, 1 from jsonb_array_elements(public._arr(b)) r
    ) x
    where jsonb_typeof(r) = 'object' and coalesce(r->>'id', '') <> ''
      and not (public._arr(del) ? (r->>'id'))
    order by r->>'id',
             public._ts(r->'ts') desc,
             (select count(*) from unnest(public._fotos(r)) u where u like 'data:%'),
             cardinality(public._fotos(r)) desc,
             src
  ) y
$$;

-- espelha uma visita nas tabelas normalizadas (agora com todas as fotos em fotos_urls)
create or replace function public._espelhar_visita(p_vid text, st jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_obra text := nullif(trim(st#>>'{visit,obra}'), '');
  v_data date;
begin
  begin v_data := nullif(st#>>'{visit,data}', '')::date; exception when others then v_data := null; end;
  update public.visitas set
    obra = coalesce(v_obra, ''),
    obra_id = (select o.id from public.obras o where lower(o.nome) = lower(v_obra) limit 1),
    data = v_data,
    responsavel = coalesce(st#>>'{visit,resp}', ''),
    acompanhante = coalesce(st#>>'{visit,acomp}', ''),
    encerrada_em = case when public._ts(st->'closed') > 0 then to_timestamp(public._ts(st->'closed') / 1000) end,
    modificada_em = case when public._ts(st->'mt') > 0 then to_timestamp(public._ts(st->'mt') / 1000) end
  where vid = p_vid;

  delete from public.registros r
   where r.vid = p_vid
     and not exists (select 1 from jsonb_array_elements(st->'recs') x where x->>'id' = r.id);

  insert into public.registros as r (vid, id, item, item_chave, classificacao, descricao, local, recomendacao,
                                     responsavel, acompanhar, foto_url, fotos_urls, registrado_em)
  select p_vid, x->>'id', x->>'item',
         (select i.chave from public.checklist_itens i where i.chave = x->>'item'),
         (select c.codigo from public.classificacoes c where c.codigo = case when x->>'cls' = 'ate' then 'mel' else x->>'cls' end),
         coalesce(x->>'desc', ''), coalesce(x->>'loc', ''), coalesce(x->>'rec', ''), coalesce(x->>'resp', ''),
         coalesce((x->>'follow')::boolean, false),
         f.urls[1],
         f.urls,
         case when public._ts(x->'ts') > 0 then to_timestamp(public._ts(x->'ts') / 1000) end
    from jsonb_array_elements(st->'recs') x
    cross join lateral (select coalesce(array(select u from unnest(public._fotos(x)) u where u like 'http%'), '{}') as urls) f
  on conflict (vid, id) do update set
    item = excluded.item, item_chave = excluded.item_chave, classificacao = excluded.classificacao,
    descricao = excluded.descricao, local = excluded.local, recomendacao = excluded.recomendacao,
    responsavel = excluded.responsavel, acompanhar = excluded.acompanhar, foto_url = excluded.foto_url,
    fotos_urls = excluded.fotos_urls, registrado_em = excluded.registrado_em, excluido_em = null;
end $$;

revoke all on function public._fotos(jsonb) from public, anon, authenticated;

-- preenche fotos_urls dos registros já existentes
update public.registros set fotos_urls = array[foto_url] where foto_url is not null and fotos_urls = '{}';
