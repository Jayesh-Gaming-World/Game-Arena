import { Asset } from "expo-asset";
import { Platform } from "react-native";
import crowdCheer from "../assets/crowd-cheer.mp3";

let cheer: HTMLAudioElement | null = null;

export function prepareCrowdCheer() {
  if (Platform.OS !== "web" || typeof Audio === "undefined" || cheer) {
    return;
  }
  cheer = new Audio(Asset.fromModule(crowdCheer).uri);
  cheer.preload = "auto";
  cheer.volume = 0.42;
  cheer.load();
}

export function playCrowdCheer() {
  prepareCrowdCheer();
  if (!cheer) {
    return;
  }
  cheer.currentTime = 0;
  void cheer.play().catch(() => undefined);
}
