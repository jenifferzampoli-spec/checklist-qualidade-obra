-- Esquema do app "Monitoramento Técnico PRC — Checklist de Qualidade de Obra".
-- Espelha o estado que hoje é gravado como JSON no Vercel Blob (app/v/<vid>/*.json):
--   { vid, visit:{obra,data,resp,acomp}, del:[ids], recs:[registro], closed, mt }
--   registro: { id, item, cls, desc, loc, rec, resp, follow, photo, ts }
--   cadastro (vid='cadastro', kind='cad'): { obras:[...], resps:[...] }

-- Cadastros -----------------------------------------------------------------
create table public.obras (
  id          bigint generated always as identity primary key,
  nome        text not null unique,
  ativo       boolean not null default true,
  criado_em   timestamptz not null default now()
);

create table public.responsaveis (
  id          bigint generated always as identity primary key,
  nome        text not null unique,
  ativo       boolean not null default true,
  criado_em   timestamptz not null default now()
);

-- Catálogo do checklist (conteúdo de D.esc, D.cam, D.serh, D.serv do index.html) --
-- chave = identificador usado pelo app em registro.item (ex.: E1.3, C2.1, H4, S12.5, G)
create table public.checklist_secoes (
  chave   text primary key,
  frente  text not null,            -- Escritório | Campo | Serviços infraestrutura (Horizontais) | Serviços edificação (Verticais) | Geral
  ordem   int  not null,
  nome    text not null,
  codigo  text,                     -- S01, H01...
  vagao   text,                     -- V01... (serviços verticais)
  ativo   boolean not null default true
);

create table public.checklist_itens (
  chave        text primary key,
  secao_chave  text not null references public.checklist_secoes(chave) on update cascade,
  ordem        int  not null,
  numero       text,
  texto        text not null,
  ajuda        text,                -- o que verificar / evidência
  pergunta     text,
  referencia   text,                -- norma / origem (ISO 9001, FVS...)
  categoria    text,
  metodo       text,
  tolerancia   text,
  ativo        boolean not null default true
);
create index checklist_itens_secao_idx on public.checklist_itens (secao_chave, ordem);

-- Visitas ---------------------------------------------------------------------
create table public.visitas (
  vid            text primary key check (vid ~ '^[A-Za-z0-9_-]{4,60}$'),
  obra_id        bigint references public.obras(id) on update cascade,
  obra           text not null default '',   -- texto como digitado no app
  data           date,
  responsavel    text not null default '',
  acompanhante   text not null default '',
  encerrada_em   timestamptz,                -- "closed"
  modificada_em  timestamptz,                -- "mt"
  excluida_em    timestamptz,                -- marca app/x/<vid>.json
  criado_em      timestamptz not null default now(),
  atualizado_em  timestamptz not null default now()
);
create index visitas_obra_idx on public.visitas (obra_id, data desc);
create index visitas_data_idx on public.visitas (data desc);

-- Rótulos das classificações
create table public.classificacoes (
  codigo text primary key,
  nome   text not null,
  ordem  int  not null
);
insert into public.classificacoes values
  ('pos','Ponto positivo',1),
  ('mel','Oportunidade de melhoria',2),
  ('des','Desvio identificado',3),
  ('na','Não avaliado / N.A.',4);
-- Registros (apontamentos) de cada visita -------------------------------------
create table public.registros (
  id             text primary key,
  vid            text not null references public.visitas(vid) on delete cascade,
  item_chave     text not null references public.checklist_itens(chave) on update cascade,
  classificacao  text not null references public.classificacoes(codigo),
  descricao      text not null default '',
  local          text not null default '',
  recomendacao   text not null default '',
  responsavel    text not null default '',
  acompanhar     boolean not null default false,  -- "follow"
  foto_url       text,
  registrado_em  timestamptz,                     -- "ts"
  excluido_em    timestamptz,                     -- ids listados em "del"
  criado_em      timestamptz not null default now(),
  atualizado_em  timestamptz not null default now()
);
create index registros_vid_idx  on public.registros (vid);
create index registros_item_idx on public.registros (item_chave);
create index registros_cls_idx  on public.registros (classificacao) where excluido_em is null;

-- atualizado_em automático
create or replace function public.tg_atualizado_em() returns trigger
language plpgsql set search_path = '' as $$
begin new.atualizado_em := now(); return new; end $$;
create trigger visitas_atualizado_em   before update on public.visitas   for each row execute function public.tg_atualizado_em();
create trigger registros_atualizado_em before update on public.registros for each row execute function public.tg_atualizado_em();

-- Visão para relatórios
create view public.vw_registros with (security_invoker = true) as
select r.id, r.vid, v.obra, v.data, v.responsavel as responsavel_visita, v.encerrada_em,
       s.frente, s.nome as secao, i.numero, i.texto as item,
       r.classificacao, c.nome as classificacao_nome,
       r.descricao, r.local, r.recomendacao, r.responsavel, r.acompanhar, r.foto_url, r.registrado_em
from public.registros r
join public.visitas v          on v.vid = r.vid
join public.checklist_itens i  on i.chave = r.item_chave
join public.checklist_secoes s on s.chave = i.secao_chave
join public.classificacoes c   on c.codigo = r.classificacao
where r.excluido_em is null and v.excluida_em is null;

-- Segurança: RLS ligado em tudo. O app grava pelas funções da Vercel com a chave
-- service_role (que ignora RLS). O catálogo é público só para leitura.
alter table public.obras            enable row level security;
alter table public.responsaveis     enable row level security;
alter table public.checklist_secoes enable row level security;
alter table public.checklist_itens  enable row level security;
alter table public.classificacoes   enable row level security;
alter table public.visitas          enable row level security;
alter table public.registros        enable row level security;

create policy "catalogo leitura" on public.checklist_secoes for select to anon, authenticated using (true);
create policy "catalogo leitura" on public.checklist_itens  for select to anon, authenticated using (true);
create policy "classificacoes leitura" on public.classificacoes for select to anon, authenticated using (true);
