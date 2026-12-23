import { useEffect, useRef } from "react";
import { StyleSheet, View } from "react-native";
import Svg, { Rect, Text as SvgText } from "react-native-svg";
import * as THREE from "three";
import {
  ACCURACY_WINDOW,
  flightPoint,
  HOOP_Y,
  IDEAL_POWER,
  POWER_WINDOW,
  readMeter,
  SHOTS_PER_SESSION,
  type PracticeState,
} from "./freeThrow";

const VIEW_W = 960;
const VIEW_H = 540;

interface CourtScene {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  ball: THREE.Mesh;
  hoop: THREE.Group;
  aim: THREE.Line;
  arc: THREE.Line;
  canvas: HTMLCanvasElement;
}

export function Court({ practice }: { practice: PracticeState }) {
  const hostRef = useRef<HTMLElement | null>(null);
  const sceneRef = useRef<CourtScene | null>(null);
  const practiceRef = useRef(practice);
  practiceRef.current = practice;
  const reading = readMeter(practice);
  const shot = practice.lastShot;
  const shotNumber = Math.min(practice.shotIndex + 1, SHOTS_PER_SESSION);
  const powerTop = 168;
  const powerHeight = 220;
  const powerY = powerTop + (1 - reading.power) * powerHeight;
  const greenTop = powerTop + (1 - (IDEAL_POWER + POWER_WINDOW)) * powerHeight;
  const greenHeight = POWER_WINDOW * 2 * powerHeight;
  const accuracyX = 300 + ((reading.accuracy + 1) / 2) * 360;
  const accuracyGreenX = 300 + ((-ACCURACY_WINDOW + 1) / 2) * 360;
  const accuracyGreenW = ACCURACY_WINDOW * 360;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) {
      return;
    }
    const canvas = document.createElement("canvas");
    canvas.style.width = "100%";
    canvas.style.height = "100%";
    canvas.style.display = "block";
    canvas.style.position = "absolute";
    canvas.style.inset = "0";
    canvas.style.zIndex = "0";
    host.appendChild(canvas);
    let court: CourtScene;
    try {
      court = createCourtScene(canvas);
    } catch {
      canvas.remove();
      return;
    }
    sceneRef.current = court;
    const resize = () => {
      const width = Math.max(1, host.clientWidth);
      const height = Math.max(1, host.clientHeight);
      court.renderer.setSize(width, height, false);
      court.camera.aspect = width / height;
      court.camera.updateProjectionMatrix();
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(host);
    let frame = 0;
    const draw = () => {
      syncCourtScene(court, practiceRef.current);
      court.renderer.render(court.scene, court.camera);
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      court.renderer.dispose();
      canvas.remove();
      sceneRef.current = null;
    };
  }, []);

  return (
    <View ref={hostRef as never} style={styles.court} accessibilityLabel="3D free-throw practice court">
      <Svg style={styles.hud} width="100%" height="100%" viewBox={`0 0 ${VIEW_W} ${VIEW_H}`} pointerEvents="none">
        {practice.phase === "ready" ? null : (
          <>
            <Rect x="868" y={powerTop} width="42" height={powerHeight} fill="rgba(27, 18, 12, 0.82)" stroke="#f6efe6" />
            <Rect x="874" y={greenTop} width="30" height={greenHeight} fill="rgba(125, 206, 130, 0.45)" />
            <Rect x="860" y={powerY - 3} width="58" height="6" fill="#ffe08a" />
            <SvgText x="889" y="156" fill="#f6efe6" fontSize="14" textAnchor="middle">
              {practice.phase === "power" ? "Power" : "Power locked"}
            </SvgText>
            <SvgText x="24" y="108" fill="#f6efe6" fontSize="14">
              {practice.phase === "power"
                ? "Time Shoot to lock power on the green. Left/right aim."
                : practice.phase === "accuracy"
                  ? "Power is locked. Time Shoot to lock accuracy. Left/right aim."
                  : "Shot released"}
            </SvgText>
            {practice.phase === "power" ? null : (
              <>
                <Rect x="300" y="486" width="360" height="28" fill="rgba(27, 18, 12, 0.82)" stroke="#f6efe6" />
                <Rect x={accuracyGreenX} y="490" width={accuracyGreenW} height="20" fill="rgba(125, 206, 130, 0.45)" />
                <Rect x={accuracyX - 3} y="482" width="6" height="36" fill="#ffe08a" />
                <SvgText x="300" y="478" fill="#f6efe6" fontSize="14">
                  {practice.phase === "accuracy" ? "Accuracy: time Shoot in the green" : "Accuracy locked"}
                </SvgText>
              </>
            )}
          </>
        )}
        <Rect x="24" y="18" width="280" height="70" fill="rgba(27, 18, 12, 0.72)" />
        <SvgText x="40" y="48" fill="#f6efe6" fontSize="22" fontWeight="700">
          {`Makes ${practice.makes}`}
        </SvgText>
        <SvgText x="40" y="72" fill="#f6efe6" fontSize="16">
          {`Free throw ${shotNumber} / ${SHOTS_PER_SESSION}`}
        </SvgText>
        {practice.phase === "result" && shot ? (
          <SvgText
            x="480"
            y="120"
            fill={shot.made ? "#d9ffd4" : "#ffd0c4"}
            fontSize="48"
            fontWeight="700"
            textAnchor="middle"
          >
            {shot.made ? "MAKE" : "MISS"}
          </SvgText>
        ) : null}
      </Svg>
    </View>
  );
}

function createCourtScene(canvas: HTMLCanvasElement): CourtScene {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = true;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  const scene = new THREE.Scene();
  scene.background = new THREE.Color("#142033");
  scene.fog = new THREE.Fog("#142033", 22, 42);
  const camera = new THREE.PerspectiveCamera(46, VIEW_W / VIEW_H, 0.1, 60);
  camera.position.set(1.15, 1.95, -2.35);
  camera.lookAt(0, 1.85, 10.2);

  scene.add(new THREE.HemisphereLight("#d7e6ff", "#6a4328", 0.85));
  const sun = new THREE.DirectionalLight("#fff1d6", 1.35);
  sun.position.set(-4.5, 8, -2);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  sun.shadow.camera.near = 1;
  sun.shadow.camera.far = 24;
  sun.shadow.camera.left = -8;
  sun.shadow.camera.right = 8;
  sun.shadow.camera.top = 8;
  sun.shadow.camera.bottom = -8;
  scene.add(sun);
  const fill = new THREE.DirectionalLight("#9eb6d8", 0.35);
  fill.position.set(5, 3, 4);
  scene.add(fill);

  const wood = woodTexture();
  const floor = new THREE.Mesh(
    new THREE.BoxGeometry(14.4, 0.16, 18.2),
    new THREE.MeshStandardMaterial({ map: wood, roughness: 0.72, metalness: 0.04 }),
  );
  floor.position.set(0, -0.08, 7.4);
  floor.receiveShadow = true;
  scene.add(floor);

  const lane = new THREE.Mesh(
    new THREE.BoxGeometry(4.9, 0.03, 6),
    new THREE.MeshStandardMaterial({ color: "#b56d38", roughness: 0.68 }),
  );
  lane.position.set(0, 0.02, 10.4);
  lane.receiveShadow = true;
  scene.add(lane);

  const lineMaterial = new THREE.MeshStandardMaterial({ color: "#f3e2c8", roughness: 0.55 });
  const freeThrowLine = new THREE.Mesh(new THREE.BoxGeometry(3.6, 0.02, 0.08), lineMaterial);
  freeThrowLine.position.set(0, 0.03, 0.1);
  scene.add(freeThrowLine);
  const laneLeft = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.02, 6), lineMaterial);
  laneLeft.position.set(-2.45, 0.03, 10.4);
  scene.add(laneLeft);
  const laneRight = laneLeft.clone();
  laneRight.position.x = 2.45;
  scene.add(laneRight);

  const shooter = new THREE.Group();
  const body = new THREE.Mesh(
    new THREE.CylinderGeometry(0.16, 0.2, 0.7, 16),
    new THREE.MeshStandardMaterial({ color: "#1f4e79", roughness: 0.55 }),
  );
  body.position.y = 0.55;
  body.castShadow = true;
  const head = new THREE.Mesh(
    new THREE.SphereGeometry(0.16, 18, 14),
    new THREE.MeshStandardMaterial({ color: "#f0c7a0", roughness: 0.6 }),
  );
  head.position.y = 1.08;
  head.castShadow = true;
  shooter.add(body, head);
  shooter.position.set(-0.42, 0, 0.05);
  scene.add(shooter);

  const hoop = createHoop();
  scene.add(hoop);

  const ball = new THREE.Mesh(
    new THREE.SphereGeometry(0.13, 28, 20),
    new THREE.MeshStandardMaterial({ map: ballTexture(), roughness: 0.48, metalness: 0.02 }),
  );
  ball.castShadow = true;
  scene.add(ball);

  const aim = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]),
    new THREE.LineBasicMaterial({ color: "#ffe08a" }),
  );
  scene.add(aim);

  const arc = new THREE.Line(
    new THREE.BufferGeometry(),
    new THREE.LineBasicMaterial({ color: "#fff4d6" }),
  );
  arc.visible = false;
  scene.add(arc);

  return { renderer, scene, camera, ball, hoop, aim, arc, canvas };
}

function createHoop(): THREE.Group {
  const group = new THREE.Group();
  const pole = new THREE.Mesh(
    new THREE.CylinderGeometry(0.07, 0.09, 3.3, 14),
    new THREE.MeshStandardMaterial({ color: "#8d99a6", metalness: 0.45, roughness: 0.35 }),
  );
  pole.position.set(0, 1.65, 0.85);
  pole.castShadow = true;
  const board = new THREE.Mesh(
    new THREE.BoxGeometry(1.8, 1.1, 0.08),
    new THREE.MeshStandardMaterial({
      color: "#f7f3ec",
      roughness: 0.32,
      metalness: 0.04,
      emissive: "#8d8478",
      emissiveIntensity: 0.22,
    }),
  );
  board.position.set(0, 3.4, 0.35);
  board.castShadow = true;
  const frame = new THREE.Mesh(
    new THREE.BoxGeometry(1.86, 1.16, 0.04),
    new THREE.MeshStandardMaterial({ color: "#c9c1b6", roughness: 0.4 }),
  );
  frame.position.set(0, 3.4, 0.31);
  const target = new THREE.Mesh(
    new THREE.BoxGeometry(0.59, 0.45, 0.02),
    new THREE.MeshStandardMaterial({ color: "#efe7dc", roughness: 0.4 }),
  );
  target.position.set(0, 3.22, 0.4);
  const rim = new THREE.Mesh(
    new THREE.TorusGeometry(0.26, 0.035, 12, 28),
    new THREE.MeshStandardMaterial({ color: "#e25822", metalness: 0.55, roughness: 0.28 }),
  );
  rim.rotation.x = Math.PI / 2;
  rim.position.set(0, HOOP_Y, 0);
  rim.castShadow = true;
  const net = new THREE.Mesh(
    new THREE.CylinderGeometry(0.2, 0.12, 0.38, 12, 1, true),
    new THREE.MeshStandardMaterial({
      color: "#f7f4ee",
      roughness: 0.7,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.72,
    }),
  );
  net.position.set(0, HOOP_Y - 0.2, 0);
  const boardLight = new THREE.PointLight("#fff6e8", 6, 8);
  boardLight.position.set(0, 3.5, -0.6);
  group.add(pole, frame, board, target, rim, net, boardLight);
  return group;
}

function syncCourtScene(court: CourtScene, practice: PracticeState): void {
  const shot = practice.lastShot;
  const ballWorld = shot
    ? practice.phase === "flying"
      ? flightPoint(shot, practice.flightTime)
      : shot.arc[shot.arc.length - 1]
    : { x: 0.34, y: 1.22, z: 0.62 };
  court.ball.position.set(ballWorld.x, ballWorld.y, ballWorld.z);
  court.ball.rotation.x += 0.04;
  court.ball.rotation.y += 0.03;
  court.hoop.position.set(practice.hoopX, 0, practice.hoopZ);
  const reading = readMeter(practice);
  const aimPoints = [
    new THREE.Vector3(0, 0.04, 0.2),
    new THREE.Vector3(reading.direction * 2.6, 0.04, 11.6),
  ];
  court.aim.geometry.dispose();
  court.aim.geometry = new THREE.BufferGeometry().setFromPoints(aimPoints);
  if (shot) {
    court.arc.visible = true;
    court.arc.geometry.dispose();
    court.arc.geometry = new THREE.BufferGeometry().setFromPoints(
      shot.arc.map((point) => new THREE.Vector3(point.x, point.y, point.z)),
    );
  } else {
    court.arc.visible = false;
  }
  const projected = new THREE.Vector3(practice.hoopX, HOOP_Y, practice.hoopZ).project(court.camera);
  const width = court.canvas.clientWidth || 1;
  const height = court.canvas.clientHeight || 1;
  court.canvas.dataset.hoopX = String(((projected.x + 1) / 2) * width);
  court.canvas.dataset.hoopY = String(((-projected.y + 1) / 2) * height);
}

function woodTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 256;
  const context = canvas.getContext("2d");
  if (!context) {
    return new THREE.CanvasTexture(canvas);
  }
  context.fillStyle = "#c9844a";
  context.fillRect(0, 0, 256, 256);
  for (let y = 0; y < 256; y += 16) {
    context.fillStyle = y % 32 === 0 ? "#b8733d" : "#d09258";
    context.fillRect(0, y, 256, 8);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(4, 6);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function ballTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 128;
  const context = canvas.getContext("2d");
  if (!context) {
    return new THREE.CanvasTexture(canvas);
  }
  context.fillStyle = "#e8772e";
  context.fillRect(0, 0, 256, 128);
  context.strokeStyle = "#3a1d10";
  context.lineWidth = 4;
  context.beginPath();
  context.moveTo(128, 0);
  context.lineTo(128, 128);
  context.moveTo(0, 64);
  context.lineTo(256, 64);
  context.stroke();
  context.beginPath();
  context.arc(64, 64, 46, 0, Math.PI * 2);
  context.arc(192, 64, 46, 0, Math.PI * 2);
  context.stroke();
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

const styles = StyleSheet.create({
  court: {
    width: "100%",
    aspectRatio: 960 / 540,
    borderWidth: 3,
    borderColor: "#6d432c",
    borderRadius: 16,
    overflow: "hidden",
    backgroundColor: "#142033",
    position: "relative",
  },
  hud: {
    ...StyleSheet.absoluteFill,
    zIndex: 1,
  },
});
