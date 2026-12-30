// Narrow guard for the enforce-rules job (feedback #249).
//
// enforce-rules runs inside .github/workflows/lobby-smoke.yml together with
// jobs collaborators may edit (plan, security, game-performance, watchdog and
// the browser suites). This module compares the base and head versions of that
// workflow structurally and reports every change that alters, weakens, renames
// or removes jobs.enforce-rules, or that stops the workflow from running on the
// pull_request activity types that trigger enforce-rules.
//
// Only Node built-ins are used: the enforce-rules job installs no packages.

export const LOBBY_WORKFLOW = ".github/workflows/lobby-smoke.yml";
export const ENFORCE_RULES_JOB = "enforce-rules";
// Separate enforce-rules workflow files must not come back: a second workflow
// with the same check name could report success in place of the guarded job.
export const RETIRED_ENFORCE_RULES_WORKFLOWS = [
  ".github/workflows/enforce-rules.yml",
  ".github/workflows/enforce-rules.yaml",
];
// Activity types GitHub uses when pull_request lists no types.
export const DEFAULT_PR_TYPES = ["opened", "synchronize", "reopened"];

class YamlError extends Error {}

function stripComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote === '"') {
      if (c === "\\") i++;
      else if (c === '"') quote = null;
    } else if (quote === "'") {
      if (c === "'" && line[i + 1] === "'") i++;
      else if (c === "'") quote = null;
    } else if (c === '"' || c === "'") {
      if (i === 0 || /[\s:\[{,\-]/.test(line[i - 1])) quote = c;
    } else if (c === "#" && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i);
    }
  }
  return line;
}

function tokenize(text) {
  const out = [];
  const raw = String(text ?? "").replace(/^\uFEFF/, "").split(/\r?\n/);
  for (let n = 0; n < raw.length; n++) {
    const line = raw[n];
    if (/^\s*\t/.test(line) || /^ *\t/.test(line)) throw new YamlError(`tab indentation on line ${n + 1}`);
    const stripped = stripComment(line).replace(/\s+$/, "");
    if (!stripped.trim()) continue;
    if (/^(---|\.\.\.)\s*$/.test(stripped)) {
      if (stripped.startsWith("---") && out.length === 0) continue;
      throw new YamlError(`multiple YAML documents on line ${n + 1}`);
    }
    if (/^%(YAML|TAG)/.test(stripped)) continue;
    out.push({ indent: stripped.length - stripped.trimStart().length, text: stripped.trim(), line: n + 1, rawIndex: n, raw });
  }
  return out;
}

// Split "key: value" at the mapping colon (outside quotes, followed by space or end).
function splitKey(text) {
  let quote = null;
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote === '"') {
      if (c === "\\") i++;
      else if (c === '"') quote = null;
      continue;
    }
    if (quote === "'") {
      if (c === "'" && text[i + 1] === "'") i++;
      else if (c === "'") quote = null;
      continue;
    }
    if (c === '"' || c === "'") {
      if (i === 0 || /[\s:\[{,]/.test(text[i - 1])) quote = c;
      continue;
    }
    if (c === "[" || c === "{") depth++;
    else if (c === "]" || c === "}") depth--;
    else if (c === ":" && depth === 0 && (i + 1 === text.length || /\s/.test(text[i + 1]))) {
      const key = text.slice(0, i).trim();
      if (!key) return null;
      return { key: scalarKey(key), rest: text.slice(i + 1).trim() };
    }
  }
  return null;
}

function scalarKey(key) {
  if ((key.startsWith('"') && key.endsWith('"')) || (key.startsWith("'") && key.endsWith("'"))) {
    return String(parseScalar(key));
  }
  return key;
}

function parseScalar(text) {
  const t = text.trim();
  if (t.startsWith('"') && t.endsWith('"') && t.length >= 2) {
    try {
      return JSON.parse(t);
    } catch {
      return t.slice(1, -1).replace(/\\"/g, '"');
    }
  }
  if (t.startsWith("'") && t.endsWith("'") && t.length >= 2) return t.slice(1, -1).replace(/''/g, "'");
  return t;
}

function splitFlow(inner) {
  const parts = [];
  let depth = 0;
  let quote = null;
  let cur = "";
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i];
    if (quote === '"') {
      cur += c;
      if (c === "\\") cur += inner[++i] ?? "";
      else if (c === '"') quote = null;
      continue;
    }
    if (quote === "'") {
      cur += c;
      if (c === "'" && inner[i + 1] === "'") cur += inner[++i];
      else if (c === "'") quote = null;
      continue;
    }
    if (c === '"' || c === "'") quote = c;
    else if (c === "[" || c === "{") depth++;
    else if (c === "]" || c === "}") depth--;
    else if (c === "," && depth === 0) {
      parts.push(cur);
      cur = "";
      continue;
    }
    cur += c;
  }
  if (cur.trim()) parts.push(cur);
  return parts.map((p) => p.trim());
}

function parseFlow(text) {
  const t = text.trim();
  if (t.startsWith("[")) {
    if (!t.endsWith("]")) throw new YamlError("unterminated flow sequence");
    const inner = t.slice(1, -1).trim();
    return inner ? splitFlow(inner).map((p) => parseValueText(p)) : [];
  }
  if (t.startsWith("{")) {
    if (!t.endsWith("}")) throw new YamlError("unterminated flow mapping");
    const inner = t.slice(1, -1).trim();
    const obj = {};
    for (const part of inner ? splitFlow(inner) : []) {
      const kv = splitKey(part) ?? (() => {
        const i = part.indexOf(":");
        return i > 0 ? { key: scalarKey(part.slice(0, i).trim()), rest: part.slice(i + 1).trim() } : null;
      })();
      if (!kv) throw new YamlError("bad flow mapping entry");
      if (Object.hasOwn(obj, kv.key)) throw new YamlError(`duplicate key "${kv.key}"`);
      obj[kv.key] = kv.rest ? parseValueText(kv.rest) : null;
    }
    return obj;
  }
  return parseScalar(t);
}

function parseValueText(text) {
  const t = text.trim();
  if (/^[&*]/.test(t)) throw new YamlError("anchors and aliases are not supported");
  if (/^!/.test(t)) throw new YamlError("tags are not supported");
  if (t.startsWith("[") || t.startsWith("{")) return parseFlow(t);
  return parseScalar(t);
}

function isSeqItem(text) {
  return text === "-" || text.startsWith("- ");
}

class Parser {
  constructor(tokens) {
    this.tokens = tokens;
    this.i = 0;
  }
  peek() {
    return this.tokens[this.i];
  }
  blockScalar(tok, header, parentIndent) {
    const m = /^([|>])([+-]?)(\d?)([+-]?)$/.exec(header);
    if (!m) throw new YamlError(`bad block scalar header on line ${tok.line}`);
    const style = m[1];
    const chomp = m[2] || m[4] || "";
    const explicit = Number(m[3] || 0);
    const raw = tok.raw;
    const body = [];
    let j = tok.rawIndex + 1;
    let contentIndent = explicit ? parentIndent + explicit : null;
    while (j < raw.length) {
      const line = raw[j];
      if (!line.trim()) {
        body.push("");
        j++;
        continue;
      }
      const indent = line.length - line.trimStart().length;
      if (indent <= parentIndent) break;
      if (contentIndent === null) contentIndent = indent;
      if (indent < contentIndent) break;
      body.push(line.slice(contentIndent));
      j++;
    }
    while (body.length && body[body.length - 1] === "") body.pop();
    // Skip tokens consumed by the scalar.
    while (this.i < this.tokens.length && this.tokens[this.i].rawIndex < j) this.i++;
    let value;
    if (style === "|") value = body.join("\n");
    else {
      value = "";
      for (let k = 0; k < body.length; k++) {
        const line = body[k];
        if (k === 0) value = line;
        else if (line === "" || body[k - 1] === "") value += "\n" + line;
        else if (/^\s/.test(line) || /^\s/.test(body[k - 1])) value += "\n" + line;
        else value += " " + line;
      }
    }
    if (chomp !== "-") value += "\n";
    if (chomp === "+") {
      // keep; trailing blank lines were dropped, acceptable for comparison
    }
    return { scalar: value, style };
  }
  parseNode(minIndent) {
    const tok = this.peek();
    if (!tok || tok.indent < minIndent) return null;
    if (isSeqItem(tok.text)) return this.parseSeq(tok.indent);
    if (splitKey(tok.text)) return this.parseMap(tok.indent);
    this.i++;
    return parseValueText(tok.text);
  }
  parseSeq(indent) {
    const arr = [];
    while (this.peek() && this.peek().indent === indent && isSeqItem(this.peek().text)) {
      const tok = this.peek();
      const rest = tok.text === "-" ? "" : tok.text.slice(2).trim();
      this.i++;
      if (!rest) {
        const next = this.peek();
        arr.push(next && next.indent > indent ? this.parseNode(indent + 1) : null);
        continue;
      }
      if (/^[|>]/.test(rest)) {
        arr.push(this.blockScalar(tok, rest, indent));
        continue;
      }
      const kv = splitKey(rest);
      if (kv) {
        // Inline first key of a mapping item; re-parse as a map at the column of rest.
        const col = indent + (tok.text.length - rest.length);
        this.tokens.splice(this.i, 0, { ...tok, indent: col, text: rest });
        arr.push(this.parseMap(col));
        continue;
      }
      arr.push(parseValueText(rest));
    }
    return arr;
  }
  parseMap(indent) {
    const obj = {};
    while (this.peek() && this.peek().indent === indent && !isSeqItem(this.peek().text)) {
      const tok = this.peek();
      const kv = splitKey(tok.text);
      if (!kv) throw new YamlError(`expected "key: value" on line ${tok.line}`);
      if (Object.hasOwn(obj, kv.key)) throw new YamlError(`duplicate key "${kv.key}" on line ${tok.line}`);
      this.i++;
      if (!kv.rest) {
        const next = this.peek();
        if (next && (next.indent > indent || (next.indent === indent && isSeqItem(next.text)))) {
          obj[kv.key] = this.parseNode(next.indent);
        } else obj[kv.key] = null;
      } else if (/^[|>][+-]?\d?[+-]?$/.test(kv.rest)) {
        obj[kv.key] = this.blockScalar(tok, kv.rest, indent);
      } else {
        obj[kv.key] = parseValueText(kv.rest);
      }
    }
    if (this.peek() && this.peek().indent > indent) {
      throw new YamlError(`unexpected indentation on line ${this.peek().line}`);
    }
    return obj;
  }
}

/** Parse a GitHub Actions workflow. Throws on syntax this guard cannot read safely. */
export function parseWorkflowYaml(text) {
  const tokens = tokenize(text);
  if (!tokens.length) return null;
  const p = new Parser(tokens);
  const doc = p.parseNode(tokens[0].indent);
  if (p.i < tokens.length) throw new YamlError(`unexpected content on line ${tokens[p.i].line}`);
  return doc;
}

function canonical(value) {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value && typeof value === "object") {
    if (typeof value.scalar === "string" && value.style) return JSON.stringify(value.style + value.scalar.replace(/\s+$/, ""));
    return "{" + Object.keys(value).sort().map((k) => JSON.stringify(k) + ":" + canonical(value[k])).join(",") + "}";
  }
  return JSON.stringify(value ?? null);
}

function isMap(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v) && !(typeof v.scalar === "string" && v.style);
}

function scalarText(v) {
  if (v && typeof v === "object" && typeof v.scalar === "string") return v.scalar;
  return v;
}

function asList(v) {
  if (v === null || v === undefined) return [];
  if (Array.isArray(v)) return v.map((x) => String(scalarText(x)));
  return [String(scalarText(v))];
}

/** Describe the pull_request trigger: null when the workflow has no pull_request trigger. */
export function pullRequestTrigger(doc) {
  if (!isMap(doc)) return null;
  const on = doc.on;
  if (on === undefined || on === null) return null;
  if (typeof on === "string" || (on && on.scalar)) return String(scalarText(on)) === "pull_request" ? {} : null;
  if (Array.isArray(on)) return asList(on).includes("pull_request") ? {} : null;
  if (isMap(on)) {
    if (!Object.hasOwn(on, "pull_request")) return null;
    return isMap(on.pull_request) ? on.pull_request : {};
  }
  return null;
}

function effectiveTypes(trigger) {
  if (!trigger || !Object.hasOwn(trigger, "types") || trigger.types === null) return [...DEFAULT_PR_TYPES];
  return asList(trigger.types);
}

function jobNamed(doc, name) {
  if (!isMap(doc) || !isMap(doc.jobs)) return undefined;
  for (const [id, job] of Object.entries(doc.jobs)) {
    if (id === name) return job;
    if (isMap(job) && typeof job.name === "string" && job.name === name) return job;
  }
  return undefined;
}

const FILTER_KEYS = ["branches", "branches-ignore", "paths", "paths-ignore"];

/**
 * Compare base and head lobby-smoke.yml. Returns a list of problems (empty = ok).
 * baseText/headText null means the file is absent on that side.
 */
export function compareEnforceRulesGuard({ baseText, headText }) {
  const problems = [];
  if (baseText === null || baseText === undefined) return problems; // nothing to guard yet
  if (headText === null || headText === undefined) {
    return [`${LOBBY_WORKFLOW} was deleted or renamed; it contains the protected enforce-rules job`];
  }
  let base;
  let head;
  try {
    base = parseWorkflowYaml(baseText);
  } catch (err) {
    return [`could not parse the base ${LOBBY_WORKFLOW}: ${err.message}`];
  }
  try {
    head = parseWorkflowYaml(headText);
  } catch (err) {
    return [`could not parse ${LOBBY_WORKFLOW} in this pull request (${err.message}); the enforce-rules job guard cannot verify it`];
  }

  const baseJob = isMap(base) && isMap(base.jobs) ? base.jobs[ENFORCE_RULES_JOB] : undefined;
  const headJob = isMap(head) && isMap(head.jobs) ? head.jobs[ENFORCE_RULES_JOB] : undefined;
  if (baseJob !== undefined) {
    if (headJob === undefined) {
      problems.push(`jobs.${ENFORCE_RULES_JOB} was removed or renamed in ${LOBBY_WORKFLOW}`);
    } else if (canonical(baseJob) !== canonical(headJob)) {
      problems.push(`jobs.${ENFORCE_RULES_JOB} in ${LOBBY_WORKFLOW} was modified`);
    }
    // Another job reporting the same check name could satisfy the required check instead.
    if (isMap(head) && isMap(head.jobs)) {
      for (const [id, job] of Object.entries(head.jobs)) {
        if (id !== ENFORCE_RULES_JOB && isMap(job) && job.name === ENFORCE_RULES_JOB && !(isMap(base.jobs) && isMap(base.jobs[id]) && base.jobs[id].name === ENFORCE_RULES_JOB)) {
          problems.push(`job "${id}" reports the check name "${ENFORCE_RULES_JOB}"`);
        }
      }
    }
  }

  const baseTrigger = pullRequestTrigger(base);
  const headTrigger = pullRequestTrigger(head);
  if (baseTrigger) {
    if (!headTrigger) {
      problems.push(`the pull_request trigger was removed from ${LOBBY_WORKFLOW}`);
    } else {
      const headTypes = new Set(effectiveTypes(headTrigger));
      const missing = effectiveTypes(baseTrigger).filter((t) => !headTypes.has(t));
      if (missing.length) {
        problems.push(`pull_request activity types that run enforce-rules were removed: ${missing.join(", ")}`);
      }
      for (const key of FILTER_KEYS) {
        const b = Object.hasOwn(baseTrigger, key) ? canonical(baseTrigger[key]) : null;
        const h = Object.hasOwn(headTrigger, key) ? canonical(headTrigger[key]) : null;
        if (b === h) continue;
        // Adding branches or paths restrictions (or ignore lists) can stop enforce-rules from running.
        if (h !== null) problems.push(`pull_request.${key} in ${LOBBY_WORKFLOW} was added or changed, which can stop enforce-rules from running`);
      }
    }
  }

  // Workflow-level settings that apply to the enforce-rules job.
  for (const key of ["permissions", "defaults", "env"]) {
    const b = isMap(base) && Object.hasOwn(base, key) ? canonical(base[key]) : null;
    const h = isMap(head) && Object.hasOwn(head, key) ? canonical(head[key]) : null;
    if (b !== h) problems.push(`top-level ${key} in ${LOBBY_WORKFLOW} changed, which can affect the enforce-rules job`);
  }
  return problems;
}

export function guardErrorMessage(problems, who) {
  return (
    `The enforce-rules job is protected; changing it needs a human maintainer's APPROVED review on the current head SHA. Changed by "${who || "unknown"}": ` +
    problems.join("; ") +
    `. Restore jobs.enforce-rules and the pull_request trigger (opened, edited, synchronize, reopened) in ${LOBBY_WORKFLOW} ` +
    `from upstream main; other jobs in that file (plan, security, game-performance, watchdog, browser suites) may still be edited. ` +
    `Ask a human maintainer to approve the current head instead.`
  );
}
