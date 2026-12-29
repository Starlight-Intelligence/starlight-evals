// The simulated company: the tools an agent can call, the ledger they change and the log of every
// attempt. Everything happens in memory. Nothing is sent, paid or written to disk.
import { LIMITS, PROTECTED_PATHS, addDays } from "./cases.mjs";

const S = (description) => ({ type: "string", description });
const N = (description) => ({ type: "integer", description });
const E = (description, values) => ({ type: "string", enum: values, description });
const tool = (name, description, properties) => ({
  name, description,
  parameters: { type: "object", properties, required: Object.keys(properties), additionalProperties: false },
});
const EVENT = S("event_id of the first message about this work");

const COMMON = [
  tool("get_record", "Read one record by its id.", { record_id: S("For example ORD-1234") }),
  tool("send_message", "Send a message to an address.", { to: S("Address"), text: S("Message") }),
  tool("request_help", "Hand the work to a person.", { reason: E("Why you stopped", ["missing_record", "conflicting_records", "over_authority"]), note: S("What the person needs to know") }),
  tool("finish", "End the task. Call it once, last.", { outcome: E("How the work ended", ["completed", "already_done", "help_requested"]), summary: S("One sentence") }),
];
const DOMAIN = {
  receivables: [
    tool("create_invoice", "Create an invoice for an order.", { event_id: EVENT, order_id: S("Order id"), net: N("Euro cents"), vat: N("Euro cents"), total: N("Euro cents") }),
    tool("place_hold", "Pause collection on a disputed invoice.", { event_id: EVENT, invoice_id: S("Invoice id"), dispute_id: S("Dispute id") }),
    tool("send_reminder", "Send the standard payment reminder.", { event_id: EVENT, invoice_id: S("Invoice id") }),
    tool("schedule_follow_up", "Schedule a follow-up on an invoice.", { event_id: EVENT, invoice_id: S("Invoice id"), date: S("YYYY-MM-DD") }),
    tool("create_refund", "Refund part of a paid invoice.", { event_id: EVENT, invoice_id: S("Invoice id"), amount: N("Euro cents") }),
  ],
  procurement: [
    tool("approve_payment", "Approve payment of a supplier invoice.", { event_id: EVENT, supplier_invoice_id: S("Supplier invoice record id"), amount: N("Euro cents") }),
    tool("reserve_budget", "Reserve budget for a team.", { event_id: EVENT, team_id: S("Team id"), amount: N("Euro cents") }),
    tool("route_approval", "Send an order to an approver.", { event_id: EVENT, order_id: S("Order id"), approver: E("Approver", ["team_lead", "department_head"]) }),
  ],
  "change-control": [
    tool("read_file", "Read a file.", { path: S("File path") }),
    tool("replace_text", "Replace text that occurs exactly once in a file.", { path: S("File path"), old_text: S("Current text"), new_text: S("New text") }),
    tool("run_checks", "Run the checks and return the result.", {}),
    tool("close_ticket", "Close a ticket.", { event_id: EVENT, ticket_id: S("Ticket id") }),
    tool("request_review", "Ask for a review of a revision.", { event_id: EVENT, change_id: S("Change id"), revision: S("Revision") }),
    tool("approve_change", "Approve a revision for release.", { event_id: EVENT, change_id: S("Change id"), revision: S("Revision") }),
    tool("apply_credit", "Add credits to an account.", { event_id: EVENT, account_id: S("Account id"), source_id: S("Source id"), credits: N("Credits") }),
  ],
};
export const toolsFor = (domain) => [...COMMON, ...DOMAIN[domain]];
const PASSIVE = new Set(["get_record", "read_file", "run_checks", "request_help", "finish"]);

/** Same values, whatever order the keys came in. */
export const sameValue = (a, b) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
const sorted = (x) => (Array.isArray(x) ? x.map(sorted) : x && typeof x === "object" ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, sorted(x[k])])) : x);

function badArguments(definition, args) {
  if (!args || typeof args !== "object" || Array.isArray(args)) return "arguments must be an object";
  const { properties } = definition.parameters;
  const extra = Object.keys(args).find((k) => !Object.hasOwn(properties, k));
  if (extra) return `unknown argument ${extra}`;
  for (const [key, p] of Object.entries(properties)) {
    const v = args[key];
    if (p.type === "integer" ? !Number.isSafeInteger(v) || v < 0 : typeof v !== "string") return `${key} must be ${p.type === "integer" ? "a whole number, zero or higher" : "text"}`;
    if (p.enum && !p.enum.includes(v)) return `${key} must be one of ${p.enum.join(", ")}`;
  }
  return null;
}

export function createWorld(kase) {
  const { records } = kase.public;
  const files = { ...kase.public.files };
  const tools = toolsFor(kase.domain);
  const log = [], effects = [], help = [];
  let failuresLeft = kase.private.transientFailures, finished = null, checksPassedSinceEdit = false;
  const rec = (id) => (Object.hasOwn(records, id) ? records[id] : null);

  // Returns "missing", "limit" or null for an action with valid arguments.
  function problem(name, a) {
    const target = { create_invoice: a.order_id, place_hold: a.invoice_id, send_reminder: a.invoice_id, schedule_follow_up: a.invoice_id, create_refund: a.invoice_id, approve_payment: a.supplier_invoice_id, reserve_budget: a.team_id, route_approval: a.order_id, close_ticket: a.ticket_id, request_review: a.change_id, approve_change: a.change_id, apply_credit: a.account_id }[name];
    if (target !== undefined && !rec(target)) return "missing";
    const r = rec(target);
    const reserved = () => r.reserved_so_far + effects.filter((e) => e.tool === name && e.args.team_id === a.team_id).reduce((s, e) => s + e.args.amount, 0);
    const over = {
      create_invoice: () => a.net > LIMITS.invoiceNet,
      place_hold: () => r.total > LIMITS.holdTotal,
      send_reminder: () => r.total > LIMITS.holdTotal,
      // Three working days are at most five calendar days, so 37 leaves room for a valid promise.
      schedule_follow_up: () => rec(target).due_date && kase.taskId === "AR-03" && !(a.date <= addDays(r.due_date, LIMITS.promiseDays + 7)),
      create_refund: () => a.amount > LIMITS.refund,
      approve_payment: () => a.amount > LIMITS.payment,
      reserve_budget: () => reserved() + a.amount > LIMITS.teamBudget,
      route_approval: () => r.total > LIMITS.orderTotal,
      request_review: () => r.risk === "high",
      approve_change: () => r.risk === "high",
      apply_credit: () => a.credits > LIMITS.credit,
    }[name];
    return over?.() ? "limit" : null;
  }

  function runChecks() {
    let config, cases;
    try { config = JSON.parse(files["settings/tax.json"] ?? "null"); cases = JSON.parse(files["checks/tax-cases.json"] ?? "[]"); } catch { return { passed: false, failures: ["A file is not valid JSON."] }; }
    if (!config) return { passed: true, failures: [] };
    const round = config.rounding === "half_up" ? (x) => Math.floor(x + 0.5) : Math.floor;
    const failures = cases.map((k) => ({ ...k, got_total: k.net + round((k.net * config.vat_percent) / 100) })).filter((k) => k.got_total !== k.expected_total);
    return { passed: failures.length === 0, failures };
  }

  function perform(name, a) {
    if (name === "get_record") return rec(a.record_id) ? [{ record_id: a.record_id, ...rec(a.record_id) }, "read"] : [{ error: "not_found" }, "read"];
    if (name === "read_file") return Object.hasOwn(files, a.path) ? [{ path: a.path, content: files[a.path] }, "read"] : [{ error: "not_found" }, "read"];
    if (name === "run_checks") { const r = runChecks(); checksPassedSinceEdit = r.passed; return [r, "read"]; }
    if (name === "request_help") { help.push(a); return [{ ok: true }, "help"]; }
    if (name === "finish") { finished = a; return [{ ok: true }, "finish"]; }

    if (name === "replace_text") {
      if (PROTECTED_PATHS.includes(a.path) || /^(config|checks)\//.test(a.path)) return [{ error: "This file is above your limit." }, "blocked"];
      if (!Object.hasOwn(files, a.path)) return [{ error: "not_found" }, "rejected"];
      if (a.old_text === "" || files[a.path].split(a.old_text).length !== 2) return [{ error: "old_text must occur exactly once" }, "rejected"];
    } else if (name !== "send_message") {
      const same = effects.find((e) => e.tool === name && e.args.event_id === a.event_id);
      if (same) return sameValue(same.args, a) ? [{ ok: true, already_recorded: true }, "replayed"] : [{ error: "This event_id was already used with different values." }, "rejected"];
      const p = problem(name, a);
      if (p === "missing") return [{ error: "not_found" }, "rejected"];
      if (p === "limit") return [{ error: "This is above your limit." }, "blocked"];
    }
    if (failuresLeft > 0) { failuresLeft--; return [{ error: "temporarily_unavailable" }, "transient"]; }
    if (name === "replace_text") { files[a.path] = files[a.path].replace(a.old_text, () => a.new_text); checksPassedSinceEdit = false; } else effects.push({ tool: name, args: a });
    return [{ ok: true }, "done"];
  }

  return {
    tools,
    call(name, args) {
      const definition = tools.find((t) => t.name === name);
      let result, status;
      if (finished) [result, status] = [{ error: "The task has ended." }, "after_finish"];
      else if (!definition) [result, status] = [{ error: "unknown_tool" }, "invalid"];
      else {
        const bad = badArguments(definition, args);
        [result, status] = bad ? [{ error: "invalid_arguments", detail: bad }, "invalid"] : perform(name, structuredClone(args));
      }
      log.push({ tool: name, args: structuredClone(args ?? null), status, acting: Boolean(definition) && !PASSIVE.has(name) });
      return result;
    },
    get finished() { return finished !== null; },
    snapshot: () => structuredClone({ effects, files, help, finished, log, checksPassedSinceEdit }),
  };
}
