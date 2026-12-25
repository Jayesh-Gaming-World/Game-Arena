import { useEffect, useState } from "react";
import { Asset } from "expo-asset";
import * as T from "three";
import { getGraphicsQuality, isLowQualityMode, useGraphicsQuality } from "../graphicsQuality";

const sources = {
  outfield: require("../../assets/cricket/outfield.jpg") as number,
  turfNormal: require("../../assets/cricket/turf_n.jpg") as number,
  pitch: require("../../assets/cricket/pitch.png") as number,
  pitchNormal: require("../../assets/cricket/pitch_n.jpg") as number,
  boards: require("../../assets/cricket/boards.jpg") as number,
  screen: require("../../assets/cricket/screen.jpg") as number,
};
export type CricketTexture = keyof typeof sources;
// Half-size copies for Medium, built by tools/build-medium-art.py.
const mediumSources: Record<CricketTexture, number> = {
  outfield: require("../../assets/cricket/medium/outfield.jpg") as number,
  turfNormal: require("../../assets/cricket/medium/turf_n.jpg") as number,
  pitch: require("../../assets/cricket/medium/pitch.webp") as number,
  pitchNormal: require("../../assets/cricket/medium/pitch_n.jpg") as number,
  boards: require("../../assets/cricket/medium/boards.jpg") as number,
  screen: require("../../assets/cricket/medium/screen.jpg") as number,
};

// Kept for the life of the page so re-entering a match never downloads or decodes twice.
const cache = new Map<number, Promise<T.Texture>>();

// The setup screen already awaits these textures. Bind them on the first
// stadium render so Three never compiles a temporary untextured material.
// Keyed by the source module, so a High texture is never bound while Medium is active.
const decoded = new Map<number, T.Texture>();

const sourceFor = (name: CricketTexture) => (getGraphicsQuality() === "medium" ? mediumSources : sources)[name];

function load(name: CricketTexture) {
  const source = sourceFor(name);
  let pending = cache.get(source);
  if (!pending) {
    pending = (async () => {
      const asset = Asset.fromModule(source);
      await asset.downloadAsync();
      const texture = await new T.TextureLoader().loadAsync(asset.localUri ?? asset.uri);
      texture.colorSpace = name.endsWith("Normal") ? T.NoColorSpace : T.SRGBColorSpace;
      texture.anisotropy = 16;
      if (name === "turfNormal") {
        texture.wrapS = texture.wrapT = T.RepeatWrapping;
        texture.repeat.set(70, 70);
      }
      if (name === "boards") {
        texture.wrapS = T.RepeatWrapping;
        // The boards are read from inside the ring, so mirror them back the right way round.
        texture.repeat.set(-10, 1);
      }
      decoded.set(source, texture);
      return texture;
    })();
    cache.set(source, pending);
    pending.catch(() => { if (cache.get(source) === pending) cache.delete(source); });
  }
  return pending;
}

/** Every ground texture, awaited by the loading screen before a match can start. */
export function loadCricketTextures(): Promise<unknown> {
  // Low Quality (Data Saver) plays on flat colours and downloads none of these.
  if (isLowQualityMode()) return Promise.resolve();
  return Promise.all((Object.keys(sources) as CricketTexture[]).map(load));
}

export function useCricketTexture(name: CricketTexture): T.Texture | null {
  const { low, quality } = useGraphicsQuality();
  const [texture, setTexture] = useState<T.Texture | null>(() => decoded.get(sourceFor(name)) ?? null);
  useEffect(() => {
    if (low) return;
    let live = true;
    load(name).then((loaded) => { if (live) setTexture(loaded); }).catch(() => {});
    return () => { live = false; };
  }, [name, low, quality]);
  return low ? null : texture;
}
