import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { affectedGateScope } from "./ci-affected-checks.mjs";

// Overlay guard contract: every overlay that can cover a game must be in the gameplay
// pause guard and the keyboard-input guard of every game, and closing an overlay must
// restore the earlier pause state (a game paused before the overlay opened stays paused,
// a running game resumes). There is no runtime overlay registry, so this file keeps the
// single explicit source list below and cross-checks it against the overlays App.tsx
// actually renders, so a new overlay added without guard coverage fails here.

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const app = read("../client/App.tsx");

// App-shell overlays. "flag" is the identifier that must appear in the shell pause guard.
const APP_OVERLAYS = [
  { name: "Feedback", flag: "feedbackOpen" },
  { name: "Settings", flag: "settingsOpen" },
  { name: "How to Play", flag: "howToOpen" },
  { name: "Challenges", flag: "badgesOpen" },
  { name: "Leaderboard", flag: "leaderboardOpen" },
  { name: "Sign in", flag: "loginOpen" },
  { name: "Arena Currency info", flag: "acInfoOpen" },
  { name: "Arena Shop", flag: "shopOpen" },
  { name: "Developer tools", flag: "developerOpen" },
  { name: "Account deleted notice", flag: "accountDeletedNotice" },
  { name: "Leave game dialog", flag: "leaveRequest" },
  { name: "Queue panel", flag: "queueOpen" },
  { name: "Mobile menu", flag: "menuOpen" },
  { name: "Gamer ID dialog", flag: "gamerIdMode" },
  { name: "Parked match notice", flag: "parkedResult" },
  { name: "Online pause dialog", flag: "activeSharedPause" },
  { name: "Leave match confirmation", flag: "leaving" },
];

// Open-state that is not an overlay over a game, with the reason.
const NOT_GAME_OVERLAYS = {
  cookieSettingsOpen: "cookie prompt renders only on lobby-safe screens (tools/cookie-banner.test.mjs)",
  badgeNotice: "short status text, not an overlay",
  queuePanel: "raw queue panel state; the queueOpen overlay derived from it is listed",
  syncNotice: "short status text, not an overlay",
  resultOpen: "Fast Hoops end-of-session result, guarded separately in the Fast Hoops loop and keys",
  acTermsOpen: "terms view inside the Arena Currency info dialog",
};

// Every game: catalog slug, component source, and how it pauses and blocks keys.
// pause: regexes that must hold in the game source for play to stop while blocked.
// keys: regexes that must hold for the keyboard handler to ignore input while blocked.
const GAMES = [
  { slug: "basketball", file: null }, // Fast Hoops runs in App.tsx itself.
  { slug: "bullseye", file: "client/src/Bullseye.tsx",
    pause: [/const held = blocked \|\|/],
    keys: [/if \(blockedRef\.current \|\| tag === "INPUT"/],
    blockedRef: [/blockedRef\.current = held;/] },
  { slug: "galaxy-blitz", file: "client/src/GalaxyBlitz.tsx",
    pause: [/paused \|\| blocked/],
    keys: [/if \(blockedRef\.current \|\| target\?\.tagName === "INPUT"/],
    blockedRef: [/blockedRef\.current = blocked \|\|/], ownPause: "paused" },
  { slug: "turbo-rush", file: "client/src/TurboRush.tsx",
    pause: [/paused \|\| blocked/],
    keys: [/if \(blockedRef\.current \|\| target\?\.tagName === "INPUT"/],
    blockedRef: [/blockedRef\.current = blocked \|\|/], ownPause: "paused" },
  { slug: "penalty-kings", file: "client/src/penalty/PenaltyKings.tsx",
    pause: [/const held = blocked \|\|/],
    keys: [/if \(blockedRef\.current \|\| typing\(event\)\) return;/],
    blockedRef: [/blockedRef\.current = held;/] },
  { slug: "strike-zone", file: "client/src/bowling/StrikeZone.tsx",
    pause: [/const held=blocked\|\|reset;/, /const locked=.*blocked/],
    keys: [/if\(locked\|\|blocked\|\|/] },
  { slug: "cricket-smash", file: "client/src/cricket/CricketSmash.tsx",
    pause: [/const held=blocked\|\|/, /paused=\{held\}/],
    keys: [/if\(Platform\.OS!=="web"\|\|setup\|\|held\)return;/] },
  { slug: "hyper-puck", file: "client/src/hyperpuck/HyperPuck.tsx",
    pause: [/const paused = blocked \|\|/],
    keys: [/if \(pausedRef\.current \|\| typing\(event\.target\)/],
    blockedRef: [/pausedRef\.current = paused;/] },
  { slug: "hyper-puck-v2", file: "client/src/hyperpuck2/HyperPuckV2.web.tsx",
    pause: [/const paused = blocked \|\| !visible \|\| userPaused/],
    keys: [/typing\(event\.target\) \|\| blocked \|\| !visible \|\| panel\) return;/], ownPause: "userPaused" },
  { slug: "pool-masters", file: "client/src/club/Club.tsx", club: true },
  { slug: "spin-clash", file: "client/src/club/Club.tsx", club: true },
  { slug: "arrow-legends", file: "client/src/club/Club.tsx", club: true },
  { slug: "mini-golf-paradise", file: "client/src/club/Club.tsx", club: true },
  { slug: "sunken-signal", file: "client/src/story/SunkenSignal.tsx", story: true },
  { slug: "ember-circuit", file: "client/src/story/EmberCircuit.tsx", story: true },
  { slug: "skybound-courier", file: "client/src/story/SkyboundCourier.tsx", story: true, ownPause: "paused" },
  { slug: "echoes-archive", file: "client/src/story/EchoesArchive.tsx", story: true },
];

const CLUB = {
  pause: [/locked =\s*p\.blocked \|\| !!panel/],
  keys: [/if \(!m \|\| locked \|\| ended\) return;/],
};
const STORY = {
  pause: [/const active=visible&&!blocked&&foreground&&ready;/],
  keys: [/if\(!live\.current \|\| event\.defaultPrevented/],
};

// Overlays owned by one game. Each flag must be part of that game's own hold expression.
const GAME_OVERLAYS = [
  { file: "client/src/cricket/CricketSmash.tsx", hold: /const held=([^;]+);/, flags: ["help", "boardOpen", "challengesOpen", "showCard", "editing"] },
  { file: "client/src/penalty/PenaltyKings.tsx", hold: /const held = ([^;]+);/, flags: ["boardOpen", "challengesOpen"] },
  { file: "client/src/hyperpuck/HyperPuck.tsx", hold: /const paused = ([^;]+);/, flags: ["help", "boardOpen", "challengesOpen"] },
  { file: "client/src/hyperpuck2/HyperPuckV2.web.tsx", hold: /const paused = ([^;]+);/, flags: ["panel !== null"] },
  { file: "client/src/club/Club.tsx", hold: /locked =\s*([^;]+);/, flags: ["!!panel"] },
];

const ts = createRequire(new URL("../client/package.json", import.meta.url))("typescript");
function walk(node, fn) { fn(node); ts.forEachChild(node, child => walk(child, fn)); }
const opening = n => ts.isJsxElement(n) ? n.openingElement : ts.isJsxSelfClosingElement(n) ? n : null;
function componentName(n) {
  if (!n || !(ts.isFunctionDeclaration(n) || ts.isArrowFunction(n) || ts.isFunctionExpression(n))) return null;
  let name = n.name?.text;
  let p = n.parent;
  if (!name) {
    while (p && (ts.isCallExpression(p) || ts.isParenthesizedExpression(p))) p = p.parent;
    if (p && ts.isVariableDeclaration(p) && ts.isIdentifier(p.name)) name = p.name.text;
  }
  return name && /^[A-Z]\w*$/.test(name) ? name : null;
}
function ownerOf(n) {
  for (let p = n.parent; p; p = p.parent) if (componentName(p)) return p;
  return null;
}
function unwrap(n) {
  while (n && (ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isNonNullExpression(n))) n = n.expression;
  return n;
}
function attr(n, names) {
  const o = opening(n);
  if (!o) return null;
  for (const a of o.attributes.properties) {
    if (ts.isJsxAttribute(a) && names.includes(a.name.getText())) return a;
  }
  return null;
}
function attrExpr(a) {
  return a?.initializer && ts.isJsxExpression(a.initializer) ? a.initializer.expression ?? null : null;
}

const parsedFiles = new Map();
function parseCached(f, text) {
  const hit = parsedFiles.get(f);
  if (hit && hit.text === text) return hit.sf;
  const sf = ts.createSourceFile(f, text, ts.ScriptTarget.Latest, true, f.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  parsedFiles.set(f, { text, sf });
  return sf;
}

function createSource(overrides = {}) {
  const cache = new Map();
  const base = fileURLToPath(new URL("..", import.meta.url));
  const exists = f => Object.hasOwn(overrides, f) || existsSync(path.join(base, f));
  function resolve(from, spec) {
    if (!spec.startsWith(".")) return [];
    const b = path.posix.normalize(path.posix.join(path.posix.dirname(from), spec));
    // Prefer the web implementation, which is what the web app renders.
    const candidates = [b + ".web.tsx", b + ".web.ts", b + ".tsx", b + ".ts", b + "/index.tsx", b + "/index.ts", b];
    const hit = candidates.find(c => /\.(tsx|ts)$/.test(c) && exists(c) && !c.endsWith(".d.ts"));
    return hit ? [hit] : [];
  }
  function mod(f) {
    if (cache.has(f)) return cache.get(f);
    const text = Object.hasOwn(overrides, f) ? overrides[f] : readFileSync(path.join(base, f), "utf8");
    const sf = parseCached(f, text);
    const m = { f, text, sf, imports: new Map(), comps: new Map(), vars: new Map(), overlayStyles: new Set() };
    cache.set(f, m);
    for (const st of sf.statements) {
      if (ts.isImportDeclaration(st) && st.importClause && !st.importClause.isTypeOnly) {
        const files = resolve(f, st.moduleSpecifier.text);
        const c = st.importClause;
        if (c.name) m.imports.set(c.name.text, { files, name: "default" });
        if (c.namedBindings && ts.isNamedImports(c.namedBindings)) {
          for (const e of c.namedBindings.elements) m.imports.set(e.name.text, { files, name: e.propertyName?.text ?? e.name.text });
        }
        if (c.namedBindings && ts.isNamespaceImport(c.namedBindings)) m.imports.set(c.namedBindings.name.text, { files, name: "*" });
      }
    }
    walk(sf, n => {
      const name = componentName(n);
      if (name) m.comps.set(name, n);
      if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer) {
        if (!m.vars.has(n.name.text)) m.vars.set(n.name.text, []);
        m.vars.get(n.name.text).push(n);
      }
      if (ts.isPropertyAssignment(n) && /^(overlay|.*Overlay|.*[Bb]ackdrop|backdrop.*|shade|scrim|modal|modalPanel)$/.test(n.name.getText()) && ts.isObjectLiteralExpression(n.initializer)) {
        const s = n.initializer.getText();
        // Non-modal full-screen layers: overlays, shaded backdrops.
        if (/absoluteFill/.test(s) || (/absolute|fixed/.test(s) && /backgroundColor/.test(s)) || /^(overlay|.*Overlay)$/.test(n.name.getText())) {
          m.overlayStyles.add(n.name.getText());
        }
      }
    });
    return m;
  }
  return { mod, resolve, cache };
}

function addResolver(src) {
  const { mod, resolve } = src;
  function find(f, name, seen = new Set()) {
    const key = f + "#" + name;
    if (seen.has(key)) return [];
    seen.add(key);
    const m = mod(f);
    if (!m) return [];
    if (m.comps.has(name)) return [{ f, name, node: m.comps.get(name) }];
    if (name === "default") {
      for (const st of m.sf.statements) {
        if (st.modifiers?.some(x => x.kind === ts.SyntaxKind.DefaultKeyword) && componentName(st)) return [{ f, name: componentName(st), node: st }];
        if (ts.isExportAssignment(st) && ts.isIdentifier(st.expression)) return find(f, st.expression.text, seen);
      }
    }
    const imp = m.imports.get(name);
    if (imp) {
      const out = [];
      for (const cf of imp.files) out.push(...find(cf, imp.name === "*" ? name : imp.name, seen));
      return out;
    }
    const vars = m.vars.get(name) ?? [];
    for (const v of vars) {
      const d = unwrap(v.initializer);
      if (ts.isIdentifier(d)) return find(f, d.text, seen);
      // Lazy screen factory or lazy import: follow the declaration and referenced module-level loaders.
      const out = lazyTargets(f, d, seen);
      if (out.length) return out;
    }
    for (const st of m.sf.statements) {
      if (!ts.isExportDeclaration(st) || !st.moduleSpecifier) continue;
      for (const ef of resolve(f, st.moduleSpecifier.text)) {
        if (!st.exportClause) {
          const r = find(ef, name, seen);
          if (r.length) return r;
        } else if (ts.isNamedExports(st.exportClause)) {
          for (const e of st.exportClause.elements) if (e.name.text === name) return find(ef, e.propertyName?.text ?? e.name.text, seen);
        }
      }
    }
    return [];
  }
  function lazyTargets(f, d, seen, depth = 0) {
    const m = mod(f);
    const out = [];
    walk(d, n => {
      // Resolve loaders.hyperpuck to that specific loader only.
      if (ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression)) {
        for (const v of m.vars.get(n.expression.text) ?? []) {
          const obj = unwrap(v.initializer);
          if (ts.isObjectLiteralExpression(obj)) {
            const prop = obj.properties.find(p => p.name?.getText() === n.name.text);
            if (prop) out.push(...lazyTargets(f, prop, seen, depth + 1));
          }
        }
      }
      if (ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword && n.arguments[0] && ts.isStringLiteral(n.arguments[0])) {
        const names = new Set();
        // Restrict to the promise chain belonging to this import.
        let chain = n;
        while (chain.parent && (ts.isPropertyAccessExpression(chain.parent) || ts.isCallExpression(chain.parent))) chain = chain.parent;
        walk(chain, x => {
          if (ts.isPropertyAccessExpression(x) && /^[A-Z]/.test(x.name.text)) names.add(x.name.text);
        });
        for (const lf of resolve(f, n.arguments[0].text)) {
          for (const nm of names) {
            out.push(...find(lf, nm, seen));
          }
        }
      }
    });
    if (depth < 3) {
      const refs = new Set();
      walk(d, n => { if (ts.isIdentifier(n)) refs.add(n.text); });
      for (const r of refs) {
        for (const v of m.vars.get(r) ?? []) {
          if (v.initializer !== d && !contains(d, v) && !ts.isObjectLiteralExpression(unwrap(v.initializer)) && /import\(/.test(v.initializer.getText()))
            out.push(...lazyTargets(f, v.initializer, seen, depth + 1));
        }
      }
    }
    return out;
  }
  function contains(a, b) { return b.pos >= a.pos && b.end <= a.end && b.getSourceFile() === a.getSourceFile(); }

  function targets(m, element) {
    const o = opening(element);
    if (!o) return [];
    const tag = o.tagName.getText();
    if (!/^[A-Z]/.test(tag)) return [];
    if (tag.includes(".")) {
      const [a, b] = tag.split(".");
      const imp = m.imports.get(a);
      if (imp?.name === "*") return imp.files.flatMap(f => find(f, b));
      return [];
    }
    return find(m.f, tag);
  }
  return { find, targets, contains };
}

function analyzer(overrides = {}) {
  const src = createSource(overrides);
  const { find, targets, contains } = addResolver(src);
  const { mod, resolve } = src;

  // Panels using the shared panel header or backdrop are overlays even without <Modal>.
  function panels(m) {
    if (m.panels) return m.panels;
    m.panels = new Set();
    walk(m.sf, n => {
      const o = opening(n);
      if (!o || !(ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n))) return;
      if (!["PanelHeader", "PanelBackdrop"].includes(o.tagName.getText())) return;
      let last = null;
      for (let c = n.parent; c; c = c.parent) {
        if (componentName(c)) break;
        if (ts.isJsxElement(c) && opening(c).tagName.getText() === "Modal") return;
        if (ts.isJsxElement(c)) {
          last = c;
          let outer = c.parent;
          while (outer && ts.isParenthesizedExpression(outer)) outer = outer.parent;
          if (outer && (ts.isJsxExpression(outer) || ts.isConditionalExpression(outer) ||
              (ts.isBinaryExpression(outer) && outer.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken))) break;
        }
      }
      if (last) m.panels.add(last);
    });
    return m.panels;
  }

  function primitive(m, n) {
    const o = opening(n);
    if (!o) return false;
    if (panels(m).has(n)) return true;
    const tag = o.tagName.getText();
    if (tag === "Modal" || tag === "dialog") return true;
    for (const a of o.attributes.properties) {
      if (!ts.isJsxAttribute(a)) continue;
      const name = a.name.getText();
      const v = a.initializer?.getText() ?? "";
      if ((name === "aria-modal" || name === "accessibilityViewIsModal") && !/false/.test(v)) return true;
      if ((name === "role" || name === "accessibilityRole") && /["'](dialog|alertdialog)["']/.test(v)) return true;
      if (name === "style") {
        let hit = false;
        walk(a, x => {
          if (ts.isPropertyAccessExpression(x) && m.overlayStyles.has(x.name.text) && /(styles?|s)$/i.test(x.expression.getText())) hit = true;
        });
        if (hit) return true;
      }
    }
    return false;
  }

  function lazyTargetsFor(f, n) {
    let chain = n;
    while (chain.parent && (ts.isPropertyAccessExpression(chain.parent) || ts.isCallExpression(chain.parent))) chain = chain.parent;
    const out = [];
    for (const lf of resolve(f, n.arguments[0].text)) {
      walk(chain, x => { if (ts.isPropertyAccessExpression(x) && /^[A-Z]/.test(x.name.text)) out.push(...find(lf, x.name.text)); });
    }
    return out;
  }

  function extraTargets(m, element) {
    const o = opening(element);
    if (!o) return [];
    const tag = o.tagName.getText();
    const direct = targets(m, element);
    if (direct.length) return direct;
    // A component stored in state, such as the lazy shop screen.
    const owner = ownerOf(element);
    if (owner && /^[A-Z]/.test(tag)) {
      let nodes = [];
      walk(owner, n => {
        if (ts.isVariableDeclaration(n) && ts.isArrayBindingPattern(n.name) && n.name.elements[0]?.name?.getText() === tag) nodes.push(n);
        if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === tag) nodes.push(n);
      });
      const out = [];
      for (const v of nodes) {
        if (v.initializer) {
          out.push(...lazyFrom(m, v.initializer));
          // map lookup such as STORY_SCREENS[story]
          walk(v.initializer, x => {
            if (ts.isElementAccessExpression(x) && ts.isIdentifier(x.expression)) {
              for (const table of m.vars.get(x.expression.text) ?? []) {
                const obj = unwrap(table.initializer);
                if (ts.isObjectLiteralExpression(obj)) for (const p of obj.properties) {
                  if (ts.isPropertyAssignment(p) && ts.isIdentifier(unwrap(p.initializer))) out.push(...find(m.f, unwrap(p.initializer).text));
                }
              }
            }
          });
        }
      }
      return out;
    }
    return [];
  }
  function lazyFrom(m, d) {
    const out = [];
    const fns = [d];
    walk(d, x => {
      if (ts.isIdentifier(x)) {
        const fn = m.sf.statements.find(st => ts.isFunctionDeclaration(st) && st.name?.text === x.text);
        if (fn) fns.push(fn);
      }
    });
    for (const fn of fns) walk(fn, x => {
      if (ts.isCallExpression(x) && x.expression.kind === ts.SyntaxKind.ImportKeyword && x.arguments[0] && ts.isStringLiteral(x.arguments[0])) out.push(...lazyTargetsFor(m.f, x));
    });
    return out;
  }

  // Return the JSX roots of a component, ignoring null returns.
  function roots(comp) {
    const out = [];
    function collect(e) {
      e = unwrap(e);
      if (!e) return;
      if (ts.isJsxElement(e) || ts.isJsxSelfClosingElement(e)) out.push(e);
      else if (ts.isJsxFragment(e)) { for (const c of e.children) { if (ts.isJsxElement(c) || ts.isJsxSelfClosingElement(c)) out.push(c); else if (ts.isJsxExpression(c)) collect(c.expression); } }
      else if (ts.isConditionalExpression(e)) { collect(e.whenTrue); collect(e.whenFalse); }
      else if (ts.isBinaryExpression(e)) collect(e.right);
      else if (ts.isCallExpression(e) && /\.createPortal$|^createPortal$/.test(e.expression.getText())) collect(e.arguments[0]);
    }
    if (!comp.node.body) return out;
    if (!ts.isBlock(comp.node.body)) collect(comp.node.body);
    else {
      const visit = n => {
        if (n !== comp.node && ts.isFunctionLike(n)) return;
        if (ts.isReturnStatement(n)) collect(n.expression);
        ts.forEachChild(n, visit);
      };
      visit(comp.node);
    }
    return out;
  }

  const dedicatedCache = new Map();
  function dedicated(comp, seen = new Set()) {
    const key = comp.f + "#" + comp.name;
    if (dedicatedCache.has(key)) return dedicatedCache.get(key);
    if (seen.has(key)) return [];
    seen.add(key);
    const m = mod(comp.f);
    let result = [];
    const rs = roots(comp);
    if (rs.length) {
      let all = true;
      const acc = [];
      for (const r of rs) {
        if (primitive(m, r)) { acc.push({ m, n: r, comp }); continue; }
        const tag = opening(r).tagName.getText();
        let children = extraTargets(m, r);
        if (tag === "Suspense") {
          // Suspense wrappers around a lazy overlay are themselves overlay wrappers.
          const inner = [];
          walk(r, x => { if (x !== r && opening(x) && (ts.isJsxElement(x) || ts.isJsxSelfClosingElement(x))) inner.push(x); });
          const innerTargets = inner.flatMap(x => extraTargets(m, x));
          const dedicatedInner = innerTargets.map(t => dedicated(t, new Set(seen)));
          if (dedicatedInner.length && dedicatedInner.every(d => d.length)) { acc.push(...dedicatedInner.flat()); continue; }
        }
        const ds = children.map(t => dedicated(t, new Set(seen)));
        if (ds.length && ds.every(d => d.length)) {
          for (let i = 0; i < children.length; i++) {
            for (const d of ds[i]) acc.push({ ...d, outer: { m, n: r, comp } });
          }
        } else all = false;
      }
      if (all) result = acc;
    }
    dedicatedCache.set(key, result);
    return result;
  }
  return { src, mod, resolve, find, targets: extraTargets, primitive, dedicated, roots, contains };
}

function condsOf(n, stop = null) {
  const out = [];
  for (let c = n, p = n.parent; p && p !== stop; c = p, p = p.parent) {
    if (componentName(p)) break;
    if (ts.isBinaryExpression(p) && p.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken && p.right === c) {
      out.push({ e: p.left, neg: false });
    } else if (ts.isConditionalExpression(p) && p.condition !== c) {
      out.push({ e: p.condition, neg: p.whenFalse === c });
    } else if (ts.isIfStatement(p) && p.expression !== c) {
      out.push({ e: p.expression, neg: p.elseStatement === c });
    } else if (ts.isBlock(p) || ts.isSourceFile(p)) {
      // Earlier "if (x) return null;" hides the overlay.
      const i = p.statements.indexOf(c);
      for (let j = 0; j >= 0 && j < i; j++) {
        const st = p.statements[j];
        if (ts.isIfStatement(st) && !st.elseStatement) {
          let body = st.thenStatement;
          if (ts.isBlock(body) && body.statements.length === 1) body = body.statements[0];
          if (ts.isReturnStatement(body)) out.push({ e: st.expression, neg: true, early: true });
        }
      }
    }
  }
  const vis = attrExpr(attr(n, ["visible", "open"]));
  if (vis) out.unshift({ e: vis, neg: false });
  return out;
}

// Flatten a visibility condition into positive controlling terms.
function positiveTerms(cond) {
  const out = [];
  function go(e, neg) {
    e = unwrap(e);
    if (!e) return;
    if (ts.isPrefixUnaryExpression(e) && e.operator === ts.SyntaxKind.ExclamationToken) return go(e.operand, !neg);
    if (ts.isCallExpression(e) && e.expression.getText() === "Boolean" && e.arguments.length === 1) return go(e.arguments[0], neg);
    if (ts.isBinaryExpression(e)) {
      const k = e.operatorToken.kind;
      if (k === ts.SyntaxKind.AmpersandAmpersandToken || k === ts.SyntaxKind.BarBarToken) {
        go(e.left, neg); go(e.right, neg); return;
      }
      if (k === ts.SyntaxKind.EqualsEqualsEqualsToken || k === ts.SyntaxKind.ExclamationEqualsEqualsToken ||
          k === ts.SyntaxKind.EqualsEqualsToken || k === ts.SyntaxKind.ExclamationEqualsToken) {
        const eq = k === ts.SyntaxKind.EqualsEqualsEqualsToken || k === ts.SyntaxKind.EqualsEqualsToken;
        const right = unwrap(e.right);
        const isNull = right.kind === ts.SyntaxKind.NullKeyword || right.getText() === "undefined";
        const isFalse = right.kind === ts.SyntaxKind.FalseKeyword;
        const isTrue = right.kind === ts.SyntaxKind.TrueKeyword;
        if (isNull || isFalse) return go(e.left, (eq !== neg));
        if (isTrue) return go(e.left, (!eq !== neg));
      }
    }
    if (!neg) out.push(e);
  }
  go(cond.e, cond.neg);
  return out;
}

function propsOf(comp) {
  const map = new Map();
  const p = comp.node.parameters?.[0];
  if (p && ts.isObjectBindingPattern(p.name)) {
    for (const e of p.name.elements) if (ts.isIdentifier(e.name)) map.set(e.name.text, e.propertyName?.getText() ?? e.name.text);
  } else if (p && ts.isIdentifier(p.name)) {
    map.set("*", p.name.text);
  }
  return map;
}

const GAME_FILES = [
  "client/src/Bullseye.tsx", "client/src/GalaxyBlitz.tsx", "client/src/TurboRush.tsx",
  "client/src/penalty/PenaltyKings.tsx", "client/src/bowling/StrikeZone.tsx",
  "client/src/cricket/CricketSmash.tsx", "client/src/hyperpuck/HyperPuck.tsx",
  "client/src/hyperpuck2/HyperPuckV2.web.tsx", "client/src/club/Club.tsx",
  "client/src/story/SunkenSignal.tsx", "client/src/story/EmberCircuit.tsx",
  "client/src/story/SkyboundCourier.tsx", "client/src/story/EchoesArchive.tsx",
];
const SHARED_SHELL = new Set(["client/src/GameTabs.tsx"]);

function discover(overrides = {}) {
  const a = analyzer(overrides);
  const out = [];
  const scanned = new Set();

  function resolveExpr(frame, e, depth = 0) {
    e = unwrap(e);
    if (depth < 12) {
      const props = propsOf(frame.comp);
      let prop = null;
      if (ts.isIdentifier(e) && props.has(e.text)) prop = props.get(e.text);
      else if (ts.isPropertyAccessExpression(e) && ts.isIdentifier(e.expression) && props.get("*") === e.expression.text) prop = e.name.text;
      if (prop && frame.caller) {
        const at = attr(frame.element, [prop]);
        if (at) {
          const ex = attrExpr(at);
          if (ex) return resolveCond(frame.caller, { e: ex, neg: false }, depth + 1);
          return [];
        }
        // Spread props: move up to the caller (wrappers such as CricketSmash).
        const spread = opening(frame.element)?.attributes.properties.some(x => ts.isJsxSpreadAttribute(x));
        if (spread) {
          const p = propsOf(frame.caller.comp);
          if (p.has(prop)) {
            const callerProps = frame.caller.comp.node.parameters?.[0];
            if (callerProps && ts.isObjectBindingPattern(callerProps.name)) {
              for (const el of callerProps.name.elements) if (el.name.getText() === prop) return resolveExpr(frame.caller, el.name, depth + 1);
            }
          }
        }
      }
    }
    let name = e.getText().replace(/\s+/g, "");
    return [{ file: frame.comp.f, component: frame.comp.name, text: name, node: e, frame }];
  }
  function resolveCond(frame, cond, depth = 0) {
    const terms = [];
    for (const t of positiveTerms(cond)) terms.push(...resolveExpr(frame, t, depth));
    return terms;
  }

  function elementConds(frame, element) {
    return condsOf(element, frame.comp.node);
  }

  function record(frame, element, label, chain) {
    const local = elementConds(frame, element);
    let groups = local.map(c => resolveCond(frame, c));
    // Inner conditions of a dedicated component, mapped through forwarded props.
    function inner(comp, targetFrame, seen = new Set()) {
      const key = comp.f + "#" + comp.name;
      if (seen.has(key)) return;
      seen.add(key);
      const m = a.mod(comp.f);
      for (const r of a.roots(comp)) {
        if (a.primitive(m, r)) {
          const own = condsOf(r, comp.node).filter(c => !c.early);
          for (const c of own) groups.push(resolveCond(targetFrame, c));
          continue;
        }
        const candidates = [];
        if (opening(r).tagName.getText() === "Suspense") {
          walk(r, x => { if ((ts.isJsxElement(x) || ts.isJsxSelfClosingElement(x)) && x !== r) candidates.push(x); });
        } else candidates.push(r);
        for (const c of candidates) for (const t of a.targets(m, c)) {
          if (a.dedicated(t).length) {
            scanned.add(t.f);
            const f2 = { comp: t, m: a.mod(t.f), element: c, caller: targetFrame };
            for (const cd of condsOf(c, comp.node).filter(x => !x.early)) groups.push(resolveCond(targetFrame, cd));
            inner(t, f2, seen);
          }
        }
      }
    }
    if (label !== "primitive") {
      const tsTargets = a.targets(frame.m, element);
      for (const t of tsTargets) inner(t, { comp: t, m: a.mod(t.f), element, caller: frame });
    }
    let terms = groups.flat();
    // No local condition: the overlay is shown whenever its host component is shown.
    let f = frame;
    while (!terms.length && f.caller) {
      groups = elementConds(f.caller, f.element).map(c => resolveCond(f.caller, c));
      terms = groups.flat();
      f = f.caller;
    }
    const line = frame.m.sf.getLineAndCharacterOfPosition(element.getStart()).line + 1;
    out.push({
      scope: frame.scope, file: frame.comp.f, component: frame.comp.name, line,
      tag: opening(element).tagName.getText(), terms, chain,
    });
  }

  function scan(frame, stack) {
    const comp = frame.comp;
    const m = frame.m;
    scanned.add(comp.f);
    const visit = n => {
      if (n !== comp.node && componentName(n)) return;
      if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n)) {
        if (a.primitive(m, n)) {
          record(frame, n, "primitive", stack);
          return;
        }
        const tag = opening(n).tagName.getText();
        if (/^[A-Z]/.test(tag)) {
          for (const t of a.targets(m, n)) {
            if (frame.scope === "shell" && (GAME_FILES.includes(t.f) || /client\/src\/Court(\.web)?\.tsx$/.test(t.f))) continue;
            if (frame.scope !== "shell" && SHARED_SHELL.has(t.f)) continue;
            const child = { comp: t, m: a.mod(t.f), element: n, caller: frame, scope: frame.scope };
            if (a.dedicated(t).length) {
              scanned.add(t.f);
              record(frame, n, "component", stack);
              continue;
            }
            const key = t.f + "#" + t.name;
            if (stack.includes(key)) continue;
            // Shared containers are scanned for each caller only when a caller passes visibility props.
            const hasVisibility = opening(n).attributes.properties.some(x => ts.isJsxAttribute(x) && ["visible", "open"].includes(x.name.getText()));
            const seenKey = frame.scope + "|" + key + (hasVisibility ? "|" + n.getText().slice(0, 80) : "");
            if (visited.has(seenKey)) continue;
            visited.add(seenKey);
            scan(child, [...stack, key]);
          }
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(comp.node);
    // Dedicated overlay components: still scan children passed as JSX children (below) is done by forEachChild.
  }

  const visited = new Set();
  function start(file, scope) {
    const m = a.mod(file);
    for (const [name, node] of m.comps) {
      const key = file + "#" + name;
      if (visited.has(scope + "|" + key)) continue;
      // Dedicated local overlay components are checked where their parent renders them.
      if (a.dedicated({ f: file, name, node }).length) continue;
      visited.add(scope + "|" + key);
      scan({ comp: { f: file, name, node }, m, element: null, caller: null, scope }, [key]);
    }
  }
  start("client/App.tsx", "shell");
  for (const f of GAME_FILES) start(f, f);
  return { out, scanned: [...scanned].sort(), a };
}

// Conditions that restrict when an overlay can appear but do not themselves open it.
const SUPPORTING_CONDITIONS = {
  authReady: "authentication has loaded",
  profile: "a signed-in profile exists",
  currentMatch: "an online match exists",
  menu: "the mobile menu context exists",
  "waiting.length": "there are queues to show",
  isDeveloper: "the account is a developer",
  visible: "the game is the visible screen",
  bowling: "the cricket player is bowling",
  playing: "the game is in active play",
  onRoad: "the race is on the road",
};

// Aliases for overlays whose visibility comes from a context or a view mode.
const SHELL_ALIASES = {
  "menu.open": "menuOpen",
  'settingsMode==="guestName"': "settingsOpen",
  shopVisible: "shopOpen",
};

// Existing screens and layers that intentionally do not pause play. A match must have
// exactly these conditions, so adding another condition to the same element still fails.
const OVERLAY_EXCEPTIONS = [
  { file: "client/src/GameGate.tsx", tag: "Modal", terms: ["covering"], reason: "loading screen, checked by the loading test" },
  { file: "client/App.tsx", tag: "JoinNotice", terms: ['state==="ready"'], reason: "non-interactive online match notice (pointerEvents none)" },
  { file: "client/src/bowling/StrikeZone.tsx", tag: "View", terms: [], reason: "non-interactive lane status HUD (pointerEvents none)" },
  { file: "client/src/club/DuelBar.tsx", tag: "Modal", terms: ["ended"], reason: "online match has ended", partial: true },
  { file: "client/src/club/DuelBar.tsx", tag: "Modal", terms: ["counting"], reason: "online match countdown before the shared match goes live", partial: true },
  { file: "client/src/garage/GaragePanel.tsx", tag: "View", terms: ["garageOpen"], reason: "garage opens only before a race, while the car is not on the road" },
  { file: "client/src/hyperpuck2/HyperPuckV2.web.tsx", tag: "View", terms: ["card"], reason: "start, manual pause and result card; the manual pause is the game's own pause" },
  { file: "client/src/GalaxyBlitz.tsx", tag: "View", terms: ['hud.phase==="ready"'], reason: "ready screen before play starts" },
  { scope: "*", tag: "View", terms: ['hud.phase==="over"'], reason: "game-over screen after play has ended" },
  { file: "client/src/hyperpuck/HyperPuck.tsx", tag: "View", terms: ['hud.phase==="over"', 'mode==="ai"'], reason: "solo game-over screen after play has ended" },
  { file: "client/src/hyperpuck/HyperPuck.tsx", tag: "View", terms: ['mode==="online"', 'onlinePhase==="over"', "result"], reason: "online game-over screen" },
];



// Where each game says whether play is held.
const HOLD_SOURCES = {
  "client/src/Bullseye.tsx": { name: "held" },
  "client/src/GalaxyBlitz.tsx": { tag: "GalaxyStage", attr: "paused" },
  "client/src/TurboRush.tsx": { tag: "TurboStage", attr: "paused" },
  "client/src/penalty/PenaltyKings.tsx": { name: "held" },
  "client/src/bowling/StrikeZone.tsx": { name: "held" },
  "client/src/cricket/CricketSmash.tsx": { name: "held" },
  "client/src/hyperpuck/HyperPuck.tsx": { name: "paused" },
  "client/src/hyperpuck2/HyperPuckV2.web.tsx": { name: "paused" },
  "client/src/club/Club.tsx": { name: "locked" },
  "client/src/story/SunkenSignal.tsx": { tag: "StoryStage", attr: "blocked" },
  "client/src/story/EmberCircuit.tsx": { tag: "StoryStage", attr: "blocked" },
  "client/src/story/SkyboundCourier.tsx": { tag: "StoryStage", attr: "blocked" },
  "client/src/story/EchoesArchive.tsx": { tag: "StoryStage", attr: "blocked" },
};

function orFlags(e) {
  e = unwrap(e);
  const flags = new Set();
  if (!e) return flags;
  if (ts.isConditionalExpression(e)) {
    for (const f of orFlags(e.whenFalse)) flags.add(f);
    return flags;
  }
  if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.BarBarToken) {
    for (const f of [...orFlags(e.left), ...orFlags(e.right)]) flags.add(f);
    return flags;
  }
  for (const t of positiveTerms({ e, neg: false })) {
    const text = t.getText().replace(/\s+/g, "");
    flags.add(text);
    if (text.endsWith(".blocked")) flags.add("blocked");
  }
  return flags;
}

function gameHold(a, file) {
  const m = a.mod(file);
  const spec = HOLD_SOURCES[file];
  assert.ok(spec, file + " needs a hold expression in HOLD_SOURCES");
  let found = null;
  walk(m.sf, n => {
    if (found) return;
    let e = null;
    if (spec.name && ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === spec.name) e = n.initializer;
    if (spec.tag && (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n)) && opening(n).tagName.getText() === spec.tag) e = attrExpr(attr(n, [spec.attr]));
    if (e && /\bblocked\b/.test(e.getText())) found = e;
  });
  assert.ok(found, file + " has no hold expression containing blocked");
  return orFlags(found);
}

function sameSet(a, b) {
  return a.length === b.length && a.every(x => b.includes(x));
}

function checkDiscovered(overrides = {}) {
  const d = discover(overrides);
  const errors = [];
  const appM = d.a.mod("client/App.tsx");
  let shell = null;
  walk(appM.sf, n => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === "paused" && n.initializer && /feedbackOpen|settingsOpen/.test(n.initializer.getText())) shell = n.initializer;
  });
  const shellFlags = orFlags(shell);
  const listed = new Set(APP_OVERLAYS.map(o => o.flag));
  const holds = new Map();

  for (const o of d.out) {
    const where = o.scope + " " + o.file + ":" + o.line + " <" + o.tag + ">";
    const terms = [...new Map(o.terms.map(t => [t.text, t])).values()];
    const names = terms.map(t => t.text);
    const exceptions = OVERLAY_EXCEPTIONS.filter(x =>
      (x.file === o.file || (x.scope === "*" && o.scope !== "shell")) && x.tag === o.tag);
    if (exceptions.some(x => !x.partial && sameSet(x.terms, names))) continue;

    let hold;
    if (o.scope === "shell") hold = shellFlags;
    else {
      if (!holds.has(o.scope)) holds.set(o.scope, gameHold(d.a, o.scope));
      hold = holds.get(o.scope);
    }

    let guarded = 0;
    function check(term, depth = 0) {
      let text = term.text;
      if (o.scope === "shell" && SHELL_ALIASES[text]) text = SHELL_ALIASES[text];
      if (exceptions.some(x => x.partial && x.terms.includes(text))) return;
      if (o.scope === "shell") {
        if (listed.has(text)) {
          if (!hold.has(text)) errors.push(where + ": " + text + " is missing from the shell pause guard");
          else guarded++;
          return;
        }
      } else {
        if (hold.has(text)) {
          const entry = GAME_OVERLAYS.find(g => g.file === o.scope);
          const known = entry?.flags.some(f => f.replace(/^!!/, "").replace(/\s*!==\s*null$/, "") === text);
          if (!known && !(text === "paused" || text === "userPaused" || text === "blocked")) {
            errors.push(where + ": in-game overlay " + text + " is not in GAME_OVERLAYS");
          } else guarded++;
          return;
        }
      }
      if (Object.hasOwn(SUPPORTING_CONDITIONS, text)) return;

      // Expand a derived constant, such as shopVisible, into the flags that define it.
      const node = unwrap(term.node);
      if (depth < 4 && ts.isIdentifier(node)) {
        const m = d.a.mod(term.file);
        const decls = (m.vars.get(node.text) ?? []).filter(v =>
          ts.isVariableDeclarationList(v.parent) && (v.parent.flags & ts.NodeFlags.Const));
        const inOwner = decls.find(v => d.a.contains(term.frame.comp.node, v));
        if (inOwner) {
          const expanded = positiveTerms({ e: inOwner.initializer, neg: false });
          if (expanded.length) {
            for (const e of expanded) check({ ...term, text: e.getText().replace(/\s+/g, ""), node: e }, depth + 1);
            return;
          }
        }
      }
      errors.push(where + ": " + term.text + " controls an overlay but is not " +
        (o.scope === "shell" ? "a listed overlay in the shell pause guard" : "in " + o.scope + "'s hold expression"));
    }
    for (const t of terms) check(t);
    if (!guarded && !terms.some(t => errors.some(e => e.startsWith(where + ":")))) {
      errors.push(where + ": overlay has no guarded visibility condition");
    }
  }
  // The shop is visible only while its guarded flag is set.
  {
    const v = (appM.vars.get("shopVisible") ?? [])[0];
    const parts = [];
    const collect = e => {
      e = unwrap(e);
      if (e && ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
        collect(e.left); collect(e.right);
      } else if (e) parts.push(e.getText());
    };
    collect(v?.initializer);
    if (!parts.includes("shopOpen")) errors.push("shell client/App.tsx: shopVisible no longer requires shopOpen");
  }

  // Keep the existing safety net for overlay-named App state that does not render a Modal directly.
  walk(appM.sf, n => {
    if (!ts.isVariableDeclaration(n) || !ts.isArrayBindingPattern(n.name) || !n.initializer || !ts.isCallExpression(n.initializer)) return;
    if (!/(^|\.)useState$/.test(n.initializer.expression.getText())) return;
    const name = n.name.elements[0]?.name?.getText();
    if (name && /(Open|Notice|Request|Panel)$/.test(name) && !listed.has(name) && !(name in NOT_GAME_OVERLAYS)) {
      errors.push("client/App.tsx state " + name + " looks like an overlay: add it to APP_OVERLAYS and the pause guard, or to NOT_GAME_OVERLAYS with a reason");
    }
  });
  return { errors: [...new Set(errors)], d };
}

function statement(source, start) {
  const i = source.indexOf(start);
  assert.ok(i >= 0, "missing: " + start);
  return source.slice(i, source.indexOf(";", i) + 1);
}

const pausedGuard = statement(app, "const paused = ");
const shellBlocked = statement(app, "const blocked = !visible || paused;");

test("overlay guard: the source list names every game in the catalog", () => {
  const catalog = read("../client/src/gameCatalog.ts");
  const cards = catalog.slice(catalog.indexOf("export const ARENA_CARDS"), catalog.indexOf("export const GAME_ROUTES"));
  const slugs = [...cards.matchAll(/slug: "([^"]+)"/g)].map((m) => m[1]);
  assert.ok(slugs.length >= 17, "catalog lists the games");
  assert.deepEqual([...slugs].sort(), GAMES.map((g) => g.slug).sort(),
    "every catalog game must be listed in GAMES of this contract test");
});

let currentDiscovery;
function current() { return currentDiscovery ??= checkDiscovered(); }

test("overlay guard: every overlay App renders is in the source list", () => {
  const { errors } = current();
  const shell = errors.filter(e => e.startsWith("shell ") || e.startsWith("client/App.tsx state"));
  assert.deepEqual(shell, [], shell.join("\n"));
});

test("overlay guard: every overlay discovered in each game holds that game's play", () => {
  const { errors } = current();
  const games = errors.filter(e => !e.startsWith("shell ") && !e.startsWith("client/App.tsx state"));
  assert.deepEqual(games, [], games.join("\n"));
});

test("overlay guard: every registered overlay is in the gameplay pause guard", () => {
  for (const overlay of APP_OVERLAYS) {
    assert.match(pausedGuard, new RegExp("(^|[\\s|!(])" + overlay.flag + "\\b"),
      overlay.name + " (" + overlay.flag + ") is missing from the shell pause guard: " + pausedGuard.trim());
  }
  assert.equal(shellBlocked.trim(), "const blocked = !visible || paused;");
});

test("overlay guard: the loading screen blocks every game", () => {
  // Club games share one GameGate and story campaigns share one, so count gates, not games.
  const gates = (app.match(/<GameGate\b/g) ?? []).length;
  const passed = (app.match(/blocked=\{loading \|\| blocked(\s*\|\|\s*!authReady)?\}/g) ?? []).length;
  assert.ok(gates >= 11, "App renders the game loading gates");
  assert.equal(passed, gates - 1, "every GameGate except Fast Hoops passes loading into blocked");
  assert.match(app, /onLoadingChange=\{loading => \{ setCourtLoading\(loading\);/);
  // Fast Hoops: loading stops its loop and keys.
  assert.match(statement(app, "if (screen !== \"game\" || hoopsReady"), /courtLoading/);
});

test("overlay guard: every game receives the shell pause guard through blocked", () => {
  for (const game of GAMES) {
    if (game.slug === "basketball") {
      assert.match(app, /disabled=\{hoopsHeld \|\| blocked\}/, "Fast Hoops shoot button honours blocked");
      continue;
    }
  }
  // blocked flows unchanged from renderGameScroll into each game component.
  const scroll = app.slice(app.indexOf("function renderGameScroll("), app.indexOf("<GameGate key=\"basketball\""));
  for (const component of ["Club", "HyperPuck", "HyperPuckV2", "PenaltyKings", "CricketSmash", "Story", "Bullseye", "TurboRush", "StrikeZone", "GalaxyBlitz"]) {
    const at = scroll.search(new RegExp("<" + component + "\\b"));
    assert.ok(at >= 0, component + " is rendered in renderGameScroll");
    const element = scroll.slice(at, scroll.indexOf("/>", at));
    assert.match(element, /blocked=\{loading \|\| blocked(\s*\|\|\s*!authReady)?\}/, component + " gets blocked={loading || blocked}");
  }
});

test("overlay guard: every game pauses play and ignores keyboard input while blocked", () => {
  for (const game of GAMES) {
    if (game.slug === "basketball") {
      const loop = statement(app, "if (screen !== \"game\" || hoopsReady");
      assert.match(loop, /\|\| paused \|\|/, "Fast Hoops loop stops while paused");
      const key = statement(app, "if (hoopsReady || courtLoading || hoopsHeld || paused");
      assert.match(key, /\|\| paused \|\|/, "Fast Hoops keyboard ignores input while paused");
      assert.match(app, /courtLoading \|\| paused,\s*\);/, "Fast Hoops Space start/replay honours paused");
      continue;
    }
    const source = read("../" + (game.story ? "client/src/story/StoryStage.tsx" : game.file));
    const spec = game.club ? CLUB : game.story ? STORY : game;
    for (const re of spec.pause) assert.match(source, re, game.slug + " pauses play while blocked: " + re);
    for (const re of spec.keys) assert.match(source, re, game.slug + " keyboard ignores input while blocked: " + re);
    for (const re of spec.blockedRef ?? []) assert.match(source, re, game.slug + " keyboard ref tracks blocked: " + re);
  }
  const story = read("../client/src/story/StoryStage.tsx");
  assert.match(story, /const live=useRef\(active\);live\.current=active;/);
  for (const game of GAMES.filter((g) => g.story)) {
    assert.match(read("../" + game.file), /<StoryStage [^>]*blocked=\{blocked(\|\||\})/, game.slug + " passes blocked to StoryStage");
  }
});

test("overlay guard: overlays owned by one game hold that game's play", () => {
  for (const entry of GAME_OVERLAYS) {
    const source = read("../" + entry.file);
    const hold = source.match(entry.hold)?.[1];
    assert.ok(hold, entry.file + " has a hold expression");
    assert.match(hold, /\bblocked\b/, entry.file + " hold includes the shell blocked prop");
    for (const flag of entry.flags) {
      assert.ok(hold.includes(flag), entry.file + " overlay " + flag + " is missing from its hold: " + hold);
    }
  }
});

// Model of the guard contract: shell overlays freeze play without touching the game's own pause.
function frozen({ blocked, ownPaused = false }) {
  return blocked || ownPaused;
}

test("overlay guard: closing an overlay restores the earlier pause state", () => {
  // The shell guard is a pure OR of overlay flags, so it drops exactly when the last overlay closes.
  const terms = pausedGuard.replace("const paused = ", "").replace(/;$/, "").split("||").map((t) => t.trim());
  for (const term of terms) {
    assert.match(term, /^!{0,2}[A-Za-z_]\w*$/, "pause guard term is a plain overlay flag: " + term);
  }
  // Evaluate the real guard expression for every overlay, open and then closed.
  const names = [...new Set(terms.map((t) => t.replace(/^!+/, "")))];
  const evaluate = (values) => Function(...names, "return (" + pausedGuard.replace("const paused = ", "").replace(/;$/, "") + ");")(
    ...names.map((n) => values[n] ?? (terms.includes("!" + n) ? true : false)));
  assert.equal(evaluate({}), false, "no overlay: play runs");
  for (const overlay of APP_OVERLAYS) {
    const key = overlay.flag;
    const openValue = terms.includes("!!" + key) ? true : true;
    assert.equal(evaluate({ [key]: openValue }), true, overlay.name + " open pauses play");
    assert.equal(evaluate({ [key]: false }), false, overlay.name + " closed lets a running game resume");
  }

  // Earlier pause state lives in the game, not in the shell guard, so it survives the overlay.
  for (const game of GAMES.filter((g) => g.ownPause)) {
    const source = read("../" + game.file);
    const setter = "set" + game.ownPause[0].toUpperCase() + game.ownPause.slice(1);
    // No effect keyed on blocked may clear or overwrite the game's own pause.
    const effects = [...source.matchAll(/useEffect\(\(\) => \{((?:(?!useEffect)[\s\S])*?)\}, \[([^\]]*)\]\);/g)];
    for (const m of effects) {
      if (/\bblocked\b/.test(m[2])) {
        assert.ok(!m[1].includes(setter + "("),
          game.slug + " must not change its own pause when blocked changes: " + m[1].trim());
      }
    }
    assert.doesNotMatch(source, new RegExp(game.ownPause + "\\s*=\\s*blocked\\s*;"), game.slug + " own pause is not overwritten by blocked");
  }
  // Games combine their own pause with blocked by OR.
  assert.match(read("../client/src/TurboRush.tsx"), /paused \|\| blocked/);
  assert.match(read("../client/src/GalaxyBlitz.tsx"), /paused \|\| blocked/);
  assert.match(read("../client/src/hyperpuck2/HyperPuckV2.web.tsx"), /blocked \|\| !visible \|\| userPaused/);
  assert.match(read("../client/src/story/SkyboundCourier.tsx"), /blocked=\{blocked\|\|!launched\|\|paused\}/);
  // Parked (paused) games stay parked: a game that is not visible is always blocked.
  assert.equal(shellBlocked.trim(), "const blocked = !visible || paused;");

  for (const ownPaused of [false, true]) {
    const before = frozen({ blocked: false, ownPaused });
    const during = frozen({ blocked: true, ownPaused });
    const after = frozen({ blocked: false, ownPaused });
    assert.equal(during, true, "overlay open freezes play");
    assert.equal(after, before, "closing restores the earlier state");
    assert.equal(after, ownPaused, ownPaused ? "paused game stays paused" : "running game resumes");
  }
});


// CI selects this test for changes to these files, because the selector matches full paths.
// Every component this test scans is listed, including components that do not render an overlay yet.
const SCANNED_COMPONENTS = [
  "client/App.tsx",
  "client/src/ArenaCanvas.tsx",
  "client/src/ArenaCoin.tsx",
  "client/src/BuildInfo.tsx",
  "client/src/Bullseye.tsx",
  "client/src/BullseyeBloom.tsx",
  "client/src/BullseyePub.tsx",
  "client/src/BullseyeStage.web.tsx",
  "client/src/BullseyeWorld.tsx",
  "client/src/GalaxyBlitz.tsx",
  "client/src/GalaxyStage.web.tsx",
  "client/src/GalaxyWorld.tsx",
  "client/src/GameFrame.tsx",
  "client/src/GameGate.tsx",
  "client/src/GameSessionControls.tsx",
  "client/src/GameTabs.tsx",
  "client/src/GamerIdDialog.tsx",
  "client/src/HardcoreControls.tsx",
  "client/src/HoopsControls.tsx",
  "client/src/LiteLobby.tsx",
  "client/src/LobbyMusic.tsx",
  "client/src/LowDetail.tsx",
  "client/src/OnlinePauseControls.tsx",
  "client/src/SettingsPanel.tsx",
  "client/src/StagePoster.tsx",
  "client/src/TurboRush.tsx",
  "client/src/TurboStage.web.tsx",
  "client/src/TurboWorld.tsx",
  "client/src/WinterArena.tsx",
  "client/src/boosts/BoostBar.tsx",
  "client/src/bowling/Atmosphere.tsx",
  "client/src/bowling/CameraMenu.tsx",
  "client/src/bowling/Lane.tsx",
  "client/src/bowling/LiteRoom.tsx",
  "client/src/bowling/Marquee.tsx",
  "client/src/bowling/StrikeZone.tsx",
  "client/src/club/Club.tsx",
  "client/src/club/DuelBar.tsx",
  "client/src/club/Field.tsx",
  "client/src/club/JoinNotice.tsx",
  "client/src/club/QueueBadge.tsx",
  "client/src/cricket/CricketPanels.tsx",
  "client/src/cricket/CricketSmash.tsx",
  "client/src/cricket/Effects.web.tsx",
  "client/src/cricket/Ground.tsx",
  "client/src/cricket/Models.tsx",
  "client/src/cricket/World.tsx",
  "client/src/dev/DeveloperButton.tsx",
  "client/src/dev/DeveloperTools.tsx",
  "client/src/gameSessionContext.tsx",
  "client/src/garage/GaragePanel.tsx",
  "client/src/hyperpuck/HyperPuck.tsx",
  "client/src/hyperpuck/Panels.tsx",
  "client/src/hyperpuck/QueueOverlay.tsx",
  "client/src/hyperpuck/Reflection.tsx",
  "client/src/hyperpuck/Stage.web.tsx",
  "client/src/hyperpuck/World.tsx",
  "client/src/hyperpuck2/HyperPuckV2.web.tsx",
  "client/src/penalty/PenaltyKings.tsx",
  "client/src/penalty/PenaltyPanels.tsx",
  "client/src/penalty/Stage.web.tsx",
  "client/src/penalty/World.tsx",
  "client/src/shop/ArenaShop.tsx",
  "client/src/shop/LazyArenaShop.tsx",
  "client/src/shop/ShopDialog.tsx",
  "client/src/story/CampaignFrame.tsx",
  "client/src/story/EchoesArchive.tsx",
  "client/src/story/EmberCircuit.tsx",
  "client/src/story/SkyboundCourier.tsx",
  "client/src/story/StoryCanvas.web.tsx",
  "client/src/story/StoryCanvasSignal.tsx",
  "client/src/story/StoryStage.tsx",
  "client/src/story/SunkenSignal.tsx",
  "client/src/story/emberWorld.tsx",
  "client/src/story/skyboundScene.tsx",
  "client/src/turboEffects.tsx",
  "client/src/warmShaders.tsx",
];

test("overlay guard: CI selects this test when a scanned overlay component changes", () => {
  const { d } = current();
  const missing = d.scanned.filter(f => !SCANNED_COMPONENTS.includes(f));
  assert.deepEqual(missing, [], "add these scanned components to SCANNED_COMPONENTS so CI runs this test");
  for (const f of SCANNED_COMPONENTS) {
    const scope = affectedGateScope({ event: "pull_request", files: [f] });
    assert.ok(scope.node === "all" || scope.node.includes("tools/overlay-guard-contract.test.mjs"),
      "changing " + f + " must run the overlay guard contract test");
  }
});

// Each review regression is applied in memory; the working tree is not changed.
function mutate(file, anchor, replacement) {
  const source = read("../" + file);
  assert.ok(source.includes(anchor), file + " is missing anchor " + anchor);
  return { [file]: source.replace(anchor, () => replacement) };
}
const APP_ANCHOR = '{parkedResult ? <ParkedMatchNotice';
function inApp(jsx, extra = "") {
  const o = mutate("client/App.tsx", APP_ANCHOR, jsx + "\n      " + APP_ANCHOR);
  o["client/App.tsx"] = o["client/App.tsx"].replace("function Arena({ signOut }: { signOut: () => void }) {",
    m => m + "\n  const [showRewards] = useState(false);\n") + "\n" + extra;
  return o;
}
function expectNewOverlayFailure(overrides, flag) {
  const { errors } = checkDiscovered(overrides);
  assert.ok(errors.some(e => e.includes(flag)), "expected the contract to reject " + flag + ", got:\n" + errors.join("\n"));
}

test("overlay guard regression: inline && wrapper", () => {
  expectNewOverlayFailure(inApp('{showRewards && <Modal visible transparent><Text>Rewards</Text></Modal>}'), "showRewards");
});

test("overlay guard regression: ternary wrapper", () => {
  expectNewOverlayFailure(inApp('{showRewards ? (<Modal visible transparent><Text>Rewards</Text></Modal>) : null}'), "showRewards");
});

test("overlay guard regression: visible combined with a listed flag", () => {
  for (const expr of ["showRewards || feedbackOpen", "showRewards && !feedbackOpen", "showRewards && feedbackOpen"]) {
    expectNewOverlayFailure(inApp('<Modal visible={' + expr + '} transparent><Text>Rewards</Text></Modal>'), "showRewards");
  }
});

test("overlay guard regression: custom overlay component", () => {
  const component = 'function RewardsDialog({ visible }: { visible: boolean }) { return <Modal visible={visible} transparent><Text>Rewards</Text></Modal>; }\n';
  expectNewOverlayFailure(inApp('<RewardsDialog visible={showRewards} />', component), "showRewards");

  const o = inApp('{showRewards && <RewardsSheet />}', "");
  o["client/App.tsx"] = 'import { RewardsSheet } from "./src/RewardsSheet";\n' + o["client/App.tsx"];
  o["client/src/RewardsSheet.tsx"] = 'export function RewardsSheet() { return <Modal visible transparent><Text>Rewards</Text></Modal>; }\n';
  expectNewOverlayFailure(o, "showRewards");
});

test("overlay guard regression: overlay inside GameTabs", () => {
  const file = "client/src/GameTabs.tsx";
  const o = mutate(file, '{menu.open && (', '{rewards && <Modal visible transparent><Text>Rewards</Text></Modal>}\n        {menu.open && (');
  o[file] = o[file].replace("const menu = useContext(MobileMenuContext);",
    m => m + "\n  const [rewards] = useState(false);");
  expectNewOverlayFailure(o, "rewards");
});

test("overlay guard regression: new in-game overlay state", () => {
  const file = "client/src/cricket/CricketSmash.tsx";
  for (const panel of [
    '<Modal visible transparent><Text>Stats</Text></Modal>',
    '<View><PanelHeader label="Close stats" onClose={()=>setStats(false)}><Text>Stats</Text></PanelHeader></View>',
  ]) {
    const o = mutate(file, "{visible&&help?<Modal", "{stats?" + panel + ":null}\n    {visible&&help?<Modal");
    o[file] = o[file].replace("const [help,setHelp]=useState(false);", m => m + "\n  const [stats,setStats]=useState(false);");
    expectNewOverlayFailure(o, "stats");
  }
  // Adding the new state to the list alone is not enough: the hold must include it too.
  const o = mutate(file, "const held=blocked||help||", "const held=blocked||");
  expectNewOverlayFailure(o, "help");
});

test("overlay guard regression: a new overlay in a game without existing in-game overlays", () => {
  // Use the same kind of modal for a game that previously had no in-game overlays.
  const file = "client/src/Bullseye.tsx";
  const a = analyzer();
  const m = a.mod(file);
  const comp = m.comps.get("Bullseye");
  assert.ok(comp, "Bullseye component exists");
  const root = a.roots({ f: file, name: "Bullseye", node: comp }).at(-1);
  assert.ok(root, "Bullseye renders a root element");
  const start = root.getStart();
  const before = m.text.slice(0, start);
  const after = m.text.slice(root.end);
  const replaced = "<>{rewards?<Modal visible transparent><Text>Rewards</Text></Modal>:null}" + root.getText() + "</>";
  let text = before + replaced + after;
  expectNewOverlayFailure({ [file]: text }, "rewards");
});
