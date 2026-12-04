-- =============================================================================
-- Extract: first / last completion time of selected task keys, one row per project
-- Grain     : project (parameters_projectId)
-- Template  : filled by pipeline/common/stage_model.py
--               {pivot_columns}  = for each key K:
--                   min(case when t.key = 'K' then nullif(t."timeCompleted", '-1')::numeric end) as "first_K",
--                   max(...)                                                                  as "last_K"
--               {task_keys}      = the keys needed by the configured events (config/seed/events.csv)
--               {project_filter} = empty: every project, in one query (D-127, the normal case)
--                                  or  and t."parameters_projectId" in (...)  with up to 1,000 validated 24-hex ObjectIds
--                                  (the fallback if the one query fails)
-- Why       : until 26 Nov 2026 "parameters_projectId" lookups were indexed and 1,000-project chunks came back in 1-2 s.
--             Since 27 Nov every query here scans the whole task table (~6 s whatever the filter), so one query for all
--             projects (~8 s, plus ~10 s to download ~16 MB gzipped) replaced ~200 chunks per refresh (D-127).
-- Times     : epoch milliseconds (UTC) as numbers; converted to IST in Python.
-- Status    : only status = 'done' completions count (same as Q-517 for 039B, D-34).
-- =============================================================================
select
  t."parameters_projectId" as project_id,
{pivot_columns}
from usertasks t
where t.status = 'done'
  and t.key in ({task_keys})
  {project_filter}
group by t."parameters_projectId"
