-- RAG Pipeline Inspector: pgvector match function for the Supabase adapter (ARCHITECTURE §7.3–7.4).
-- Run in the Supabase SQL editor. Replace 1536 everywhere with your embedding model's dimension.

create extension if not exists vector;

create table if not exists documents (
  id bigserial primary key,
  content text not null,
  metadata jsonb not null default '{}'::jsonb,
  embedding vector(1536) not null   -- MUST equal your embedding model's dimension
);

-- Approximate index; the function below orders by distance so it can be used.
create index if not exists documents_embedding_hnsw
  on documents using hnsw (embedding vector_cosine_ops);

-- Read-only access for the anon key (recommended over a service-role key).
alter table documents enable row level security;
drop policy if exists "inspector read" on documents;
create policy "inspector read" on documents for select to anon using (true);

create or replace function match_documents(
  query_embedding vector(1536),   -- MUST equal your embedding model's dimension
  match_threshold float,          -- the inspector sends -1 and thresholds in the adapter
  match_count int
)
returns table (id bigint, content text, metadata jsonb, similarity float)
language sql stable
as $$
  select id, content, metadata,
         1 - (embedding <=> query_embedding) as similarity
  from documents
  where 1 - (embedding <=> query_embedding) > match_threshold
  order by embedding <=> query_embedding   -- order by distance so the index is usable
  limit match_count;
$$;
