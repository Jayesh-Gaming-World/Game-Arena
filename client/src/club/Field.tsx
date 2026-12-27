import React, { createContext, memo, useContext, useId } from "react";
import Svg, {
  Circle,
  Defs,
  Ellipse,
  G,
  Line,
  LinearGradient,
  Path,
  RadialGradient,
  Rect,
  Stop,
  Text as Label,
} from "react-native-svg";
import { Match, pockets, clamp } from "./match";
import { objectBallTrajectory, poolCueGuide } from "./aimTrajectory";

const series = (n: number) => Array.from({ length: n }, (_, i) => i);
const palettes = {
  felt: ["#188663", "#034839"],
  wood: ["#dc9252", "#562619"],
  sea: ["#00a69e", "#004773"],
  grass: ["#b2e757", "#379742"],
  sky: ["#535899", "#ffbf75"],
  night: ["#191332", "#006ca5"],
  court: ["#3096ea", "#123491"],
  red: ["#ff7655", "#b60033"],
  gold: ["#fff181", "#e58119"],
};
// Paused club games keep their SVGs in the document. Each visible field must
// resolve its fills to its own definitions, independent of mount order.
const GradientScope = createContext("");
function usePaint() {
  const scope = useContext(GradientScope);
  return (key: string) => `url(#${scope}${key})`;
}
const colors = [
  "#fefcee",
  "#ffbe0b",
  "#3867fa",
  "#fc4135",
  "#a44bf8",
  "#ff791b",
  "#00b564",
  "#92234b",
  "#181729",
];
const Lighting = memo(function Lighting() {
  const scope = useContext(GradientScope);
  return (
    <Defs>
      {Object.entries(palettes).map(([id, c]) => (
        <LinearGradient
          id={scope + id}
          key={id}
          x1="0%"
          x2="20%"
          y1="0%"
          y2="100%"
        >
          <Stop offset="0" stopColor={c[0]} />
          <Stop offset="1" stopColor={c[1]} />
        </LinearGradient>
      ))}
      <RadialGradient id={scope + "shine"} cx="32%" cy="25%" r="78%">
        <Stop offset="0" stopColor="white" stopOpacity={0.68} />
        <Stop offset=".33" stopColor="white" stopOpacity={0} />
        <Stop offset=".75" stopColor="#00152a" stopOpacity={0.12} />
        <Stop offset="1" stopColor="#00122a" stopOpacity={0.76} />
      </RadialGradient>
    </Defs>
  );
});
function Orb({
  x,
  y,
  n = 0,
  r = 10,
}: {
  x: number;
  y: number;
  n?: number;
  r?: number;
}) {
  const paint = usePaint();
  return (
    <G transform={"translate(" + x + " " + y + ")"}>
      <Circle cy={3} r={r + 1} fill="#000" opacity={0.38} />
      <Circle r={r} fill={n > 8 ? "#fff" : colors[n]} />
      {n > 8 && (
        <Path d="M-8 -6H8Q12 0 8 6H-8Q-12 0 -8 -6" fill={colors[n - 8]} />
      )}
      {n > 0 && (
        <>
          <Circle r={5.5} fill="white" />
          <Label
            y={2.7}
            fontSize={7.5}
            textAnchor="middle"
            fontWeight="bold"
            fill="#07101a"
          >
            {n}
          </Label>
        </>
      )}
      <Circle r={r} fill={paint("shine")} />
    </G>
  );
}
const Table = memo(function Table() {
  const paint = usePaint();
  return (
    <>
      <Rect width={360} height={500} fill="#0a191d" />
      <Rect
        x={23}
        y={2}
        width={314}
        height={496}
        rx={24}
        fill={paint("wood")}
        stroke="#f2ba74"
        strokeWidth={2}
      />
      <Rect
        x={37}
        y={11}
        width={286}
        height={478}
        rx={17}
        fill="#095440"
        stroke="#201314"
        strokeWidth={4}
      />
      <Rect
        x={48}
        y={22}
        width={264}
        height={456}
        fill={paint("felt")}
        stroke="#42bf8d"
        strokeWidth={2}
      />
      <Path
        d="M48 374H312M130 374a50 50 0 0 0 100 0"
        stroke="#c3ffde"
        opacity={0.29}
        fill="none"
      />
      {series(8).map((i) => (
        <G key={i}>
          {[31, 329].map((x) => (
            <Path
              key={x}
              d={"M" + x + " " + (50 + 57 * i) + "l3 5 -3 5 -3 -5z"}
              fill="#ffe6a8"
            />
          ))}
        </G>
      ))}
      {pockets.map((p, i) => (
        <Circle
          key={i}
          cx={p.x}
          cy={p.y}
          r={15}
          stroke="#c89554"
          strokeWidth={3}
          fill="#020809"
        />
      ))}
    </>
  );
});
function Guide({ m }: { m: Match }) {
  const paint = usePaint();
  const b = m.cue,
    x = Math.cos(m.angle),
    y = Math.sin(m.angle),
    pool = m.kind === "pool";
  let length = pool ? 480 : m.powerSpeed ** 2 / 302;
  if (pool) {
    length = poolCueGuide(b, m.angle, m.balls).length;
  } else {
    for (let l = 0; l < length; l += 2) {
      const u = b.x + l * x,
        v = b.y + l * y;
      if (
        u < 45 ||
        u > 315 ||
        v < 38 ||
        v > 462 ||
        m.green.blocks.some(
          (a) =>
            Math.abs(a.x - u) < a.w / 2 + 8 &&
            Math.abs(a.y - v) < a.h / 2 + 8,
        )
      ) {
        length = l;
        break;
      }
    }
  }
  return (
    <G
      transform={
        "translate(" +
        b.x +
        " " +
        b.y +
        ") rotate(" +
        (m.angle * 180) / Math.PI +
        ")"
      }
    >
      <Line
        x1={10}
        x2={length}
        stroke="white"
        strokeWidth={2}
        strokeDasharray="4 5"
        opacity={0.88}
      />
      <Circle cx={length} r={pool ? 10 : 7} fill="#ffffff33" stroke="white" />
      {pool && (
        <Path
          d={
            "M-" +
            (14 + m.power * 0.25) +
            " -2L-175 -5V5L-" +
            (14 + m.power * 0.25) +
            " 2Z"
          }
          fill={paint("wood")}
          stroke="#ffe19c"
        />
      )}
    </G>
  );
}
function TargetTrajectory({ m }: { m: Match }) {
  if (m.kind !== "pool") return null;
  const target = objectBallTrajectory(m.cue, m.angle, m.balls);
  if (!target) return null;
  const back = 9;
  const wing = 4.6;
  const tipX = target.end.x;
  const tipY = target.end.y;
  const bx = tipX - target.dir.x * back;
  const by = tipY - target.dir.y * back;
  const px = -target.dir.y * wing;
  const py = target.dir.x * wing;
  const arrow = `M${tipX} ${tipY}L${bx + px} ${by + py}L${bx - px} ${by - py}Z`;
  // Keep the dashed shaft from running through the arrowhead.
  const shaft = Math.max(0, target.length - 8);
  const shaftEnd = {
    x: target.start.x + target.dir.x * shaft,
    y: target.start.y + target.dir.y * shaft,
  };
  return (
    <G pointerEvents="none">
      <Line
        x1={target.start.x}
        y1={target.start.y}
        x2={target.end.x}
        y2={target.end.y}
        stroke="#ffcf6a"
        strokeWidth={7}
        strokeLinecap="round"
        opacity={0.32}
      />
      <Line
        x1={target.start.x}
        y1={target.start.y}
        x2={shaftEnd.x}
        y2={shaftEnd.y}
        stroke="#1a1208"
        strokeWidth={3.6}
        strokeLinecap="round"
        strokeDasharray="6 4"
        opacity={0.55}
      />
      <Line
        x1={target.start.x}
        y1={target.start.y}
        x2={shaftEnd.x}
        y2={shaftEnd.y}
        stroke="#ffe7a8"
        strokeWidth={2.3}
        strokeLinecap="round"
        strokeDasharray="6 4"
        opacity={0.98}
      />
      <Path d={arrow} fill="#ffe7a8" stroke="#3a2408" strokeWidth={0.8} />
    </G>
  );
}
const Island = memo(function Island() {
  const paint = usePaint();
  return (
    <>
      <Rect width={360} height={500} fill={paint("sea")} />
      {series(40).map((i) => (
        <Path
          key={i}
          d={"M" + (i % 2 ? 326 : 0) + " " + i * 13 + "q8 -6 16 0t16 0"}
          stroke="#61fbee"
          strokeWidth={2}
          fill="none"
          opacity={0.43}
        />
      ))}
      <Rect
        x={31}
        y={31}
        width={298}
        height={445}
        rx={18}
        fill="#6a4933"
        stroke="#58e7d7"
        strokeWidth={5}
      />
      <Rect
        x={34}
        y={27}
        width={292}
        height={446}
        rx={16}
        fill={paint("grass")}
        stroke="#ffe09b"
        strokeWidth={9}
      />
      {series(10).map((i) => (
        <Rect
          key={i}
          x={40}
          y={48 + 42 * i}
          width={280}
          height={21}
          fill="#16612f"
          opacity={0.115}
        />
      ))}
      {series(8).map((i) => (
        <G
          key={i}
          transform={
            "translate(" +
            (i % 2 ? 346 : 13) +
            " " +
            (22 + ((i * 137) % 470)) +
            ") rotate(" +
            i * 33 +
            ")"
          }
        >
          {series(6).map((j) => (
            <Path
              key={j}
              d="M0 0Q16 -20 31 3Q17 -4 0 5"
              rotation={60 * j}
              fill={j % 2 ? "#49bc63" : "#12845a"}
              stroke="#0b6e4b"
            />
          ))}
        </G>
      ))}
    </>
  );
});
function Golf({ m }: { m: Match }) {
  const paint = usePaint();
  const { cup, blocks, sand, portal } = m.green;
  return (
    <>
      <Island />
      {sand && (
        <Ellipse
          cx={sand.x}
          cy={sand.y}
          rx={34}
          ry={33}
          fill="#ffdd92"
          stroke="#bd9648"
          strokeWidth={3}
        />
      )}
      {portal.map((p, i) => (
        <G key={i}>
          <Circle
            cx={p.x}
            cy={p.y}
            r={18}
            fill="#052335"
            stroke="#acfffe"
            strokeWidth={4}
          />
          <Circle
            cx={p.x}
            cy={p.y}
            r={10 + 4 * Math.sin(m.t * 4)}
            fill="none"
            stroke="#00eafa"
            strokeWidth={3}
          />
        </G>
      ))}
      {blocks.map((a, i) => (
        <G key={i}>
          <Rect
            x={a.x - a.w / 2}
            y={a.y - a.h / 2 + 5}
            width={a.w}
            height={a.h}
            rx={6}
            fill="#634824"
          />
          <Rect
            x={a.x - a.w / 2}
            y={a.y - a.h / 2}
            width={a.w}
            height={a.h}
            rx={6}
            fill={paint("wood")}
            stroke="#fff1a4"
            strokeWidth={2}
          />
        </G>
      ))}
      <G transform={"translate(" + cup.x + " " + cup.y + ")"}>
        <Ellipse
          rx={13}
          ry={10}
          fill="#112524"
          stroke="white"
          strokeWidth={2}
        />
        <Path d="M0 0V-53" stroke="white" strokeWidth={3} />
        <Path d="M1 -54l32 10 -32 11" fill="#ff3940" />
      </G>
    </>
  );
}
const Valley = memo(function Valley() {
  const paint = usePaint();
  return (
    <>
      <Rect width={360} height={500} fill={paint("sky")} />
      <Circle cx={263} cy={98} r={74} fill="#ffd28b" opacity={0.26} />
      <Circle cx={263} cy={98} r={44} fill="#fff5c9" />
      <Path
        d="M0 150L80 48 109 87 125 74 220 185 325 70 360 116V500H0Z"
        fill="#805c73"
      />
      <Path
        d="M43 95L80 48 109 87 125 74 158 113 126 92 113 108 88 79 77 96 74 80Z M283 116L325 70 360 116 329 97 320 110 311 98Z"
        fill="#ffe2c6"
      />
      <Path d="M0 103Q150 248 360 137V500H0" fill="#35595c" />
      <Path d="M0 241Q180 200 360 232V500H0Z" fill={paint("gold")} />
      {series(30).map((i) => (
        <Path
          key={i}
          transform={
            "translate(" +
            (i % 2 ? 360 - i * 3 : i * 3) +
            " " +
            (287 - i * 2) +
            ") scale(" +
            (2.1 - i * 0.05) +
            ")"
          }
          d="M0 -91L-14 -53H-8L-21 -26H-12L-29 0H29L12 -26H21L8 -53H14Z"
          fill={i % 2 ? "#11393b" : "#174347"}
        />
      ))}
      <Path d="M0 295L143 259 0 500M360 285L225 265 360 500" fill="#895637" />
    </>
  );
});
function Archery({ m }: { m: Match }) {
  const p = m.target,
    k = m.phase === "flight" ? clamp(m.flight / 0.62, 0, 1) : 0;
  const zoom = 1 + k * k * 0.85;
  return (
    <>
      <Valley />
      <G
        transform={
          "translate(180 207) scale(" +
          zoom +
          ") translate(" +
          (-180 - (p.x - 180) * k + " " + (-207 - (p.y - 207) * k) + ")")
        }
      >
        <G transform={"translate(" + p.x + " " + p.y + ")"}>
          <Path
            d="M-57 121L0 -38 57 121"
            fill="none"
            stroke="#613825"
            strokeWidth={10}
          />
          <Circle r={96} fill="#743821" stroke="#f5be77" strokeWidth={4} />
          {series(10).map((i) => (
            <Circle
              key={i}
              r={90 - 9 * i}
              fill={
                ["#fff5de", "#2a273a", "#1597e3", "#fd3e34", "#ffcc16"][
                  Math.floor(i / 2)
                ]
              }
              stroke={i === 3 ? "#aaa" : "#39202b"}
              strokeWidth={0.7}
            />
          ))}
          {m.impacts.map((hit, i) => (
            <G key={i} transform={"translate(" + hit.x + " " + hit.y + ")"}>
              <Circle r={3.7} fill="#101828" stroke="white" />
              <Path d="M0 0l-6 -12" stroke="#49291c" strokeWidth={2} />
              <Path d="M-7 -12l-5 -4 3 8 6 1Z" fill="#fff" />
            </G>
          ))}
        </G>
        {k > 0 && (
          <Path
            d={
              "M" +
              (180 + (m.hitX - 180) * k) +
              " " +
              (458 + (m.hitY - 458) * k) +
              "l-9 " +
              (90 - 70 * k)
            }
            stroke="#291818"
            strokeWidth={5}
          />
        )}
      </G>
      {k === 0 && (
        <>
          {series(8).map((i) => (
            <Line
              key={i}
              x1={(m.t * m.wind * 26 + 400 * i + 36000) % 360}
              y1={64 + i * 36}
              x2={((m.t * m.wind * 26 + 400 * i + 36000) % 360) + m.wind * 4}
              y2={64 + i * 36}
              stroke="white"
              opacity={0.68}
            />
          ))}
          <Path
            d="M0 357Q93 437 180 403Q267 437 360 357"
            stroke="#452333"
            strokeWidth={17}
            fill="none"
          />
          <Path
            d="M0 357L180 488 360 357"
            stroke="#fff6e5"
            strokeWidth={2}
            fill="none"
          />
          <Path d="M180 500V340" stroke="#232136" strokeWidth={8} />
          <Path d="M180 319l-10 32 10-4 10 4Z" fill="#eee" />
          <G transform={"translate(" + m.ax + " " + m.ay + ")"}>
            <Circle r={17} stroke="black" fill="none" strokeWidth={4} />
            <Circle r={17} stroke="white" fill="none" strokeWidth={2} />
            <Path d="M-25 0H25M0 -25V25" stroke="#181929" strokeWidth={2} />
          </G>
        </>
      )}
    </>
  );
}
const Stadium = memo(function Stadium() {
  const paint = usePaint();
  return (
    <>
      <Rect width={360} height={500} fill={paint("night")} />
      {series(8).map((i) => (
        <G key={i}>
          <Path
            d={"M" + i * 50 + " 20l-110 278h220Z"}
            fill="#90f2ff"
            opacity={0.06}
          />
          <Circle cx={i * 50} cy={23} r={6} fill="white" />
        </G>
      ))}
      <Path d="M0 95L360 95M0 105H360" stroke="#ef419f" strokeWidth={3} />
      <Path
        d="M65 127H295L350 409H10Z"
        fill={paint("court")}
        stroke="white"
        strokeWidth={3}
      />
      <Path d="M180 127V409" stroke="white" strokeWidth={2} />
      <Path d="M10 412H350V428H10Z" fill="#0b285b" />
      <Rect
        x={39}
        y={202}
        width={282}
        height={36}
        fill="#050c27"
        opacity={0.85}
      />
      {series(5).map((i) => (
        <Line
          key={i}
          x1={39}
          x2={321}
          y1={202 + i * 8}
          y2={202 + i * 8}
          stroke="#526698"
        />
      ))}
      <Path
        d="M39 245V202H321V245"
        stroke="white"
        strokeWidth={4}
        fill="none"
      />
    </>
  );
});
function Paddle({ x, y, s }: { x: number; y: number; s: number }) {
  const paint = usePaint();
  return (
    <G
      transform={"translate(" + x + " " + y + ") scale(" + s + ") rotate(-28)"}
    >
      <Rect
        x={-9}
        y={19}
        width={18}
        height={59}
        rx={5}
        fill={paint("wood")}
        stroke="#ffde99"
        strokeWidth={2}
      />
      <Ellipse cy={4} rx={34} ry={38} fill="#f3ba80" />
      <Ellipse
        rx={34}
        ry={38}
        fill={s < 0 ? "#161328" : paint("red")}
        stroke="#121022"
        strokeWidth={3}
      />
      <Path d="M-14 30H14" stroke="white" strokeWidth={3} />
    </G>
  );
}
function Ping({ m }: { m: Match }) {
  const d = clamp(m.depth, 0, 1),
    k = 1 / (1 + d * 0.55),
    x =
      180 +
      ((m.phase === "ready" && m.dir === 1 ? m.paddle : m.cue.x) - 180) * k,
    y = 407 - 279 * d * k * 1.55,
    progress = m.dir === 1 ? d : 1 - d,
    // Bounce on the receiving half, with a lower arc on a smash.
    lift =
      (m.pace > 2.5 ? 33 : 58) *
      Math.abs(Math.sin((progress - 0.72) * Math.PI)),
    height = y - 12 - lift * k;
  return (
    <>
      <Stadium />
      <Paddle x={180 + (m.enemy - 180) * 0.65} y={111} s={-0.74} />
      <Ellipse
        cx={x}
        cy={y}
        rx={12 * k}
        ry={6 * k}
        fill="black"
        opacity={0.42}
      />
      <Paddle x={m.paddle} y={417} s={1} />
      {m.phase === "flight" && (
        <Line
          x1={x}
          y1={height}
          x2={x - (m.targetX - m.from) * 0.12}
          y2={height + m.dir * 32}
          stroke="#ffde7a"
          strokeWidth={12 * k}
          strokeLinecap="round"
          opacity={0.42}
        />
      )}
      {m.phase === "flight" &&
        m.dir < 0 &&
        d <= 0.32 &&
        Math.abs(m.cue.x - m.paddle) <= 45 && (
          <Ellipse
            cx={m.paddle}
            cy={417}
            rx={44}
            ry={47}
            stroke="#79ffe8"
            strokeWidth={3}
            fill="none"
          />
        )}
      <Circle
        cx={x}
        cy={height}
        r={12 * k}
        fill="#ffbf34"
        stroke="white"
        strokeWidth={2}
      />
    </>
  );
}
export function Field({ m }: { m: Match }) {
  const prefix = `club-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}-`;
  return (
    <GradientScope.Provider value={prefix}>
      <Svg width="100%" height="100%" viewBox="0 0 360 500" pointerEvents="none">
        <Lighting />
        {m.kind === "arrow" ? (
          <Archery m={m} />
        ) : m.kind === "spin" ? (
          <Ping m={m} />
        ) : (
          <>
            {m.kind === "pool" ? <Table /> : <Golf m={m} />}
            {!m.cpu && m.phase === "ready" && <Guide m={m} />}
            {m.balls
              .filter((b) => !b.out)
              .map((b) => (
                <Orb key={b.n} {...b} r={m.kind === "pool" ? 10 : 8} />
              ))}
            {!m.cpu && m.phase === "ready" && <TargetTrajectory m={m} />}
          </>
        )}
      </Svg>
    </GradientScope.Provider>
  );
}
