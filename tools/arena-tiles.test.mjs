import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { runInNewContext } from "node:vm";

const ts = createRequire(new URL("../client/package.json", import.meta.url))("typescript");
const read = file => readFileSync(new URL("../client/" + file, import.meta.url), "utf8");
const jsx = (type, props) => ({ type, props });
const native = { Platform: { OS: "web" }, StyleSheet: { create: x => x } };
let screenRegistration;
function load(source) {
  const { outputText } = ts.transpileModule(source, {
    fileName: "tiles.tsx",
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  const exports = {};
  const modules = { "react/jsx-runtime": { jsx, jsxs: jsx }, "react-native": native, "./club/arenaDuel": screenRegistration };
  runInNewContext(outputText, {
    exports, require: id => modules[id] ?? id, ...native, selectGame() {},
    View:"View", Image:"Image", Text:"Text", Pressable:"Pressable", Svg:"Svg", Path:"Path",
    LiteTileArt:"LiteTileArt", TileSnow:"TileSnow",
  });
  return exports;
}

const duelSource = read("src/club/arenaDuel.ts");
screenRegistration = load(duelSource.slice(duelSource.indexOf("export const SCREENS"), duelSource.indexOf("export type OriginalGame")));
const { winterArenaLayout } = load(read("src/WinterArena.tsx"));
// Execute the real card, catalog and card styles without starting Expo or the lobby.
const app = read("App.tsx");
const { ARENA_CARDS, GAME_ROUTES, gameId, renderArenaCard } = load([
  read("src/gameCatalog.ts"),
  app.slice(app.indexOf("/** Gives the web stylesheet"), app.indexOf("type OnlineMatch =")),
  "const styles = {", app.slice(app.indexOf("  arenaCard: {"), app.indexOf("  arenaFeedbackWidget: {")), "};",
  "export { renderArenaCard };",
].join("\n"));
const modes = {
  "Live 1v1": ["Hyper Puck", "Spin Clash", "Turbo Rush"],
  "2P Turns": ["Pool Masters", "Bullseye", "Strike Zone", "Cricket Smash", "Penalty Kings"],
  "2P Duel": ["Fast Hoops", "Galaxy Blitz", "Arrow Legends", "Mini Golf Paradise"],
};
// Solo-only titles must not advertise multiplayer.
const solo = ["Hyper Puck V2", "Sunken Signal", "Ember Circuit", "Skybound Courier", "Echoes of the Archive"];
const hints = { "Live 1v1":"Live head-to-head", "2P Turns":"Take turns with your opponent", "2P Duel":"Paired score challenge" };
const children = node => [node.props.children].flat().filter(Boolean);
const part = (node, name) => children(node).find(n => n.props?.dataSet?.part === name);
const style = node => Object.assign({}, ...[node.props.style].flat().filter(Boolean));

// Reserve 0.65 em per character for bold captions. This checks the layout budget, not rendered glyphs.
function width(node) {
  const s = style(node);
  if (node.type === "Text") return node.props.children.length * (s.fontSize * 0.65 + (s.letterSpacing ?? 0));
  if (node.type === "Svg") return node.props.width;
  const items = children(node);
  const content = items.reduce((sum, item) => sum + width(item), 0) + Math.max(0, items.length - 1) * (s.gap ?? 0);
  const edges = 2 * ((s.paddingHorizontal ?? 0) + (s.borderWidth ?? 0)) + (s.borderLeftWidth ?? 0) + (s.marginLeft ?? 0);
  return Math.max(s.minWidth ?? 0, content + edges);
}

for (const lite of [false,true]) {
  test((lite ? "Lite" : "Normal") + " lobby shows the correct accessible multiplayer mode on the multiplayer and solo catalog tiles", () => {
    assert.deepEqual(Array.from(ARENA_CARDS, c => c.title).sort(), [...Object.values(modes).flat(), ...solo].sort());
    for (const [w,h] of [[320,568], [480,320], [568,320], [390,844], [844,390], [1024,420], [1440,460], [1920,480], [768,1024], [1280,800], [1920,1080]]) {
      const layout = winterArenaLayout(w,h);
      for (const card of ARENA_CARDS) {
        if (solo.includes(card.title)) {
          const tile = renderArenaCard(card, layout, () => {}, lite);
          assert.equal(tile.props.accessibilityLabel, card.title);
          assert.equal(part(tile, "multiplayer"), undefined);
          continue;
        }
        const mode = Object.keys(modes).find(key => modes[key].includes(card.title));
        const context = card.title+" at "+w+"×"+h;
        let pressed = 0;
        const tile = renderArenaCard(card, layout, () => pressed++, lite);
        assert.equal(children(tile)[0].type === "LiteTileArt",lite);
        assert.ok(tile.props.accessible && !tile.props.disabled);
        assert.equal(tile.props.accessibilityRole,"button");
        assert.equal(tile.props.accessibilityLabel,card.title);
        assert.equal(tile.props.accessibilityHint,"Multiplayer available. "+hints[mode]);
        tile.props.onPress();
        assert.equal(pressed,1);

        const marker = part(tile,"multiplayer"), play = part(tile,"badge");
        assert.equal(marker.props.pointerEvents,"none");
        const caption = children(marker).find(n => n.type === "Text");
        assert.equal(caption.props.children,mode,context);
        assert.equal(caption.props.numberOfLines,1);
        assert.ok(style(caption).fontSize >= 9,context);
        const a = style(marker), b = style(play);
        const gap = layout.cardWidth - a.left - width(marker) - width(play) - b.right;
        assert.ok(gap >= 2,context+" multiplayer and play overlap by "+(-gap)+"px");
        const plate = part(tile,"plate"), name = part(plate,"name");
        assert.equal(name.props.children,card.title);
        const textHeight = children(plate).reduce((sum,n) => sum+style(n).lineHeight,0);
        const labelTop = layout.cardHeight - style(plate).paddingBottom - textHeight;
        assert.ok(Math.max(a.top+a.height,b.top+b.height) + 3 <= labelTop,context+" badges crowd the title");
      }
    }
  });

  test((lite ? "Lite" : "Normal") + " coming-soon tiles have no multiplayer affordance", () => {
    for (const card of ARENA_CARDS) {
      const tile = renderArenaCard(card,winterArenaLayout(390,844),undefined,lite);
      assert.ok(tile.props.disabled);
      assert.equal(tile.props.onPress,undefined);
      assert.equal(tile.props.accessibilityHint,undefined);
      assert.equal(tile.props.accessibilityLabel,card.title+", coming soon");
      assert.equal(part(tile,"multiplayer"),undefined);
      assert.equal(children(part(tile,"badge"))[0].props.children,"SOON");
    }
  });
}

test("lobby tiles reserve no standalone Shop row now that Shop & Inventory lives in Arena Currency", () => {
  for (const [w,h] of [[1280,800],[390,844],[320,568],[844,390]]) {
    const layout = winterArenaLayout(w,h);
    const rows = Math.ceil(12 / layout.columns);
    const expected = layout.welcomeLine + layout.titleSize + layout.titleGap * 2
      + layout.gridGap * (rows - 1) + layout.bottomPad + rows * layout.cardHeight;
    assert.equal(layout.minimumContentHeight, expected, w + "x" + h);
    assert.ok(layout.cardHeight >= (layout.columns === 2 ? 84 : 56));
  }
  assert.doesNotMatch(app, /arenaShopButton/);
  assert.match(app, /nativeID="arena-shop-open"/);
});

test("the shared registry preserves all slot indices, game IDs and route screens", () => {
  const expected = [
    ["basketball","basketball","game"], ["bullseye","bullseye","bullseye"],
    ["galaxy-blitz","galaxy_blitz","galaxy"], ["turbo-rush","turbo_rush","turbo"],
    ["penalty-kings","penalty","penalty"], ["strike-zone","strike_zone","bowling"],
    ["cricket-smash","cricket","cricket"], ["hyper-puck","hyper_puck","hyperpuck"],
    ["hyper-puck-v2","hyper_puck_v2","hyperpuckv2"], ["pool-masters","pool_masters","club"],
    ["spin-clash","spin_clash","club"], ["arrow-legends","arrow_legends","club"],
    ["mini-golf-paradise","mini_golf_paradise","club"], ["sunken-signal","sunken_signal","sunken"],
    ["ember-circuit","ember_circuit","ember"], ["skybound-courier","skybound_courier","skybound"],
    ["echoes-archive","echoes_archive","archive"],
  ];
  assert.deepEqual(Array.from(GAME_ROUTES, ({ card, index, screen }) => {
    assert.equal(card, ARENA_CARDS[index]);
    assert.match(card.image, /\.webp$/);
    assert.match(card.thumb, /\/medium\//);
    return [card.slug, gameId(card.slug), screen];
  }), expected);
});
