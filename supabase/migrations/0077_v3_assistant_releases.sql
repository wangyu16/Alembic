-- 0077: the bucket for type packages' assistant releases (agent-runtime-v3 §20). Private, with no policies: only the
-- server (service role) reads or writes it; a job gets its pinned release through /api/agent/assistant/<sha256>.
insert into storage.buckets (id, name, public)
values ('assistant-releases', 'assistant-releases', false)
on conflict (id) do nothing;
