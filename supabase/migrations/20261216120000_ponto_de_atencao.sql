-- Volta a classificação "Ponto de atenção" (código 'ate'), ao lado de "Oportunidade de melhoria".
-- Até aqui o espelhamento convertia 'ate' em 'mel'; agora grava a classificação como veio do app.
-- Registros antigos que já foram convertidos continuam como melhoria.

insert into public.classificacoes (codigo, nome, ordem) values ('ate', 'Ponto de atenção', 3)
on conflict (codigo) do update set nome = excluded.nome, ordem = excluded.ordem;
update public.classificacoes set ordem = 4 where codigo = 'des';
update public.classificacoes set ordem = 5 where codigo = 'na';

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
         (select c.codigo from public.classificacoes c where c.codigo = x->>'cls'),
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
