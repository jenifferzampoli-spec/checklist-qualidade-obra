-- Sincronização do app (PWA) com o banco.
-- O app envia o estado completo de cada visita; o banco mescla com o que já tem
-- (mesma regra do app: registro mais recente vence, exclusões são somadas) e
-- guarda tanto o estado completo (visitas.estado) quanto as tabelas normalizadas
-- (visitas / registros / obras / responsaveis) para consultas e relatórios.

-- ---------- ajustes de esquema ----------
alter table public.visitas
  add column if not exists estado jsonb,
  add column if not exists rev bigint not null default 0;

-- registros: id do app é único só dentro da visita; item guardado como veio do app
alter table public.registros drop constraint if exists registros_pkey;
alter table public.registros add constraint registros_pkey primary key (vid, id);
alter table public.registros add column if not exists item text;
alter table public.registros alter column item_chave drop not null;
alter table public.registros alter column classificacao drop not null;

-- cadastros (obras / responsáveis) com o identificador do app
alter table public.obras
  add column if not exists cid text unique,
  add column if not exists mt bigint not null default 0;
alter table public.responsaveis
  add column if not exists cid text unique,
  add column if not exists mt bigint not null default 0;

-- estado sincronizado de itens que não são visitas (cadastro) e controle interno
create table if not exists public.app_estado (
  chave text primary key,
  estado jsonb not null default '{}'::jsonb,
  rev bigint not null default 0,
  atualizado_em timestamptz not null default now()
);
alter table public.app_estado enable row level security;

create index if not exists registros_item_chave_idx on public.registros (item_chave);
create index if not exists registros_classificacao_idx on public.registros (classificacao);
create index if not exists visitas_obra_id_idx on public.visitas (obra_id);

-- ---------- funções auxiliares ----------
create or replace function public._ts(v jsonb) returns numeric
language sql immutable set search_path = '' as $$
  select case when jsonb_typeof(v) = 'number' then (v #>> '{}')::numeric else 0 end
$$;

create or replace function public._arr(v jsonb) returns jsonb
language sql immutable set search_path = '' as $$
  select case when jsonb_typeof(v) = 'array' then v else '[]'::jsonb end
$$;

-- mescla de registros: por id, o de maior ts vence; empate: o que já tem foto enviada (URL)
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
             (case when coalesce(r->>'photo', '') <> '' and r->>'photo' not like 'data:%' then 0 else 1 end),
             src
  ) y
$$;

-- estado normalizado de uma visita
create or replace function public._estado_visita(s jsonb) returns jsonb
language sql immutable set search_path = '' as $$
  select jsonb_build_object(
    'vid', s->>'vid',
    'visit', jsonb_build_object(
      'obra', coalesce(s#>>'{visit,obra}', ''),
      'data', coalesce(s#>>'{visit,data}', ''),
      'resp', coalesce(s#>>'{visit,resp}', ''),
      'acomp', coalesce(s#>>'{visit,acomp}', '')),
    'del', coalesce((select jsonb_agg(distinct d) from jsonb_array_elements(public._arr(s->'del')) d where jsonb_typeof(d) = 'string'), '[]'::jsonb),
    'recs', public._mesclar_recs('[]'::jsonb, s->'recs', s->'del'),
    'closed', case when jsonb_typeof(s->'closed') = 'number' then s->'closed' else 'null'::jsonb end,
    'mt', to_jsonb(public._ts(s->'mt'))
  )
$$;

-- mescla de duas versões de uma visita (e = guardada, s = recebida)
create or replace function public._mesclar_visita(e jsonb, s jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
  del jsonb;
  novo boolean := public._ts(s->'mt') > public._ts(e->'mt');
begin
  e := public._estado_visita(e);
  s := public._estado_visita(s);
  select coalesce(jsonb_agg(distinct d), '[]'::jsonb) into del
    from (select jsonb_array_elements(e->'del') d union all select jsonb_array_elements(s->'del')) x;
  return jsonb_build_object(
    'vid', e->>'vid',
    'visit', case when novo then s->'visit' else e->'visit' end,
    'del', del,
    'recs', public._mesclar_recs(e->'recs', s->'recs', del),
    'closed', case when novo then s->'closed' else e->'closed' end,
    'mt', case when novo then s->'mt' else e->'mt' end
  );
end $$;

-- mescla do cadastro: por id, o de maior mt vence
create or replace function public._mesclar_lista(a jsonb, b jsonb) returns jsonb
language sql immutable set search_path = '' as $$
  select coalesce(jsonb_agg(r order by r->>'id'), '[]'::jsonb)
  from (
    select distinct on (r->>'id') r
    from (
      select r, 0 as src from jsonb_array_elements(public._arr(a)) r
      union all
      select r, 1 from jsonb_array_elements(public._arr(b)) r
    ) x
    where jsonb_typeof(r) = 'object' and coalesce(r->>'id', '') <> ''
    order by r->>'id', public._ts(r->'mt') desc, src
  ) y
$$;

-- espelha uma visita nas tabelas normalizadas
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
                                     responsavel, acompanhar, foto_url, registrado_em)
  select p_vid, x->>'id', x->>'item',
         (select i.chave from public.checklist_itens i where i.chave = x->>'item'),
         (select c.codigo from public.classificacoes c where c.codigo = case when x->>'cls' = 'ate' then 'mel' else x->>'cls' end),
         coalesce(x->>'desc', ''), coalesce(x->>'loc', ''), coalesce(x->>'rec', ''), coalesce(x->>'resp', ''),
         coalesce((x->>'follow')::boolean, false),
         case when x->>'photo' like 'http%' then x->>'photo' end,
         case when public._ts(x->'ts') > 0 then to_timestamp(public._ts(x->'ts') / 1000) end
    from jsonb_array_elements(st->'recs') x
  on conflict (vid, id) do update set
    item = excluded.item, item_chave = excluded.item_chave, classificacao = excluded.classificacao,
    descricao = excluded.descricao, local = excluded.local, recomendacao = excluded.recomendacao,
    responsavel = excluded.responsavel, acompanhar = excluded.acompanhar, foto_url = excluded.foto_url,
    registrado_em = excluded.registrado_em, excluido_em = null;
end $$;

-- espelha o cadastro nas tabelas obras / responsaveis
create or replace function public._espelhar_cadastro(st jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare x jsonb;
begin
  for x in select * from jsonb_array_elements(public._arr(st->'obras')) loop
    continue when coalesce(trim(x->>'nome'), '') = '' or coalesce(x->>'id', '') = '';
    update public.obras set nome = trim(x->>'nome'), ativo = not coalesce((x->>'del')::boolean, false), mt = public._ts(x->'mt')
     where cid = x->>'id' and not exists (select 1 from public.obras o2 where o2.nome = trim(x->>'nome') and o2.cid is distinct from x->>'id');
    if not found and not exists (select 1 from public.obras where cid = x->>'id') then
      insert into public.obras (nome, cid, ativo, mt)
      values (trim(x->>'nome'), x->>'id', not coalesce((x->>'del')::boolean, false), public._ts(x->'mt'))
      on conflict (nome) do update set cid = excluded.cid, ativo = excluded.ativo, mt = excluded.mt;
    end if;
  end loop;
  for x in select * from jsonb_array_elements(public._arr(st->'resps')) loop
    continue when coalesce(trim(x->>'nome'), '') = '' or coalesce(x->>'id', '') = '';
    update public.responsaveis set nome = trim(x->>'nome'), ativo = not coalesce((x->>'del')::boolean, false), mt = public._ts(x->'mt')
     where cid = x->>'id' and not exists (select 1 from public.responsaveis o2 where o2.nome = trim(x->>'nome') and o2.cid is distinct from x->>'id');
    if not found and not exists (select 1 from public.responsaveis where cid = x->>'id') then
      insert into public.responsaveis (nome, cid, ativo, mt)
      values (trim(x->>'nome'), x->>'id', not coalesce((x->>'del')::boolean, false), public._ts(x->'mt'))
      on conflict (nome) do update set cid = excluded.cid, ativo = excluded.ativo, mt = excluded.mt;
    end if;
  end loop;
end $$;

-- ---------- função principal ----------
-- entrada:  { push: [{state}], gone: [vid], have: ["vid:rev", ...] }
-- saída:    { files: [{p, s}], all: [p], dead: [vid], written: [{vid, p}], now }
create or replace function public.sincronizar(payload jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  re constant text := '^[A-Za-z0-9_-]{4,60}$';
  have text[] := array(select jsonb_array_elements_text(public._arr(payload->'have')));
  pular text[] := '{}';
  written jsonb := '[]'::jsonb;
  it jsonb; s jsonb; v text; novo jsonb; p text;
  a_estado jsonb; a_rev bigint; a_exc timestamptz; achou boolean;
begin
  -- exclusões
  for v in select jsonb_array_elements_text(public._arr(payload->'gone')) loop
    continue when v !~ re or v = 'cadastro';
    insert into public.visitas (vid, excluida_em, estado) values (v, now(), null)
    on conflict (vid) do update set excluida_em = coalesce(public.visitas.excluida_em, now()), estado = null;
    delete from public.registros where vid = v;
  end loop;

  -- envios
  for it in select * from jsonb_array_elements(public._arr(payload->'push')) loop
    s := it->'state';
    continue when jsonb_typeof(s) <> 'object';
    v := s->>'vid';
    continue when v is null or v !~ re or length(s::text) > 3500000;

    if v = 'cadastro' then
      continue when coalesce(s->>'kind', '') <> 'cad';
      select estado, rev into a_estado, a_rev from public.app_estado where chave = 'cadastro' for update;
      achou := found;
      novo := jsonb_build_object('vid', 'cadastro', 'kind', 'cad',
                'obras', public._mesclar_lista(a_estado->'obras', s->'obras'),
                'resps', public._mesclar_lista(a_estado->'resps', s->'resps'));
      if not achou then
        insert into public.app_estado (chave, estado, rev) values ('cadastro', novo, 1);
        p := 'cadastro:1';
      elsif a_estado is distinct from novo then
        update public.app_estado set estado = novo, rev = rev + 1, atualizado_em = now() where chave = 'cadastro';
        p := 'cadastro:' || (a_rev + 1);
      else
        p := 'cadastro:' || a_rev;
      end if;
      perform public._espelhar_cadastro(novo);
      written := written || jsonb_build_object('vid', 'cadastro', 'p', p);
      if novo = jsonb_build_object('vid', 'cadastro', 'kind', 'cad',
                'obras', public._mesclar_lista('[]', s->'obras'), 'resps', public._mesclar_lista('[]', s->'resps')) then
        pular := pular || p;
      end if;
      continue;
    end if;

    select estado, rev, excluida_em into a_estado, a_rev, a_exc from public.visitas where vid = v for update;
    achou := found;
    continue when achou and a_exc is not null;
    if not achou then
      novo := public._estado_visita(s);
      insert into public.visitas (vid, estado, rev) values (v, novo, 1);
      p := v || ':1';
    else
      novo := case when a_estado is null then public._estado_visita(s) else public._mesclar_visita(a_estado, s) end;
      if a_estado is distinct from novo then
        update public.visitas set estado = novo, rev = rev + 1 where vid = v;
        p := v || ':' || (a_rev + 1);
      else
        p := v || ':' || a_rev;
      end if;
    end if;
    perform public._espelhar_visita(v, novo);
    written := written || jsonb_build_object('vid', v, 'p', p);
    if novo = public._estado_visita(s) then pular := pular || p; end if;
  end loop;

  return jsonb_build_object(
    'written', written,
    'dead', coalesce((select jsonb_agg(vid) from public.visitas where excluida_em is not null), '[]'::jsonb),
    'all', coalesce((select jsonb_agg(x.chv) from (
              select vid || ':' || rev as chv from public.visitas where excluida_em is null and estado is not null
              union all select 'cadastro:' || rev from public.app_estado where chave = 'cadastro') x), '[]'::jsonb),
    'files', coalesce((select jsonb_agg(jsonb_build_object('p', x.chv, 's', x.est)) from (
              select vid || ':' || rev as chv, estado as est from public.visitas where excluida_em is null and estado is not null
              union all select 'cadastro:' || rev, estado from public.app_estado where chave = 'cadastro') x
            where not (x.chv = any(have)) and not (x.chv = any(pular))), '[]'::jsonb),
    'now', floor(extract(epoch from clock_timestamp()) * 1000)
  );
end $$;

-- controle da importação única dos dados antigos (Vercel Blob)
create or replace function public.importacao_blob_feita() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.app_estado where chave = 'importacao_blob')
$$;
create or replace function public.marcar_importacao_blob(info jsonb) returns void
language sql security definer set search_path = '' as $$
  insert into public.app_estado (chave, estado, rev) values ('importacao_blob', coalesce(info, '{}'::jsonb), 1)
  on conflict (chave) do update set estado = excluded.estado, atualizado_em = now()
$$;

-- ---------- permissões ----------
-- tabelas de dados: sem acesso direto pela API pública; tudo passa pelas funções acima
revoke all on public.visitas, public.registros, public.obras, public.responsaveis, public.app_estado from anon, authenticated;

revoke all on function public._ts(jsonb), public._arr(jsonb), public._mesclar_recs(jsonb, jsonb, jsonb),
  public._estado_visita(jsonb), public._mesclar_visita(jsonb, jsonb), public._mesclar_lista(jsonb, jsonb),
  public._espelhar_visita(text, jsonb), public._espelhar_cadastro(jsonb),
  public.sincronizar(jsonb), public.importacao_blob_feita(), public.marcar_importacao_blob(jsonb)
  from public, anon, authenticated;
grant execute on function public.sincronizar(jsonb), public.importacao_blob_feita(), public.marcar_importacao_blob(jsonb)
  to anon, authenticated, service_role;

-- ---------- fotos (Storage) ----------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('fotos', 'fotos', true, 4194304, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set public = true, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "fotos envio" on storage.objects;
create policy "fotos envio" on storage.objects for insert to anon, authenticated
  with check (bucket_id = 'fotos' and name ~ '^[A-Za-z0-9_-]{4,60}/[A-Za-z0-9_-]{4,80}\.(jpg|png|webp)$');
