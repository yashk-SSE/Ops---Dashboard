-- =============================================================================
-- Extract: order journey per lead (Order -> HOTO page, D-124)
-- Grain     : lead with an order (lead.order_closure_datetime) since {since} ({since} filled by pipeline/jobs/orders.py)
-- Columns   : order time, Opening Act flag, current lead stage, cancellation markers, place (city / cluster / cell, COM by cell
--             roles as project_dim.sql, SOH / ZOH from the speed-order fields), the RM, and the RM welcome call (task SC008)
--             from rm_verification_checklist: attempts, first / latest verdict, when the SC008 task was created, when the
--             first checklist was saved, and the sections not ALIGNED in the first attempt (incl. PENDING, as Q-4204) with
--             their rejection reasons (fixed list).
-- Payment    : the approved quote's payment mode (Direct Payment / EMI + loan partner psu / nbfc), used before HOTO (D-130).
-- Stage age  : when the lead entered its current stage (last switch into it in lead_stage_status_audit_history, joined on the
--             lead's short lead_id; history from Dec 2025), for leads in an open-order stage ordered in the last 120 days;
--             design done = the lead's design-done date is filled (D-131).
-- Join to project (HOTO date, project dims) happens in Python on the trimmed SSE ID: project.lead_id is not lead._id.
-- Times     : lead / checklist timestamps as stored (UTC); converted to IST in Python.
-- PII       : no customer name, phone, email, address or free-text comment.
-- =============================================================================
with cell_roles as (
  select c._id as cell_id,
         string_agg(distinct case when ur.roles__val_ = 'COM' then trim(coalesce(u."firstName", '')) || ' ' || trim(coalesce(u."lastName", '')) end, ', ') as com
  from "public"."cell" c
  left join "public"."cell_users" cu on c.users = cu.users__rid_
  left join "public"."users" u on cu.users__val_ = u._id
  left join "public"."users_roles" ur on u.roles = ur.roles__rid_
  where ur.roles__val_ = 'COM'
  group by c._id
), l as (
  select l._id as lead_id, nullif(trim(l.sseid), '') as sseid, l.order_closure_datetime as order_at, l.opening_act, l.stage,
         l.pre_hoto_cancellation, nullif(trim(l.order_cancellation_id), '') as cancellation_id, nullif(trim(l."assignedRmId"), '') as rm_id,
         trim(l.site_address_city) as city, trim(l.site_address_cluster) as cluster, trim(l.site_address_state) as legal_state,
         nullif(trim(l.cell_id), '') as cell_id, nullif(trim(l.speed_order_user_soh), '') as soh_ref, nullif(trim(l.speed_order_user_zoh), '') as zoh_ref,
         l.document_verification_approved_date as verified_at, l.hoto_initiated_timestamp as hoto_initiated_at,
         nullif(trim(l.approved_quote_id), '') as quote_id, nullif(trim(l.lead_id::text), '') as lead_no,
         (nullif(trim(l.dev_details_design_done_on), '') is not null) as design_done
  from "public"."lead" l
  where l.order_closure_datetime >= '{since}'
), open_l as (
  select lead_no, stage from l
  where lead_no is not null and order_at >= now() - interval '120 days'
    and stage in ('Booking Pending by Cx', 'Booking Pending by ZSM', 'Booking Processing', 'Advance Received', 'Pending Verification',
                  'Verification Rejected', 'Pending RM Call', 'RM Rejected', 'Order Confirmed', 'HOTO Initiated')
), h as (
  select a.lead_id as lead_no, a.stage, a."createdAt" as at, lag(a.stage) over (partition by a.lead_id order by a."createdAt") as prev_stage
  from "public"."lead_stage_status_audit_history" a
  where a.lead_id in (select lead_no from open_l)
), st as (
  select h.lead_no, max(h.at) as stage_since
  from h join open_l o on o.lead_no = h.lead_no
  where h.stage = o.stage and h.prev_stage is distinct from h.stage
  group by h.lead_no
), c as (
  select c."leadId" as lead_id, c."finalVerdict" as verdict, c."createdAt" as at, c.sections::text as rid, c."assignedRmId" as rm_id, c."taskId"::text as task_id
  from "public"."rm_verification_checklist" c
  where c."leadId" in (select lead_id from l)
), ca as (
  select c.lead_id, count(*) as attempts, min(c.at) as first_call_at,
         (array_agg(c.verdict order by c.at))[1]      as first_verdict,
         (array_agg(c.verdict order by c.at desc))[1] as latest_verdict,
         (array_agg(c.rid order by c.at))[1]          as first_rid,
         (array_agg(c.rm_id order by c.at))[1]        as first_rm_id,
         min(u."createdAt"::timestamptz)              as sc008_created_at
  from c left join "public"."usertasks" u on u._id::text = c.task_id
  group by 1
), bad as (
  select s."sections__rid_"::text as rid,
         string_agg(distinct s."sections_sectionKey", ',') as keys,
         string_agg(distinct s."sections_sectionKey" || ':' || coalesce(r."sections_rejectionReasons__val_", ''), '|') as reasons
  from "public"."rm_verification_checklist_sections" s
  left join "public"."rm_verification_checklist_sections_rejectionReasons" r
    on r."sections_rejectionReasons__rid_"::text = s."sections_rejectionReasons"::text
  where s."sections_status" <> 'ALIGNED' and s."sections__rid_"::text in (select first_rid from ca)
  group by 1
)
select l.lead_id, l.sseid, l.order_at, l.opening_act, l.stage, l.pre_hoto_cancellation, l.cancellation_id,
       l.city, l.cluster, l.legal_state, trim(cl.name) as cell_name, cr.com,
       case when l.soh_ref ~ '^[0-9a-f]{24}$' then nullif(trim(trim(coalesce(us."firstName", '')) || ' ' || trim(coalesce(us."lastName", ''))), '') else l.soh_ref end as soh,
       case when l.zoh_ref ~ '^[0-9a-f]{24}$' then nullif(trim(trim(coalesce(uz."firstName", '')) || ' ' || trim(coalesce(uz."lastName", ''))), '') else l.zoh_ref end as zoh,
       nullif(trim(trim(coalesce(rm."firstName", '')) || ' ' || trim(coalesce(rm."lastName", ''))), '') as rm,
       l.verified_at, l.hoto_initiated_at,
       ca.attempts, ca.first_call_at, ca.first_verdict, ca.latest_verdict, ca.sc008_created_at,
       bad.keys as first_not_aligned, bad.reasons as first_reasons,
       q.payment_summery_payment_mode as quote_payment_mode, q.payment_summery_loan_partner as quote_loan_partner,
       st.stage_since, l.design_done
from l
left join ca on ca.lead_id = l.lead_id
left join bad on bad.rid = ca.first_rid
left join "public"."cell" cl on cl._id = l.cell_id
left join cell_roles cr on cr.cell_id = l.cell_id
left join "public"."users" us on us._id = l.soh_ref
left join "public"."users" uz on uz._id = l.zoh_ref
left join "public"."users" rm on rm._id = coalesce(nullif(trim(ca.first_rm_id), ''), l.rm_id)
left join "public"."quote" q on q._id = l.quote_id
left join st on st.lead_no = l.lead_no
